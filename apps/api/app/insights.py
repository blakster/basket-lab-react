from __future__ import annotations

import re
import sqlite3
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from app.filing_status import FilingStatus, filing_statuses, serialize_filing_status
from app.ingest.ensure import scheme_codes_from_body

CREDIT_NOTE_NO_DEBT = "N/A — no debt holdings"
EQUITY_BUCKETS = ("large", "mid", "small", "unclassified")
_COVERED_STATES = frozenset({"fresh", "stale"})


def compute_insights(
    conn: sqlite3.Connection,
    body: dict[str, Any],
    filings_by_code: dict[str, FilingStatus] | None = None,
) -> dict[str, Any]:
    as_of = _latest_as_of(conn)
    out_baskets: list[dict[str, Any]] = []
    filing_weights: list[tuple[str, dict[str, float], dict[str, str]]] = []
    codes = scheme_codes_from_body(body)

    if filings_by_code is None:
        month = datetime.now(timezone.utc).strftime("%Y-%m")
        filings_by_code = filing_statuses(conn, codes, month)
    filing_data = _load_filing_data(conn, codes)

    for raw in body.get("baskets") or []:
        basket_id = str(raw.get("id", ""))
        funds = raw.get("funds") or []
        rolled, isin_weights, isin_names, has_filing = _roll_basket(funds, filing_data)
        coverage = _filing_coverage(funds, filings_by_code, filing_data.as_of)
        out_baskets.append({"id": basket_id, **rolled, **coverage})
        if has_filing:
            filing_weights.append((basket_id, isin_weights, isin_names))

    overlap: dict[str, float] | None = None
    overlap_holdings: dict[str, list[dict[str, Any]]] | None = None
    if len(filing_weights) >= 2:
        overlap = {}
        overlap_holdings = {}
        for i, (id_a, w_a, names_a) in enumerate(filing_weights):
            for id_b, w_b, names_b in filing_weights[i + 1 :]:
                left, right = sorted((id_a, id_b))
                key = f"{left}|{right}"
                if id_a == left:
                    wa, wb, na, nb = w_a, w_b, names_a, names_b
                else:
                    wa, wb, na, nb = w_b, w_a, names_b, names_a
                isins = set(wa) | set(wb)
                overlap[key] = sum(min(wa.get(k, 0.0), wb.get(k, 0.0)) for k in isins)
                shared = set(wa) & set(wb)
                items: list[dict[str, Any]] = []
                for isin in shared:
                    min_w = min(wa[isin], wb[isin])
                    if min_w <= 0:
                        continue
                    items.append(
                        {
                            "isin": None if isin.startswith("n:") else isin,
                            "name": na.get(isin) or nb.get(isin) or "",
                            "weightA": wa[isin],
                            "weightB": wb[isin],
                            "minWeight": min_w,
                        }
                    )
                items.sort(key=lambda h: (-h["minWeight"], h["isin"] or "", h["name"]))
                overlap_holdings[key] = items[:15]

    return {
        "asOf": as_of,
        "baskets": out_baskets,
        "overlap": overlap,
        "overlapHoldings": overlap_holdings,
    }


def _filing_coverage(
    funds: list[dict[str, Any]],
    filings_by_code: dict[str, FilingStatus],
    loaded_dates: dict[str, str],
) -> dict[str, Any]:
    filings: list[dict[str, object]] = []
    covered = 0
    latest_as_of: str | None = None
    for fund in funds:
        code = str(fund.get("schemeCode") or "").strip()
        status = filings_by_code.get(code)
        if status is None:
            filings.append(
                {
                    "schemeCode": code,
                    "state": "unmapped",
                    "requestedMonth": "",
                    "attemptedAt": "",
                    "finishedAt": None,
                    "asOf": None,
                    "amc": None,
                    "sourceUrl": None,
                    "reason": None,
                }
            )
            continue
        filings.append(serialize_filing_status(status))
        if status.state in _COVERED_STATES and status.as_of:
            covered += 1
            if latest_as_of is None or status.as_of > latest_as_of:
                latest_as_of = status.as_of
    return {
        "filings": filings,
        "filingCoverage": {"covered": covered, "total": len(funds)},
        "filingAsOf": _loaded_as_of(funds, loaded_dates) or latest_as_of,
    }


