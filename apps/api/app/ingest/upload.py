from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path

from app.filing_status import FilingStatus, record_filing_status
from app.ingest.excel import rows_and_metrics_from_excel
from app.ingest.parse import load_fundamentals, load_holdings, replace_scheme_holdings
from app.ingest.run import rows_from_path

ALLOWED = {".xlsx", ".xls", ".xlsm", ".csv"}
MAX_BYTES = 5 * 1024 * 1024
REJECT_MESSAGE = "Use an AMC portfolio file under 5 MB (.xlsx, .xls, or .csv)."


def reject_filing(name: str, size: int) -> str | None:
    suffix = Path(name).suffix.lower()
    if suffix not in ALLOWED or size > MAX_BYTES:
        return REJECT_MESSAGE
    return None


def _rows_and_metrics(path: Path, suffix: str) -> tuple[list[dict], dict[str, object]]:
    empty: dict[str, object] = {"as_of": None, "aum_cr": None, "turnover": None}
    try:
        if suffix in {".xlsx", ".xlsm", ".xls"}:
            return rows_and_metrics_from_excel(path)
        return rows_from_path(path), empty
    except ValueError:
        return [], empty


def _prepare_rows(rows: list[dict], scheme_code: str, as_of: str) -> list[dict]:
    for rec in rows:
        rec["scheme_code"] = scheme_code
        rec["as_of"] = as_of
        rec.setdefault("instrument_name", rec.get("instrument_name") or "")
        rec.setdefault("asset_class", None)
        rec.setdefault("sector", None)
        rec.setdefault("rating", None)
        rec.setdefault("market_cap_bucket", None)
        rec.setdefault("isin", rec.get("isin"))
    return rows


def upload_filing(conn, scheme_code: str, path: Path, *, month: str) -> FilingStatus:
    message = reject_filing(path.name, path.stat().st_size)
    if message:
        raise ValueError(message)
    suffix = path.suffix.lower()
    rows, metrics = _rows_and_metrics(path, suffix)
    if not rows:
        raise FileNotFoundError("No holdings table in this file.")
    as_of = metrics["as_of"] or next((r.get("as_of") for r in rows if r.get("as_of")), None)
    if not as_of:
        as_of = f"{month}-01"
    state = "fresh" if str(as_of).startswith(month) else "stale"
    now = datetime.now(timezone.utc).isoformat()
    status = FilingStatus(
        scheme_code=scheme_code, state=state, requested_month=month,
        attempted_at=now, finished_at=now, as_of=str(as_of), amc=None,
        source_url=None, reason="user upload",
    )
    with conn:
        replace_scheme_holdings(conn, scheme_code, commit=False)
        load_holdings(conn, _prepare_rows(rows, scheme_code, str(as_of)), commit=False)
        load_fundamentals(
            conn,
            str(as_of),
            scheme_code,
            commit=False,
            aum_cr=metrics["aum_cr"],
            turnover=metrics["turnover"],
        )
        record_filing_status(conn, status, commit=False)
    return status
