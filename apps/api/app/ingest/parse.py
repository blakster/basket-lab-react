import csv
import io
import math
import sqlite3
from typing import Any

REQUIRED_HEADERS = (
    "as_of",
    "scheme_code",
    "isin",
    "instrument_name",
    "asset_class",
    "sector",
    "rating",
    "market_cap_bucket",
    "weight_pct",
)


def _csv_cell(row: list[str], positions: dict[str, int], key: str) -> str:
    index = positions[key]
    if index >= len(row):
        return ""
    value = row[index]
    return value.strip() if isinstance(value, str) else str(value)


def _optional_metric(raw: str, key: str, line: int) -> float | None:
    if not raw:
        return None
    value = float(raw)
    if not math.isfinite(value):
        raise ValueError(f"row {line}: non-finite {key}: {raw!r}")
    return value


def _holding_row(row: list[str], positions: dict[str, int], line: int) -> dict[str, Any]:
    scheme_code = _csv_cell(row, positions, "scheme_code")
    if not scheme_code:
        raise ValueError(f"row {line}: missing scheme_code")
    weight_raw = _csv_cell(row, positions, "weight_pct")
    try:
        weight_pct = float(weight_raw)
    except (TypeError, ValueError) as e:
        raise ValueError(f"row {line}: non-numeric weight_pct: {weight_raw!r}") from e
    if not math.isfinite(weight_pct):
        raise ValueError(f"row {line}: non-finite weight_pct: {weight_raw!r}")

    def empty_to_none(key: str) -> str | None:
        val = _csv_cell(row, positions, key)
        return val if val else None

    out: dict[str, Any] = {
        "as_of": _csv_cell(row, positions, "as_of"),
        "scheme_code": scheme_code,
        "isin": empty_to_none("isin"),
        "instrument_name": _csv_cell(row, positions, "instrument_name"),
        "asset_class": empty_to_none("asset_class"),
        "sector": empty_to_none("sector"),
        "rating": empty_to_none("rating"),
        "market_cap_bucket": empty_to_none("market_cap_bucket"),
        "weight_pct": weight_pct,
    }
    for key in ("pe", "expense"):
        if key in positions:
            out[key] = _optional_metric(_csv_cell(row, positions, key), key, line)
    return out


def parse_holdings_csv(text: str) -> list[dict[str, Any]]:
    reader = csv.reader(io.StringIO(text))
    try:
        raw_headers = next(reader)
    except StopIteration:
        raise ValueError("CSV has no header row") from None
    positions = {header.strip(): index for index, header in enumerate(raw_headers)}
    missing = [h for h in REQUIRED_HEADERS if h not in positions]
    if missing:
        raise ValueError(f"missing required CSV headers: {missing}")

    rows: list[dict[str, Any]] = []
    line = 1
    for row in reader:
        if not row:
            continue
        line += 1
        rows.append(_holding_row(row, positions, line))
    return rows


def replace_scheme_holdings(
    conn: sqlite3.Connection, scheme_code: str, *, commit: bool = True
) -> None:
    conn.execute("DELETE FROM holdings WHERE scheme_code = ?", (scheme_code,))
    if commit:
        conn.commit()


def load_fundamentals(
    conn: sqlite3.Connection,
    as_of: str,
    scheme_code: str,
    *,
    commit: bool = True,
    **fields,
) -> None:
    conn.execute(
        """
        INSERT INTO fundamentals (as_of, scheme_code, expense_ratio, pe, aum_cr, turnover)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(as_of, scheme_code) DO UPDATE SET
          expense_ratio = COALESCE(excluded.expense_ratio, fundamentals.expense_ratio),
          pe = COALESCE(excluded.pe, fundamentals.pe),
          aum_cr = COALESCE(excluded.aum_cr, fundamentals.aum_cr),
          turnover = COALESCE(excluded.turnover, fundamentals.turnover)
        """,
        (
            as_of,
            scheme_code,
            fields.get("expense_ratio"),
            fields.get("pe"),
            fields.get("aum_cr"),
            fields.get("turnover"),
        ),
    )
    if commit:
        conn.commit()


def _delete_replaced_rows(
    conn: sqlite3.Connection, table: str, rows: list[dict[str, Any]]
) -> None:
    seen: set[tuple[str, str]] = set()
    for row in rows:
        key = (str(row["as_of"]), str(row["scheme_code"]))
        if key in seen:
            continue
        seen.add(key)
        conn.execute(f"DELETE FROM {table} WHERE as_of = ? AND scheme_code = ?", key)


def load_mixes(
    conn: sqlite3.Connection, rows: list[dict[str, Any]], *, commit: bool = True
) -> int:
    _delete_replaced_rows(conn, "mixes", rows)
    merged: dict[tuple[str, str, str, str], dict[str, Any]] = {}
    for row in rows:
        key = (
            str(row["as_of"]),
            str(row["scheme_code"]),
            str(row["kind"]),
            str(row["label"]),
        )
        if key not in merged:
            merged[key] = dict(row)
        else:
            merged[key]["weight_pct"] = float(merged[key]["weight_pct"]) + float(
                row["weight_pct"]
            )
    params = [
        (r["as_of"], r["scheme_code"], r["kind"], r["label"], r["weight_pct"])
        for r in merged.values()
    ]
    conn.executemany(
        "INSERT INTO mixes (as_of, scheme_code, kind, label, weight_pct) VALUES (?, ?, ?, ?, ?)",
        params,
    )
    if commit:
        conn.commit()
    return len(params)


def load_holdings(
    conn: sqlite3.Connection, rows: list[dict[str, Any]], *, commit: bool = True
) -> int:
    _delete_replaced_rows(conn, "holdings", rows)
    merged: dict[tuple[str, str, str, str], dict[str, Any]] = {}
    for row in rows:
        key = (
            str(row["as_of"]),
            str(row["scheme_code"]),
            str(row.get("isin") or ""),
            str(row.get("instrument_name") or ""),
        )
        if key not in merged:
            merged[key] = dict(row)
        else:
            merged[key]["weight_pct"] = float(merged[key]["weight_pct"]) + float(
                row["weight_pct"]
            )
    rows = list(merged.values())
    sql = """
    INSERT INTO holdings (
      as_of, scheme_code, isin, instrument_name,
      asset_class, sector, rating, market_cap_bucket, weight_pct
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    """
    params = [
        (
            r["as_of"],
            r["scheme_code"],
            r["isin"],
            r["instrument_name"],
            r["asset_class"],
            r["sector"],
            r["rating"],
            r["market_cap_bucket"],
            r["weight_pct"],
        )
        for r in rows
    ]
    conn.executemany(sql, params)
    if commit:
        conn.commit()
    return len(rows)
