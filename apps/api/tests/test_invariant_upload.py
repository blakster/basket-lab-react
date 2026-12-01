import sqlite3

import pytest

from app.ingest.parse import load_holdings, parse_holdings_csv
from app.ingest.upload import MAX_BYTES, REJECT_MESSAGE, reject_filing, upload_filing
from tests.test_excel import _icici_like_book


def test_reject_filing_exactly_matches_extension_or_size_rule():
    # The rule depends only on two booleans; enumerate the complete 2x2 domain.
    # Boundary probes tie the booleans to the extension set and byte limit.
    representatives = [
        ("x.xlsx", 1, None),
        ("x.pdf", 1, REJECT_MESSAGE),
        ("x.xlsx", MAX_BYTES + 1, REJECT_MESSAGE),
        ("x.pdf", MAX_BYTES + 1, REJECT_MESSAGE),
    ]
    for name, size, expected in representatives:
        assert reject_filing(name, size) == expected
    for name in ("x.xlsx", "x.xls", "x.xlsm", "x.csv", "X.XLSX", "x.XLS"):
        assert reject_filing(name, MAX_BYTES) is None
        assert reject_filing(name, MAX_BYTES + 1) == REJECT_MESSAGE
    for name in ("x.pdf", "x.txt", "x"):
        assert reject_filing(name, 1) == REJECT_MESSAGE


def _seed_old_holding(db, scheme="148401"):
    load_holdings(db, parse_holdings_csv(
        "as_of,scheme_code,isin,instrument_name,asset_class,sector,rating,market_cap_bucket,weight_pct\n"
        f"2026-01-31,{scheme},INEOLD,Old Name,equity,Banks,,,10\n"
    ))


def test_upload_status_month_always_describes_persisted_as_of(db, tmp_path):
    path = _icici_like_book(tmp_path / "flex.xlsx")
    fresh = upload_filing(db, "148401", path, month="2026-07")
    assert fresh.as_of == "2026-07-31"
    assert fresh.state == "fresh"
    stale = upload_filing(db, "148401", path, month="2026-08")
    assert stale.as_of == "2026-07-31"
    assert stale.state == "stale"


def test_failed_upload_write_is_atomic(db, tmp_path, monkeypatch):
    _seed_old_holding(db)
    path = _icici_like_book(tmp_path / "flex.xlsx")
    import app.ingest.upload as upload_module

    def broken_load(conn, rows, **_kwargs):
        conn.execute("DELETE FROM holdings WHERE scheme_code = '148401'")
        raise sqlite3.IntegrityError("simulated write failure")

    monkeypatch.setattr(upload_module, "load_holdings", broken_load)
    with pytest.raises(sqlite3.IntegrityError):
        upload_filing(db, "148401", path, month="2026-07")

    assert db.execute(
        "SELECT instrument_name FROM holdings WHERE scheme_code = '148401'"
    ).fetchall()[0]["instrument_name"] == "Old Name"
    assert db.execute(
        "SELECT COUNT(*) FROM filing_status WHERE scheme_code = '148401'"
    ).fetchone()[0] == 0


def test_upload_does_not_touch_other_schemes_on_failure(db, tmp_path, monkeypatch):
    _seed_old_holding(db, scheme="victim")
    _seed_old_holding(db, scheme="other")
    path = _icici_like_book(tmp_path / "flex.xlsx")
    import app.ingest.upload as upload_module

    monkeypatch.setattr(
        upload_module,
        "load_holdings",
        lambda conn, rows, **_kwargs: (_ for _ in ()).throw(sqlite3.IntegrityError("boom")),
    )
    with pytest.raises(sqlite3.IntegrityError):
        upload_filing(db, "victim", path, month="2026-07")

    assert db.execute("SELECT COUNT(*) FROM holdings WHERE scheme_code = 'other'").fetchone()[0] == 1