def _loaded_as_of(funds: list[dict[str, Any]], loaded_dates: dict[str, str]) -> str | None:
    loaded = None
    for fund in funds:
        date = loaded_dates.get(str(fund.get("schemeCode") or "").strip())
        if date and (loaded is None or date > loaded):
            loaded = date
    return loaded


def _latest_as_of(conn: sqlite3.Connection) -> str | None:
    row = conn.execute(
        "SELECT COALESCE((SELECT MAX(as_of) FROM holdings), (SELECT MAX(as_of) FROM mixes))"
    ).fetchone()
    return row[0] if row is not None else None


@dataclass(frozen=True)
class _FilingData:
    as_of: dict[str, str]
    holdings: dict[str, list[sqlite3.Row]]
    mixes: dict[tuple[str, str], dict[str, float]]
    fundamentals: dict[str, sqlite3.Row]


def _load_filing_data(conn: sqlite3.Connection, schemes: list[str]) -> _FilingData:
    unique = list(dict.fromkeys(schemes))
    if not unique:
        return _FilingData({}, {}, {}, {})
    holding_dates = _latest_dates(conn, "holdings", unique)
    mix_dates = _latest_dates(conn, "mixes", unique)
    fundamental_dates = _latest_dates(conn, "fundamentals", unique)
    as_of = {}
    for scheme in unique:
        date = holding_dates.get(scheme) or mix_dates.get(scheme)
        if date:
            as_of[scheme] = date
    holdings = _load_rows(conn, holding_dates, """
        SELECT isin, instrument_name, asset_class, sector, rating,
               market_cap_bucket, weight_pct, scheme_code
        FROM holdings
    """)
    mix_rows = _load_rows(conn, mix_dates, """
        SELECT label, weight_pct, scheme_code, kind
        FROM mixes
    """)
    fundamental_rows = _load_rows(conn, fundamental_dates, """
        SELECT expense_ratio, pe, aum_cr, turnover, scheme_code
        FROM fundamentals
    """)
    mixes: dict[tuple[str, str], dict[str, float]] = {}
    for row in mix_rows:
        key = (row["scheme_code"], row["kind"])
        mixes.setdefault(key, {})[row["label"]] = float(row["weight_pct"])
    fundamentals = {row["scheme_code"]: row for row in fundamental_rows}
    return _FilingData(as_of, _rows_by_scheme(holdings), mixes, fundamentals)


def _latest_dates(conn: sqlite3.Connection, table: str, schemes: list[str]) -> dict[str, str]:
    out: dict[str, str] = {}
    for chunk in _chunks(schemes):
        values = ",".join("(?)" for _ in chunk)
        rows = conn.execute(
            f"WITH wanted(scheme_code) AS (VALUES {values}) "
            f"SELECT w.scheme_code, "
            f"(SELECT MAX(as_of) FROM {table} WHERE scheme_code = w.scheme_code) AS as_of "
            f"FROM wanted w",
            chunk,
        ).fetchall()
        out.update({row["scheme_code"]: row["as_of"] for row in rows if row["as_of"] is not None})
    return out


def _load_rows(
    conn: sqlite3.Connection,
    dates: dict[str, str],
    select_sql: str,
) -> list[sqlite3.Row]:
    rows: list[sqlite3.Row] = []
    by_date: dict[str, list[str]] = defaultdict(list)
    for scheme, as_of in dates.items():
        by_date[as_of].append(scheme)
    for as_of, as_of_schemes in by_date.items():
        for chunk in _chunks(as_of_schemes):
            marks = ",".join("?" for _ in chunk)
            rows.extend(conn.execute(
                f"{select_sql} WHERE as_of = ? AND scheme_code IN ({marks})",
                (as_of, *chunk),
            ).fetchall())
    return rows


def _rows_by_scheme(rows: list[sqlite3.Row]) -> dict[str, list[sqlite3.Row]]:
    out: dict[str, list[sqlite3.Row]] = defaultdict(list)
    for row in rows:
        out[row["scheme_code"]].append(row)
    return dict(out)


