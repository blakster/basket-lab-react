import tempfile
from datetime import date, timedelta
from pathlib import Path

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from app.db import init_db
from app.ingest.scheme_master import SchemeMaster
from app.portfolio_commission import ExpenseRatio, commission_check, _cached_expenses, _fresh_expense
from app.portfolio_health import OVERLAP_FLAG_PCT, SECTOR_FLAG_PCT, STOCK_FLAG_PCT, _flags, portfolio_health


def _position(instrument_id="amfi:1", kind="mf", pct=10.0, **extra):
    return {
        "instrumentId": instrument_id,
        "kind": kind,
        "name": extra.pop("name", "Position"),
        "isin": extra.pop("isin", None),
        "schemeCode": extra.pop("scheme_code", "1"),
        "portfolioPct": pct,
        **extra,
    }


@pytest.mark.parametrize("pct", [-0.001, 100.001, float("nan"), float("inf"), -float("inf"), True])
def test_health_portfolio_percentages_are_finite_and_bounded(tmp_path, pct):
    conn = init_db(tmp_path / "basket.sqlite")
    with pytest.raises(ValueError):
        portfolio_health(conn, {"positions": [_position(pct=pct)]}, SchemeMaster([]))
    conn.close()


def test_health_flag_thresholds_are_inclusive_on_the_boundary_quotient():
    below = -0.001
    above = 0.001
    cases = 0
    for overlap_delta in (below, 0.0, above):
        for stock_delta in (below, 0.0, above):
            for sector_delta in (below, 0.0, above):
                cases += 1
                overlaps = [{"pct": OVERLAP_FLAG_PCT + overlap_delta, "fundAName": "A", "fundBName": "B"}]
                stocks = [{"portfolioPct": STOCK_FLAG_PCT + stock_delta, "name": "S"}]
                sectors = [{"portfolioPct": SECTOR_FLAG_PCT + sector_delta, "label": "Banks"}]
                kinds = {flag["kind"] for flag in _flags(overlaps, stocks, sectors, [])}
                assert ("overlap" in kinds) == (overlap_delta >= 0)
                assert ("stock" in kinds) == (stock_delta >= 0)
                assert ("sector" in kinds) == (sector_delta >= 0)
    # Complete three-state boundary quotient: 3^3 cases.
    assert cases == 27


def test_health_stock_exposure_is_direct_plus_weighted_fund_exposure(tmp_path):
    conn = init_db(tmp_path / "basket.sqlite")
    conn.execute(
        "INSERT INTO holdings (as_of, scheme_code, isin, instrument_name, asset_class, sector, rating, market_cap_bucket, weight_pct) VALUES ('2026-09-30', '1', 'INE000000001', 'One', 'equity', 'Banks', NULL, 'large', 50)"
    )
    conn.commit()
    positions = [
        _position(instrument_id="amfi:1", pct=40, scheme_code="1"),
        _position(instrument_id="stock:1", kind="stock", pct=20, isin="INE000000001", name="One", scheme_code=None),
    ]

    result = portfolio_health(conn, {"positions": positions}, SchemeMaster([]))

    row = result["stockExposures"][0]
    assert row["directPct"] == pytest.approx(20.0)
    assert row["fundPct"] == pytest.approx(20.0)
    assert row["portfolioPct"] == pytest.approx(row["directPct"] + row["fundPct"])
    conn.close()


def test_health_never_invents_exposure_without_a_filing(tmp_path):
    conn = init_db(tmp_path / "basket.sqlite")
    result = portfolio_health(conn, {"positions": [_position(pct=100)]}, SchemeMaster([]))
    assert result["coverage"]["mfWithFilings"] == 0
    assert result["overlaps"] == []
    assert result["stockExposures"] == []
    assert result["sectorExposures"] == []
    conn.close()


def test_expense_cache_freshness_boundary_quotient():
    today = date(2026, 9, 30)
    for age in (-1, 0, 45, 46):
        as_of = (today - timedelta(days=age)).isoformat()
        assert _fresh_expense(ExpenseRatio(1.0, as_of), today=today) == (0 <= age <= 45)


