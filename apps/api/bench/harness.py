from __future__ import annotations

import json
import statistics
import time
from dataclasses import asdict, dataclass
from datetime import date, timedelta
from pathlib import Path
from typing import Any, Callable

from fastapi.testclient import TestClient

import app.portfolio_commission as commission_module
import app.ingest.ensure as ensure_module
from app.db import connect_db, init_db
from app.filing_status import filing_statuses
from app.ingest.cas import map_statement, write_statement
from app.ingest.ensure import ensure_filings
from app.ingest.parse import load_holdings, parse_holdings_csv
from app.ingest.run import rows_from_path, run_ingest
from app.ingest.scheme_master import CACHE_NAME, SchemeMaster, join_scheme_codes
from app.ingest.upload import upload_filing
from app.insights import compute_insights
from app.main import app
from app.portfolio import portfolio
from app.portfolio_commission import commission_check
from app.portfolio_health import portfolio_health
from bench.seed import BenchContext, master_csv_text, securities


@dataclass(frozen=True)
class BenchResult:
    name: str
    method: str
    data_size: str
    median_ms: float
    mean_ms: float
    min_ms: float
    max_ms: float
    reps: int


def time_operation(
    fn: Callable[[], object],
    *,
    reps: int,
    warmup: int = 1,
    setup: Callable[[], None] | None = None,
) -> list[float]:
    for _ in range(warmup):
        fn()
    times = []
    for _ in range(reps):
        if setup is not None:
            setup()
        start = time.perf_counter()
        fn()
        times.append((time.perf_counter() - start) * 1000)
    return times


def measure(
    results: list[BenchResult],
    name: str,
    method: str,
    data_size: str,
    fn: Callable[[], object],
    *,
    reps: int,
    warmup: int = 1,
    setup: Callable[[], None] | None = None,
) -> None:
    times = time_operation(fn, reps=reps, warmup=warmup, setup=setup)
    results.append(BenchResult(
        name=name,
        method=method,
        data_size=data_size,
        median_ms=round(statistics.median(times), 3),
        mean_ms=round(statistics.fmean(times), 3),
        min_ms=round(min(times), 3),
        max_ms=round(max(times), 3),
        reps=reps,
    ))


def ok(response):
    if response.status_code != 200:
        raise RuntimeError(f"{response.request.url.path}: HTTP {response.status_code}: {response.text[:200]}")
    return response


def run_benchmarks(ctx: BenchContext, tmp: Path, *, reps: int) -> list[BenchResult]:
    results: list[BenchResult] = []
    missing = object()
    saved = {
        name: getattr(app.state, name, missing)
        for name in ("db", "cache_db_path", "scheme_master")
    }
    app.state.db = ctx.conn
    app.state.cache_db_path = str(ctx.path)
    app.state.scheme_master = ctx.master
    client = TestClient(app)
    stub_fetch = lambda _code: expense_payload()
    old_commission_fetch = commission_module.fetch_expense_ratio
    old_ensure_fetch = ensure_module.fetch_fund_details
    commission_module.fetch_expense_ratio = stub_fetch
    ensure_module.fetch_fund_details = lambda _code: ensure_payload(ctx.latest_as_of)
    try:
        _read_benchmarks(results, ctx, client, reps)
        _ingest_benchmarks(results, ctx, client, tmp, reps)
        _cas_benchmarks(results, ctx, reps)
        _master_benchmarks(results, ctx, tmp, reps)
        _db_benchmarks(results, ctx, reps)
    finally:
        commission_module.fetch_expense_ratio = old_commission_fetch
        ensure_module.fetch_fund_details = old_ensure_fetch
        for name, value in saved.items():
            if value is missing:
                if hasattr(app.state, name):
                    delattr(app.state, name)
            else:
                setattr(app.state, name, value)
    return results


def _read_benchmarks(results: list[BenchResult], ctx: BenchContext, client: TestClient, reps: int) -> None:
    size = json.dumps(ctx.data_size, sort_keys=True)
    measure(results, "health", "endpoint", "empty", lambda: ok(client.get("/api/health")), reps=reps)
    measure(results, "portfolio", "direct", size, lambda: portfolio(ctx.conn, ctx.master), reps=reps)
    measure(results, "portfolio", "endpoint", size, lambda: ok(client.get("/api/portfolio")), reps=reps)
    measure(results, "insights", "direct", size, lambda: compute_insights(ctx.conn, ctx.insights_body), reps=reps)
    measure(results, "insights", "endpoint", size, lambda: ok(client.post("/api/insights", json=ctx.insights_body)), reps=reps)
    measure(results, "portfolio_health", "direct", size, lambda: portfolio_health(ctx.conn, ctx.health_body, ctx.master), reps=reps)
    measure(results, "portfolio_health", "endpoint", size, lambda: ok(client.post("/api/portfolio/health", json=ctx.health_body)), reps=reps)
    measure(results, "commission_check", "direct", "40 instruments", lambda: commission_check(ctx.conn, ctx.master, ctx.commission_ids, expense_fetcher=lambda _c: expense_payload(), cache_conn=ctx.conn), reps=reps)
    measure(results, "commission_check", "endpoint", "40 instruments", lambda: ok(client.post("/api/portfolio/commission-check", json={"instrumentIds": ctx.commission_ids})), reps=reps)
    measure(results, "filing_statuses", "direct", "300 schemes", lambda: filing_statuses(ctx.conn, list(ctx.scheme_codes), ctx.months[-1]), reps=reps)


