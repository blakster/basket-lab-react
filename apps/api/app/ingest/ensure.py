from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Any, Callable

from app.filing_status import (
    FilingStatus,
    filing_statuses,
    record_filing_status,
    serialize_filing_status,
)
from app.ingest.amc_fetch import missing_scheme_codes
from app.ingest.foliyo import FoliyoError, fetch_fund_details, persist_fund_details

# Filings are fetched concurrently but bounded; SQLite writes stay on the
# caller's connection and thread.
FETCH_WORKERS = 8


def scheme_codes_from_body(body: dict[str, Any]) -> list[str]:
    codes = [
        str(fund.get("schemeCode") or "").strip()
        for basket in body.get("baskets") or []
        for fund in basket.get("funds") or []
    ]
    return list(dict.fromkeys(code for code in codes if code))


def ensure_filings(
    conn,
    scheme_codes: list[str],
    *,
    month: str | None = None,
    fetch: Callable[[str], dict[str, Any]] | None = None,
) -> dict[str, Any]:
    month = month or datetime.now(timezone.utc).strftime("%Y-%m")
    codes = list(dict.fromkeys(str(code).strip() for code in scheme_codes if str(code).strip()))
    existing = filing_statuses(conn, codes, month)
    pending = [code for code in codes if existing[code].state != "fresh"]
    fetch_fn = fetch or fetch_fund_details

    fetched_payloads = _fetch_all(fetch_fn, pending)

    from app.db import WRITE_LOCK

    outcomes: dict[str, tuple[str, str | None, str | None, str | None]] = {}
    houses: list[str] = []
    fetched = 0
    now = datetime.now(timezone.utc).isoformat()
    statuses: list[FilingStatus] = []
    with WRITE_LOCK:
        # Another ensure may have persisted while this one was fetching.
        # Do not replace that fresh row with this request's failure.
        current = filing_statuses(conn, codes, month)
        still = [code for code in pending if current[code].state != "fresh"]
        for code in still:
            payload = fetched_payloads[code]
            if isinstance(payload, FoliyoError):
                outcomes[code] = (payload.failure, None, None, payload.reason)
                continue
            if isinstance(payload, Exception):
                # Unexpected fetch error: abort here, after earlier codes persisted,
                # exactly as the sequential loop did.
                raise payload
            try:
                saved = persist_fund_details(conn, code, payload)
            except FoliyoError as exc:
                outcomes[code] = (exc.failure, None, None, exc.reason)
                continue
            fetched += 1
            if saved.amc:
                houses.append(saved.amc)
            outcomes[code] = ("fresh", saved.amc, saved.source_url, None)
        for code in codes:
            if code not in still:
                statuses.append(current[code])
                continue
            statuses.append(_status_for(conn, code, month, now, current[code], outcomes.get(code)))
            record_filing_status(conn, statuses[-1], commit=False)
        if still:
            conn.commit()

    return {
        "fetched": fetched,
        "missing": missing_scheme_codes(conn, codes),
        "amcs": list(dict.fromkeys(houses)),
        "filings": [serialize_filing_status(status) for status in statuses],
    }


def _fetch_all(
    fetch_fn: Callable[[str], dict[str, Any]], codes: list[str]
) -> dict[str, dict[str, Any] | Exception]:
    """Fetch every code concurrently. FoliyoError (and any unexpected error)
    comes back as a value so one fund's failure never stops or reorders the
    others; ensure_filings re-raises unexpected errors in pending order."""
    if not codes:
        return {}
    with ThreadPoolExecutor(max_workers=min(len(codes), FETCH_WORKERS)) as pool:
        futures = {code: pool.submit(fetch_fn, code) for code in codes}
        results: dict[str, dict[str, Any] | Exception] = {}
        for code in codes:
            try:
                results[code] = futures[code].result()
            except Exception as exc:
                results[code] = exc
        return results


def _status_for(
    conn,
    code: str,
    month: str,
    now: str,
    previous: FilingStatus,
    outcome: tuple[str, str | None, str | None, str | None] | None,
) -> FilingStatus:
    row = conn.execute(
        """
        SELECT MAX(as_of) AS as_of FROM (
          SELECT as_of FROM holdings WHERE scheme_code = ?
          UNION ALL
          SELECT as_of FROM mixes WHERE scheme_code = ?
        )
        """,
        (code, code),
    ).fetchone()
    as_of = row["as_of"] if row is not None else None
    state, amc, source_url, reason = outcome or ("unmapped", None, None, None)
    # "fresh" here means fetched during the requested month. AMC filings lag
    # by a month, so tying it to as_of would refetch every scheme on every call.
    if state == "fresh":
        as_of = as_of or previous.as_of
    elif as_of:
        state = "stale"
        amc = amc or previous.amc
        source_url = source_url or previous.source_url
    return FilingStatus(
        scheme_code=code,
        state=state,
        requested_month=month,
        attempted_at=now,
        finished_at=now,
        as_of=as_of,
        amc=amc,
        source_url=source_url,
        reason=reason,
    )