def test_cached_expenses_keep_only_parseable_fresh_rows(tmp_path):
    conn = init_db(tmp_path / "basket.sqlite")
    today = date.today().isoformat()
    rows = [
        ("fresh", 1.0, today, today),
        ("stale", 1.0, "2000-01-01", today),
        ("infinite", float("inf"), today, today),
    ]
    conn.executemany("INSERT INTO commission_expense_cache VALUES (?, ?, ?, ?)", rows)
    conn.commit()
    assert set(_cached_expenses(conn, ["fresh", "stale", "infinite"])) == {"fresh"}
    conn.close()


def test_commission_ids_are_deduped_in_first_seen_order_and_capped(tmp_path):
    conn = init_db(tmp_path / "basket.sqlite")
    for instrument_id in ("amfi:a", "amfi:b"):
        conn.execute(
            "INSERT INTO instruments (id, kind, name) VALUES (?, 'mf', 'Example Regular Fund')",
            (instrument_id,),
        )
    conn.commit()
    result = commission_check(conn, SchemeMaster([]), ["amfi:b", "amfi:a", "amfi:b"])
    assert [row["instrumentId"] for row in result["rows"]] == ["amfi:b", "amfi:a"]
    with pytest.raises(ValueError):
        commission_check(conn, SchemeMaster([]), [str(index) for index in range(201)])
    conn.close()


@given(
    regular=st.floats(min_value=0.01, max_value=3.0, allow_nan=False, allow_infinity=False),
    direct=st.floats(min_value=0.01, max_value=3.0, allow_nan=False, allow_infinity=False),
)
@settings(max_examples=25, deadline=None)
def test_commission_gap_is_regular_minus_direct_rounded_to_four(regular, direct):
    master = SchemeMaster.from_rows([
        {"scheme_code": "d", "scheme_name": "Example Fund Direct Plan Growth", "scheme_plan": "Direct", "scheme_option": "Growth", "amc": "AMC"},
        {"scheme_code": "r", "scheme_name": "Example Fund Regular Plan Growth", "scheme_plan": "Regular", "scheme_option": "Growth", "amc": "AMC"},
    ])
    with tempfile.TemporaryDirectory() as tmp:
        conn = init_db(Path(tmp) / "basket.sqlite")
        conn.execute("INSERT INTO instruments (id, kind, name) VALUES ('amfi:r', 'mf', 'Example Fund Regular Plan Growth')")
        conn.commit()
        today = date.today().isoformat()
        result = commission_check(
            conn,
            master,
            ["amfi:r"],
            expense_fetcher=lambda code: ExpenseRatio(regular if code == "r" else direct, today),
        )
        conn.close()
    row = result["rows"][0]
    assert row["regularExpenseRatio"] == regular
    assert row["directExpenseRatio"] == direct
    assert row["expenseGapPct"] == round(regular - direct, 4)


def test_missing_commission_expense_stays_absent_not_zero(tmp_path):
    master = SchemeMaster.from_rows([
        {"scheme_code": "d", "scheme_name": "Example Fund Direct Plan Growth", "scheme_plan": "Direct", "scheme_option": "Growth", "amc": "AMC"},
        {"scheme_code": "r", "scheme_name": "Example Fund Regular Plan Growth", "scheme_plan": "Regular", "scheme_option": "Growth", "amc": "AMC"},
    ])
    conn = init_db(tmp_path / "basket.sqlite")
    conn.execute("INSERT INTO instruments (id, kind, name) VALUES ('amfi:r', 'mf', 'Example Fund Regular Plan Growth')")
    conn.commit()
    result = commission_check(conn, master, ["amfi:r"], expense_fetcher=lambda _code: None)
    row = result["rows"][0]
    assert row["status"] == "missing-expense-ratio"
    assert "regularExpenseRatio" not in row
    assert "directExpenseRatio" not in row
    assert row.get("expenseGapPct") != 0
    conn.close()