def _ingest_benchmarks(results: list[BenchResult], ctx: BenchContext, client: TestClient, tmp: Path, reps: int) -> None:
    csv_text = holdings_csv(10000, "900001", ctx.latest_as_of)
    parsed_rows = parse_holdings_csv(csv_text)
    measure(results, "parse_csv", "direct", f"{len(csv_text)} bytes / 10000 rows", lambda: parse_holdings_csv(csv_text), reps=reps)
    measure(results, "load_csv_rows", "direct", "10000 rows", lambda: load_holdings(ctx.conn, parsed_rows), reps=reps)
    files = write_ingest_csvs(tmp, ctx.latest_as_of)
    master = SchemeMaster([])
    measure(results, "run_ingest", "direct", "8 csv files / 4000 rows", lambda: run_ingest(ctx.conn, month=ctx.months[-1], files=files, notes="bench", master=master), reps=reps)
    workbook = tmp / "bench-portfolio.xlsx"
    write_excel(workbook)
    measure(results, "parse_excel", "direct", f"{workbook.stat().st_size} bytes / 8 sheets", lambda: rows_from_path(workbook), reps=reps)
    measure(results, "upload_filing", "direct", f"{workbook.stat().st_size} bytes", lambda: upload_filing(ctx.conn, "999999", workbook, month=ctx.months[-1]), reps=reps)
    codes = [f"990{i:03d}" for i in range(24)]
    def reset_ensure() -> None:
        marks = ",".join("?" for _ in codes)
        ctx.conn.execute(f"DELETE FROM filing_status WHERE scheme_code IN ({marks})", codes)
        ctx.conn.execute(f"DELETE FROM holdings WHERE scheme_code IN ({marks})", codes)
        ctx.conn.commit()
    measure(results, "ensure_filings", "direct", "24 pending schemes", lambda: ensure_filings(ctx.conn, codes, month=ctx.months[-1], fetch=lambda _c: ensure_payload(ctx.latest_as_of)), reps=reps, warmup=0, setup=reset_ensure)
    measure(results, "ensure_filings", "endpoint", "24 pending schemes", lambda: ok(client.post("/api/ingest/ensure", json={"schemeCodes": codes})), reps=reps, warmup=0, setup=reset_ensure)


def _cas_benchmarks(results: list[BenchResult], ctx: BenchContext, reps: int) -> None:
    statement = cas_statement(20, 4, 40)
    mapped = map_statement(statement)
    measure(results, "cas_map_statement", "direct", "3200 transactions", lambda: map_statement(statement), reps=reps)
    write_statement(ctx.conn, mapped, "bench-cas")
    measure(results, "cas_write_reimport", "direct", "3200 transactions", lambda: write_statement(ctx.conn, mapped, "bench-cas"), reps=reps)
    def reset_import() -> None:
        ctx.conn.execute("DELETE FROM transactions WHERE import_id = 'bench-cas'")
        ctx.conn.commit()
    measure(results, "cas_write_import", "direct", "3200 transactions", lambda: write_statement(ctx.conn, mapped, "bench-cas"), reps=reps, warmup=0, setup=reset_import)


def _master_benchmarks(results: list[BenchResult], ctx: BenchContext, tmp: Path, reps: int) -> None:
    text = master_csv_text(10000)
    cache_dir = tmp / "master-cache"
    cache_dir.mkdir()
    (cache_dir / CACHE_NAME).write_text(text, encoding="utf-8")
    measure(results, "scheme_master_load", "direct", f"{len(text)} bytes / 10000 rows", lambda: SchemeMaster.load_cached(cache_dir, fetch=False), reps=reps)
    master = SchemeMaster.from_csv_text(text)
    names = [f"Benchmark Fund {i:03d}" for i in range(40)]
    def lookups() -> None:
        for name in names:
            master.lookup(scheme_name=name)
    measure(results, "scheme_master_lookup", "direct", "40 fuzzy lookups / 10000 rows", lookups, reps=reps)
    rows = join_input_rows(ctx.latest_as_of)
    measure(results, "join_scheme_codes", "direct", "600 rows / 10 repeated names", lambda: join_scheme_codes(rows, master, month=ctx.months[-1]), reps=reps)