def _chunks(values: list[str], size: int = 500) -> list[list[str]]:
    return [values[index:index + size] for index in range(0, len(values), size)]


def _roll_basket(
    funds: list[dict[str, Any]],
    filing_data: _FilingData,
) -> tuple[dict[str, Any], dict[str, float], dict[str, str], bool]:
    missing: list[str] = []
    lines: list[dict[str, Any]] = []
    pe_pairs: list[tuple[float, float]] = []
    exp_pairs: list[tuple[float, float]] = []
    aum_pairs: list[tuple[float, float]] = []
    turn_pairs: list[tuple[float, float]] = []
    fund_metrics: list[dict[str, Any]] = []
    sector_acc: dict[str, float] = defaultdict(float)
    asset_acc: dict[str, float] = defaultdict(float)
    credit_acc: dict[str, float] = defaultdict(float)
    equity_acc = {bucket: 0.0 for bucket in EQUITY_BUCKETS}

    for fund in funds:
        scheme = str(fund.get("schemeCode") or "")
        fund_w = float(fund.get("weight") or 0)
        rows = filing_data.holdings.get(scheme, [])
        mix_sector = filing_data.mixes.get((scheme, "sector"), {})
        mix_asset = filing_data.mixes.get((scheme, "asset"), {})
        mix_mcap = filing_data.mixes.get((scheme, "mcap"), {})
        mix_credit = filing_data.mixes.get((scheme, "credit"), {})
        aum_val: float | None = None
        turn_val: float | None = None
        if not rows and not mix_sector and not mix_asset:
            if scheme:
                missing.append(scheme)
                fund_metrics.append(
                    {"schemeCode": scheme, "aumCr": None, "turnover": None}
                )
            continue
        scale = fund_w / 100.0
        fund_lines: list[dict[str, Any]] = [
            {
                "isin": row["isin"],
                "name": row["instrument_name"],
                "asset_class": row["asset_class"],
                "sector": row["sector"],
                "rating": row["rating"],
                "market_cap_bucket": row["market_cap_bucket"],
                "weight": scale * float(row["weight_pct"]),
            }
            for row in rows
        ]
        lines.extend(fund_lines)
        _blend_mix(sector_acc, mix_sector, scale, fund_lines, "sector", "Unclassified")
        _blend_mix(asset_acc, mix_asset, scale, fund_lines, "asset_class", "Unclassified")
        if mix_mcap:
            for bucket in EQUITY_BUCKETS:
                equity_acc[bucket] += scale * mix_mcap.get(bucket, 0.0)
        else:
            _add_equity_weights(equity_acc, fund_lines)
        if mix_credit:
            for label, weight in mix_credit.items():
                credit_acc[label] += scale * weight
        funda = filing_data.fundamentals.get(scheme)
        if funda is not None:
            values: dict[str, float] = {}
            for key, pairs in (
                ("pe", pe_pairs),
                ("expense_ratio", exp_pairs),
                ("aum_cr", aum_pairs),
                ("turnover", turn_pairs),
            ):
                if funda[key] is not None:
                    values[key] = float(funda[key])
                    pairs.append((fund_w, values[key]))
            aum_val = values.get("aum_cr")
            turn_val = values.get("turnover")
        if scheme:
            fund_metrics.append(
                {"schemeCode": scheme, "aumCr": aum_val, "turnover": turn_val}
            )

    holdings = _top_holdings(lines)
    sector = dict(sector_acc) if sector_acc else _sum_by(lines, "sector", missing_label="Unclassified")
    asset = dict(asset_acc) if asset_acc else _sum_by(lines, "asset_class", missing_label="Unclassified")
    if credit_acc:
        credit, credit_note = dict(credit_acc), None
    else:
        credit, credit_note = _credit(lines)
    equity_split = equity_acc if any(equity_acc.values()) else _equity_split(lines)
    pe, pe_incomplete = _avg_known(pe_pairs, len(funds))
    expense, expense_incomplete = _avg_known(exp_pairs, len(funds))
    aum_cr, _ = _avg_known(aum_pairs, len(funds))
    turnover, _ = _avg_known(turn_pairs, len(funds))

    isin_weights: dict[str, float] = defaultdict(float)
    isin_names: dict[str, str] = {}
    for line in lines:
        key = _overlap_id(line["isin"], line["name"])
        if not key:
            continue
        isin_weights[key] += line["weight"]
        isin_names.setdefault(key, line["name"] or "")

    payload = {
        "missingSchemes": missing,
        "holdings": holdings,
        "sector": sector,
        "asset": asset,
        "credit": credit,
        "creditNote": credit_note,
        "equitySplit": equity_split,
        "expenseRatio": expense,
        "expenseIncomplete": expense_incomplete,
        "pe": pe,
        "peIncomplete": pe_incomplete,
        "aumCr": aum_cr,
        "turnover": turnover,
        "fundMetrics": fund_metrics,
    }
    return payload, dict(isin_weights), isin_names, bool(lines)


