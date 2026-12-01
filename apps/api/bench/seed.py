from __future__ import annotations

import csv
import io
import random
import sqlite3
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path
from typing import Any

from app.db import init_db
from app.ingest.scheme_master import SchemeMaster

SEED = 20261130


@dataclass(frozen=True)
class Scale:
    schemes: int = 300
    months: int = 24
    holdings: int = 60
    transactions: int = 3000
    instruments: int = 80


@dataclass(frozen=True)
class BenchContext:
    path: Path
    conn: sqlite3.Connection
    master: SchemeMaster
    months: tuple[str, ...]
    latest_as_of: str
    scheme_codes: tuple[str, ...]
    insights_body: dict[str, Any]
    health_body: dict[str, Any]
    commission_ids: list[str]
    data_size: dict[str, int]


def month_sequence(count: int) -> tuple[str, ...]:
    today = date.today().replace(day=1)
    months: list[str] = []
    year, month = today.year, today.month
    for _ in range(count):
        months.append(f"{year:04d}-{month:02d}")
        month -= 1
        if month == 0:
            year -= 1
            month = 12
    return tuple(reversed(months))


def month_end(month: str) -> str:
    year_s, month_s = month.split("-", 1)
    year, mon = int(year_s), int(month_s)
    following = date(year + (mon == 12), mon % 12 + 1, 1)
    return (following - timedelta(days=1)).isoformat()


def securities(count: int = 600) -> list[tuple[str, str, str]]:
    sectors = [
        "Banks", "Technology", "Energy", "Healthcare", "Consumer", "Industrials",
        "Materials", "Utilities", "Telecom", "Financial Services", "Realty", "Autos",
    ]
    return [
        (f"INE{i:09d}", f"Benchmark Security {i:03d}", sectors[i % len(sectors)])
        for i in range(count)
    ]


def scheme_rows(count: int) -> list[dict[str, Any]]:
    rows = []
    for i in range(count):
        family = f"Benchmark Fund {i:03d}"
        isin = f"INF{i:09d}"
        rows.append({
            "scheme_code": f"{100000 + i:06d}", "scheme_name": f"{family} Regular Growth",
            "isin": isin + "R", "amc": "Benchmark Mutual Fund", "scheme_plan": "regular",
            "scheme_option": "growth", "is_active": True, "category": "Equity",
            "category_sub": "Large Cap",
        })
        rows.append({
            "scheme_code": f"{200000 + i:06d}", "scheme_name": f"{family} Direct Growth",
            "isin": isin + "D", "amc": "Benchmark Mutual Fund", "scheme_plan": "direct",
            "scheme_option": "growth", "is_active": True, "category": "Equity",
            "category_sub": "Large Cap",
        })
    return rows


def seed_database(path: Path, scale: Scale = Scale()) -> BenchContext:
    conn = init_db(path)
    rng = random.Random(SEED)
    months = month_sequence(scale.months)
    as_ofs = [month_end(month) for month in months]
    pool = securities()
    scheme_codes = tuple(f"{100000 + i:06d}" for i in range(scale.schemes))
    positions = [rng.sample(pool, scale.holdings) for _ in range(scale.schemes)]
    _insert_schemes(conn, scheme_codes)
    _insert_filings(conn, scheme_codes, positions, as_ofs, rng)
    _insert_portfolio(conn, scheme_codes, scale, rng)
    master = SchemeMaster.from_rows(scheme_rows(scale.schemes))
    _insert_statuses_and_cache(conn, scheme_codes, months[-1], as_ofs[-1])
    conn.commit()
    context = BenchContext(
        path=path,
        conn=conn,
        master=master,
        months=months,
        latest_as_of=as_ofs[-1],
        scheme_codes=scheme_codes,
        insights_body=_insights_body(scheme_codes),
        health_body=_health_body(scheme_codes),
        commission_ids=[f"amfi:{code}" for code in scheme_codes[:40]],
        data_size={
            "schemes": scale.schemes,
            "filing_months": scale.months,
            "holdings_rows": scale.schemes * scale.months * scale.holdings,
            "portfolio_transactions": scale.transactions,
            "portfolio_instruments": scale.instruments,
        },
    )
    return context


def _insert_schemes(conn: sqlite3.Connection, codes: tuple[str, ...]) -> None:
    conn.executemany(
        "INSERT INTO schemes (scheme_code, scheme_name, isin, amc, category, is_etf) VALUES (?, ?, ?, ?, ?, 0)",
        [(code, f"Benchmark Fund {i:03d} Regular Growth", f"INF{i:09d}R", "Benchmark Mutual Fund", "Equity") for i, code in enumerate(codes)],
    )


def _insert_filings(conn, codes, positions, as_ofs, rng) -> None:
    mix_rows = []
    fundamental_rows = []
    for month_index, as_of in enumerate(as_ofs):
        for scheme_index, holdings in enumerate(positions):
            rows = []
            for rank, (isin, name, sector) in enumerate(holdings):
                base = 4.0 / (rank + 1) ** 0.45
                weight = round(base * (0.92 + rng.random() * 0.16), 6)
                rows.append((as_of, codes[scheme_index], isin, name, "equity", sector, None, _cap_bucket(rank), weight))
            conn.executemany(
                "INSERT INTO holdings (as_of, scheme_code, isin, instrument_name, asset_class, sector, rating, market_cap_bucket, weight_pct) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                rows,
            )
            fundamental_rows.append((as_of, codes[scheme_index], 0.8 + scheme_index % 20 / 50, 18 + scheme_index % 15, 1000 + scheme_index * 8, 0.2 + month_index % 5 / 20))
        if month_index == len(as_ofs) - 1:
            mix_rows.extend(_latest_mixes(codes, as_of))
    conn.executemany(
        "INSERT INTO fundamentals (as_of, scheme_code, expense_ratio, pe, aum_cr, turnover) VALUES (?, ?, ?, ?, ?, ?)",
        fundamental_rows,
    )
    conn.executemany(
        "INSERT INTO mixes (as_of, scheme_code, kind, label, weight_pct) VALUES (?, ?, ?, ?, ?)",
        mix_rows,
    )