def _db_benchmarks(results: list[BenchResult], ctx: BenchContext, reps: int) -> None:
    def connect_once() -> None:
        conn = connect_db(ctx.path)
        conn.close()
    def init_existing() -> None:
        conn = init_db(ctx.path)
        conn.close()
    measure(results, "connect_db_existing", "direct", str(ctx.data_size["holdings_rows"]) + " filing rows", connect_once, reps=reps * 4)
    measure(results, "init_db_existing", "direct", str(ctx.data_size["holdings_rows"]) + " filing rows", init_existing, reps=reps * 4)


def holdings_csv(rows: int, scheme_code: str, as_of: str) -> str:
    pool = securities()
    lines = ["as_of,scheme_code,isin,instrument_name,asset_class,sector,rating,market_cap_bucket,weight_pct"]
    for i in range(rows):
        isin, name, sector = pool[i % len(pool)]
        lines.append(f"{as_of},{scheme_code},{isin},{name},equity,{sector},,large,{1 + (i % 100) / 100:.2f}")
    return "\n".join(lines) + "\n"


def write_ingest_csvs(tmp: Path, as_of: str) -> list[Path]:
    paths = []
    for file_index in range(8):
        path = tmp / f"ingest-{file_index}.csv"
        path.write_text(holdings_csv(500, f"91{file_index:04d}", as_of), encoding="utf-8")
        paths.append(path)
    return paths


def write_excel(path: Path) -> None:
    from openpyxl import Workbook

    wb = Workbook(write_only=True)
    pool = securities()
    for sheet_index in range(8):
        ws = wb.create_sheet(f"Benchmark Fund {sheet_index:03d}")
        ws.append(["Portfolio as on Sep 30, 2026"])
        ws.append(["Total Net Assets", 200000])
        ws.append(["Portfolio turnover", 0.26])
        ws.append(["Name", "ISIN", "Industry", "% to NAV"])
        for row_index in range(80):
            isin, name, sector = pool[(sheet_index * 17 + row_index) % len(pool)]
            ws.append([name, isin, sector, round(1 + (row_index % 30) / 20, 4)])
    wb.save(path)


def expense_payload():
    from app.portfolio_commission import ExpenseRatio
    return ExpenseRatio(0.8, date.today().isoformat())


def ensure_payload(as_of: str) -> dict[str, Any]:
    pool = securities()
    return {
        "overview": {"fund_house": "Benchmark Mutual Fund", "expense_ratio_pct": 0.8},
        "portfolio_stats": {"as_of": as_of, "pe": 21.5},
        "holdings": {
            "as_of": as_of,
            "items": [
                {"name": pool[i][1], "weight_pct": 2.0, "sector": pool[i][2]}
                for i in range(25)
            ],
        },
        "asset_allocation": {"as_of": as_of, "by_asset": [{"name": "Equity", "weight_pct": 96.0}]},
        "sector_allocation": {"as_of": as_of, "items": [{"name": "Banks", "weight_pct": 25.0}]},
    }


def cas_statement(folios: int, schemes: int, txns_per_scheme: int) -> dict[str, Any]:
    start = date.today() - timedelta(days=1000)
    output = {"statement_period": {"from": start.isoformat(), "to": date.today().isoformat()}, "folios": []}
    for folio_index in range(folios):
        scheme_rows = []
        for scheme_index in range(schemes):
            txns = []
            for txn_index in range(txns_per_scheme):
                day = start + timedelta(days=(folio_index * 31 + scheme_index * 7 + txn_index) % 900)
                txns.append({"date": day.isoformat(), "type": "PURCHASE", "units": str(1 + txn_index % 11), "amount": str(1000 + txn_index * 13)})
            scheme_rows.append({
                "scheme": f"CAS Benchmark Fund {scheme_index}", "rta": "CAMS",
                "amfi": f"8{folio_index:02d}{scheme_index:03d}", "isin": f"INF7{folio_index:02d}{scheme_index:03d}X",
                "close": "10", "valuation": {"date": date.today().isoformat(), "value": "1000", "nav": "100"},
                "transactions": txns,
            })
        output["folios"].append({"folio": f"F{folio_index:04d}", "amc": "Benchmark Mutual Fund", "schemes": scheme_rows})
    return output


def join_input_rows(as_of: str) -> list[dict[str, Any]]:
    rows = []
    pool = securities()
    for scheme_index in range(10):
        for row_index in range(60):
            isin, name, sector = pool[row_index]
            rows.append({
                "as_of": as_of, "scheme_name": f"Benchmark Fund {scheme_index:03d}",
                "isin": isin, "instrument_name": name, "asset_class": "equity",
                "sector": sector, "weight_pct": 1.0,
            })
    return rows


def results_json(ctx: BenchContext, results: list[BenchResult], scale_name: str) -> str:
    payload = {
        "scale": scale_name,
        "data": ctx.data_size,
        "results": [asdict(result) for result in results],
    }
    return json.dumps(payload, indent=2, sort_keys=True)