def _blend_mix(
    acc: dict[str, float],
    mix: dict[str, float],
    scale: float,
    lines: list[dict[str, Any]],
    field: str,
    missing_label: str,
) -> None:
    if mix:
        for label, weight in mix.items():
            acc[label] += scale * weight
        return
    for line in lines:
        acc[line[field] or missing_label] += line["weight"]


def _overlap_id(isin: str | None, name: str | None) -> str | None:
    if isin:
        return str(isin)
    label = (name or "").strip().casefold()
    return f"n:{label}" if label else None


def _top_holdings(lines: list[dict[str, Any]]) -> list[dict[str, Any]]:
    merged: dict[tuple[str, str], dict[str, Any]] = {}
    for line in lines:
        isin = line["isin"]
        name = line["name"]
        key = ("isin", isin) if isin else ("name", name)
        if key not in merged:
            merged[key] = {"isin": isin, "name": name, "weight": 0.0}
        merged[key]["weight"] += line["weight"]
    return sorted(merged.values(), key=lambda h: (-h["weight"], h["name"] or ""))


def _sum_by(
    lines: list[dict[str, Any]], field: str, missing_label: str
) -> dict[str, float]:
    out: dict[str, float] = defaultdict(float)
    for line in lines:
        label = line[field] or missing_label
        out[label] += line["weight"]
    return dict(out)


def _credit(lines: list[dict[str, Any]]) -> tuple[dict[str, float] | None, str | None]:
    debt = [line for line in lines if line["asset_class"] == "debt"]
    if not debt:
        return None, CREDIT_NOTE_NO_DEBT
    out: dict[str, float] = defaultdict(float)
    for line in debt:
        out[_rating_bucket(line["rating"])] += line["weight"]
    return dict(out), None


def _rating_bucket(rating: str | None) -> str:
    if not rating:
        return "Unrated"
    parts = [p for p in re.split(r"[\s/|]+", rating.strip().upper()) if p]
    token = parts[-1] if parts else ""
    if token.startswith("AAA"):
        return "AAA"
    if token.startswith("AA"):
        return "AA"
    if token.startswith("A"):
        return "A"
    if token.startswith("BBB"):
        return "BBB"
    if token.startswith(("BB", "B", "CCC", "CC", "C", "D")):
        return "Below BBB"
    return "Unrated"


def _add_equity_weights(out: dict[str, float], lines: list[dict[str, Any]]) -> None:
    for line in lines:
        if line["asset_class"] != "equity":
            continue
        bucket = (line["market_cap_bucket"] or "unclassified").lower()
        if bucket not in out:
            bucket = "unclassified"
        out[bucket] += line["weight"]


def _equity_split(lines: list[dict[str, Any]]) -> dict[str, float]:
    out = {bucket: 0.0 for bucket in EQUITY_BUCKETS}
    _add_equity_weights(out, lines)
    return out


def _avg_known(
    pairs: list[tuple[float, float]], n_constituents: int
) -> tuple[float | None, bool]:
    if not pairs:
        return None, True
    total_w = sum(w for w, _ in pairs)
    if total_w == 0:
        return None, True
    avg = sum(w * v for w, v in pairs) / total_w
    return avg, len(pairs) < n_constituents