def _cap_bucket(rank: int) -> str:
    if rank < 24:
        return "large"
    if rank < 42:
        return "mid"
    if rank < 54:
        return "small"
    return "unclassified"


def _latest_mixes(codes: tuple[str, ...], as_of: str) -> list[tuple]:
    rows = []
    sectors = [("Banks", 24.0), ("Technology", 18.0), ("Energy", 9.0), ("Healthcare", 8.0)]
    for code in codes:
        rows.extend((as_of, code, "sector", label, weight) for label, weight in sectors)
        rows.extend((as_of, code, "asset", label, weight) for label, weight in (("equity", 92.0), ("debt", 4.0), ("cash", 4.0)))
        rows.extend((as_of, code, "mcap", label, weight) for label, weight in (("large", 60.0), ("mid", 22.0), ("small", 10.0)))
    return rows


def _insert_portfolio(conn, codes, scale: Scale, rng) -> None:
    mf_count = min(60, scale.instruments, len(codes))
    stock_count = scale.instruments - mf_count
    instruments = []
    for i in range(mf_count):
        code = codes[i]
        instruments.append((f"amfi:{code}", "mf", f"Benchmark Fund {i:03d} Regular Growth", f"INF{i:09d}R", None))
    for i in range(stock_count):
        instruments.append((f"isin:INE{i:09d}", "stock", f"Benchmark Security {i:03d}", f"INE{i:09d}", f"BENCH{i:03d}"))
    accounts = [(f"zerodha:{i}", "zerodha", f"Benchmark account {i}") for i in range(4)]
    conn.executemany("INSERT INTO accounts (id, provider, label) VALUES (?, ?, ?)", accounts)
    conn.executemany("INSERT INTO instruments (id, kind, name, isin, symbol) VALUES (?, ?, ?, ?, ?)", instruments)
    start = date.today() - timedelta(days=1100)
    kinds = ("buy", "buy", "sip", "sell", "dividend")
    txs = []
    for i in range(scale.transactions):
        instrument = instruments[i % len(instruments)]
        day = (start + timedelta(days=i % 1000)).isoformat()
        txs.append((f"bench-tx-{i:05d}", accounts[i % len(accounts)][0], instrument[0], day, kinds[i % len(kinds)], round(1 + rng.random() * 90, 3), round(100 + rng.random() * 20000, 2), f"bench-import-{i % 7}"))
    conn.executemany(
        "INSERT INTO transactions (id, account_id, instrument_id, date, kind, units, amount, import_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        txs,
    )
    snapshot_rows = []
    day = date.today().isoformat()
    for account in accounts:
        for instrument in instruments:
            units = round(10 + rng.random() * 100, 3)
            snapshot_rows.append((day, account[0], instrument[0], units, round(units * (80 + rng.random() * 200), 2)))
    conn.executemany("INSERT INTO snapshots (date, account_id, instrument_id, units, value) VALUES (?, ?, ?, ?, ?)", snapshot_rows)


def _insert_statuses_and_cache(conn, codes, month: str, as_of: str) -> None:
    now = date.today().isoformat() + "T00:00:00+00:00"
    conn.executemany(
        "INSERT INTO filing_status (scheme_code, requested_month, state, attempted_at, finished_at, as_of, amc, source_url, reason) VALUES (?, ?, 'fresh', ?, ?, ?, 'Benchmark Mutual Fund', 'bench', NULL)",
        [(code, month, now, now, as_of) for code in codes],
    )
    today = date.today().isoformat()
    cache_rows = []
    for i in range(len(codes)):
        cache_rows.append((f"{100000 + i:06d}", 1.2, today, now))
        cache_rows.append((f"{200000 + i:06d}", 0.55, today, now))
    conn.executemany(
        "INSERT INTO commission_expense_cache (scheme_code, expense_ratio, expense_ratio_as_of, fetched_at) VALUES (?, ?, ?, ?)",
        cache_rows,
    )


def _insights_body(codes: tuple[str, ...]) -> dict[str, Any]:
    baskets = []
    for basket_index in range(5):
        start = basket_index * 12
        funds = [
            {"schemeCode": codes[(start + offset) % len(codes)], "weight": round(100 / 12, 6)}
            for offset in range(12)
        ]
        baskets.append({"id": f"bench-{basket_index}", "funds": funds})
    return {"baskets": baskets}


def _health_body(codes: tuple[str, ...]) -> dict[str, Any]:
    positions = []
    for i in range(40):
        code = codes[i % len(codes)]
        positions.append({
            "instrumentId": f"amfi:{code}", "kind": "mf",
            "name": f"Benchmark Fund {i:03d} Regular Growth", "isin": f"INF{i:09d}R",
            "schemeCode": code, "portfolioPct": 1.5,
        })
    for i in range(10):
        positions.append({
            "instrumentId": f"isin:INE{i:09d}", "kind": "stock",
            "name": f"Benchmark Security {i:03d}", "isin": f"INE{i:09d}",
            "portfolioPct": 2.0,
        })
    return {"positions": positions}


def master_csv_text(rows: int = 20000) -> str:
    output = io.StringIO()
    writer = csv.DictWriter(output, fieldnames=list(scheme_rows(1)[0].keys()))
    writer.writeheader()
    for item in scheme_rows(rows // 2):
        writer.writerow(item)
    return output.getvalue()
