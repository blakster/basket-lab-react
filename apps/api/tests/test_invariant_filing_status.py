import copy
import tempfile
from pathlib import Path

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from app.db import init_db
from app.filing_status import FilingStatus, filing_statuses, record_filing_status
from app.ingest.ensure import ensure_filings
from tests.test_foliyo import PAYLOAD


def _payload_as_of(as_of):
    payload = copy.deepcopy(PAYLOAD)
    for key in ("holdings", "asset_allocation", "sector_allocation", "portfolio_stats"):
        payload[key]["as_of"] = as_of
    payload["overview"]["aum_as_of"] = as_of
    return payload


def test_lagging_filing_is_fetched_once_per_month(db):
    calls: list[str] = []

    def fetch(code):
        calls.append(code)
        return _payload_as_of("2026-07-31")

    first = ensure_filings(db, ["118741"], month="2026-09", fetch=fetch)
    second = ensure_filings(db, ["118741"], month="2026-09", fetch=fetch)

    assert calls == ["118741"]
    assert first["filings"][0]["asOf"] == "2026-07-31"
    assert second["filings"][0]["asOf"] == "2026-07-31"
    assert second["fetched"] == 0


@pytest.mark.xfail(
    strict=True,
    reason="open: ensure calls a lagging filing fresh; upload and derived status call it stale",
)
def test_fresh_means_as_of_in_requested_month_everywhere(db):
    result = ensure_filings(
        db,
        ["118741"],
        month="2026-09",
        fetch=lambda _code: _payload_as_of("2026-07-31"),
    )

    assert result["filings"][0]["state"] == "stale"


def test_ensure_freshness_sees_mix_only_filings(db):
    payload = _payload_as_of("2026-09-30")
    payload["holdings"] = {"as_of": "2026-09-30", "items": []}

    result = ensure_filings(db, ["118741"], month="2026-09", fetch=lambda _code: payload)

    assert result["filings"][0]["state"] == "fresh"
    assert result["filings"][0]["asOf"] == "2026-09-30"


def test_ensure_reports_as_of_from_mix_only_filings(db):
    payload = _payload_as_of("2026-08-31")
    payload["holdings"] = {"as_of": "2026-08-31", "items": []}

    result = ensure_filings(db, ["118741"], month="2026-09", fetch=lambda _code: payload)

    assert result["filings"][0]["asOf"] == "2026-08-31"


def test_fresh_rows_are_not_refetched(db):
    db.execute(
        "INSERT INTO mixes (as_of, scheme_code, kind, label, weight_pct) VALUES ('2026-09-30', '118741', 'sector', 'Banks', 1)"
    )
    record_filing_status(
        db,
        FilingStatus(
            scheme_code="118741",
            state="fresh",
            requested_month="2026-09",
            attempted_at="2026-09-01T00:00:00+00:00",
            finished_at="2026-09-01T00:00:01+00:00",
            as_of="2026-09-30",
            amc="AMC",
            source_url="https://example.test",
            reason=None,
        ),
    )

    def forbidden(_code):
        raise AssertionError("fresh filing was refetched")

    result = ensure_filings(db, ["118741"], month="2026-09", fetch=forbidden)
    assert result["filings"][0]["state"] == "fresh"
    assert result["fetched"] == 0


def test_every_declared_filing_state_round_trips(db):
    states = ["fresh", "stale", "missing-source", "download-failed", "parse-failed", "unmapped"]
    for state in states:
        status = FilingStatus(
            scheme_code=f"state:{state}",
            state=state,
            requested_month="2026-09",
            attempted_at="2026-09-01T00:00:00+00:00",
            finished_at="2026-09-01T00:00:01+00:00",
            as_of=None,
            amc=None,
            source_url=None,
            reason=None,
        )
        record_filing_status(db, status)
        assert filing_statuses(db, [status.scheme_code], "2026-09")[status.scheme_code] == status


@given(
    state=st.sampled_from(["fresh", "stale", "missing-source", "download-failed", "parse-failed", "unmapped"]),
    as_of=st.one_of(st.none(), st.dates().map(str)),
    reason=st.one_of(st.none(), st.text(max_size=20)),
)
@settings(max_examples=30, deadline=None)
def test_filing_status_round_trips_without_inventing_fields(state, as_of, reason):
    status = FilingStatus(
        scheme_code="roundtrip",
        state=state,
        requested_month="2026-09",
        attempted_at="2026-09-01T00:00:00+00:00",
        finished_at="2026-09-01T00:00:01+00:00",
        as_of=as_of,
        amc=None,
        source_url=None,
        reason=reason,
    )
    with tempfile.TemporaryDirectory() as tmp:
        db = init_db(Path(tmp) / "basket.sqlite")
        record_filing_status(db, status)
        assert filing_statuses(db, ["roundtrip"], "2026-09")["roundtrip"] == status
        db.close()


def test_missing_status_is_derived_from_latest_data_month(db):
    db.execute(
        "INSERT INTO holdings (as_of, scheme_code, isin, instrument_name, asset_class, sector, rating, market_cap_bucket, weight_pct) VALUES ('2026-09-30', 'current', NULL, 'n', NULL, NULL, NULL, NULL, 1)"
    )
    db.execute(
        "INSERT INTO holdings (as_of, scheme_code, isin, instrument_name, asset_class, sector, rating, market_cap_bucket, weight_pct) VALUES ('2026-08-31', 'old', NULL, 'n', NULL, NULL, NULL, NULL, 1)"
    )
    db.commit()

    statuses = filing_statuses(db, ["current", "old", "none"], "2026-09")

    assert statuses["current"].state == "fresh"
    assert statuses["old"].state == "stale"
    assert statuses["none"].state == "unmapped"
    assert statuses["none"].as_of is None
