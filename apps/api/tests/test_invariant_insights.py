import tempfile
from pathlib import Path

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from app.db import init_db
from app.filing_status import FilingStatus, record_filing_status
from app.insights import CREDIT_NOTE_NO_DEBT, compute_insights


def _conn(tmp):
    return init_db(Path(tmp) / "basket.sqlite")


def _insert_holding(conn, scheme, isin, name, weight, asset="equity", sector="Banks", rating=None, mcap="large"):
    conn.execute(
        "INSERT INTO holdings (as_of, scheme_code, isin, instrument_name, asset_class, sector, rating, market_cap_bucket, weight_pct) VALUES (?,?,?,?,?,?,?,?,?)",
        ("2026-09-30", scheme, isin, name, asset, sector, rating, mcap, weight),
    )
    conn.commit()


def _body(*baskets):
    return {"baskets": [{"id": bid, "funds": funds} for bid, funds in baskets]}


def test_newer_mix_does_not_hide_older_holdings_or_relabel_them():
    with tempfile.TemporaryDirectory() as tmp:
        conn = _conn(tmp)
        conn.execute(
            "INSERT INTO holdings (as_of, scheme_code, isin, instrument_name, asset_class, sector, rating, market_cap_bucket, weight_pct) VALUES ('2026-07-31', 's', 'INE000000001', 'July Bank', 'equity', 'Banks', NULL, 'large', 10)"
        )
        conn.execute(
            "INSERT INTO mixes (as_of, scheme_code, kind, label, weight_pct) VALUES ('2026-08-31', 's', 'sector', 'August Sector', 40)"
        )
        conn.execute(
            "INSERT INTO fundamentals (as_of, scheme_code, expense_ratio, pe, aum_cr, turnover) VALUES ('2026-08-31', 's', 0.5, 20, 100, NULL)"
        )
        record_filing_status(
            conn,
            FilingStatus(
                scheme_code="s",
                state="fresh",
                requested_month="2026-09",
                attempted_at="2026-09-01T00:00:00+00:00",
                finished_at="2026-09-01T00:00:01+00:00",
                as_of="2026-08-31",
                amc=None,
                source_url=None,
                reason=None,
            ),
        )
        result = compute_insights(conn, _body(("b", [{"schemeCode": "s", "weight": 100}])))
        conn.close()
    basket = result["baskets"][0]
    assert result["asOf"] == "2026-07-31"
    assert basket["filingAsOf"] == "2026-07-31"
    assert basket["holdings"][0]["name"] == "July Bank"
    assert basket["sector"].get("August Sector") == pytest.approx(40)
    assert basket["expenseRatio"] == pytest.approx(0.5)


@given(
    holding_weight=st.floats(min_value=0.01, max_value=99.0, allow_nan=False, allow_infinity=False),
    fund_weight=st.floats(min_value=0.0, max_value=100.0, allow_nan=False, allow_infinity=False),
)
@settings(max_examples=30, deadline=None)
def test_basket_weights_scale_holdings_linearly(holding_weight, fund_weight):
    with tempfile.TemporaryDirectory() as tmp:
        conn = _conn(tmp)
        _insert_holding(conn, "s", "INE000000001", "One", holding_weight)
        result = compute_insights(conn, _body(("b", [{"schemeCode": "s", "weight": fund_weight}])))
        conn.close()
    basket = result["baskets"][0]
    assert basket["holdings"][0]["weight"] == pytest.approx(holding_weight * fund_weight / 100.0)
    assert basket["sector"]["Banks"] == pytest.approx(holding_weight * fund_weight / 100.0)


@given(
    left=st.floats(min_value=0.01, max_value=90.0, allow_nan=False, allow_infinity=False),
    right=st.floats(min_value=0.01, max_value=90.0, allow_nan=False, allow_infinity=False),
)
@settings(max_examples=30, deadline=None)
def test_overlap_is_symmetric_under_basket_order(left, right):
    with tempfile.TemporaryDirectory() as tmp:
        conn = _conn(tmp)
        _insert_holding(conn, "A", "INE000000001", "One", left)
        _insert_holding(conn, "B", "INE000000001", "One", right)
        forward = compute_insights(conn, _body(("x", [{"schemeCode": "A", "weight": 100}]), ("y", [{"schemeCode": "B", "weight": 100}])))
        reverse = compute_insights(conn, _body(("y", [{"schemeCode": "B", "weight": 100}]), ("x", [{"schemeCode": "A", "weight": 100}])))
        conn.close()
    assert forward["overlap"]["x|y"] == pytest.approx(min(left, right))
    assert reverse["overlap"]["x|y"] == pytest.approx(forward["overlap"]["x|y"])
    row = forward["overlapHoldings"]["x|y"][0]
    assert row["weightA"] == pytest.approx(left)
    assert row["weightB"] == pytest.approx(right)


def test_overlap_holdings_are_positive_sorted_and_capped():
    with tempfile.TemporaryDirectory() as tmp:
        conn = _conn(tmp)
        for index in range(20):
            weight = 0 if index == 19 else index + 1
            _insert_holding(conn, "A", f"INE{index:09d}", f"Name {index:02d}", weight)
            _insert_holding(conn, "B", f"INE{index:09d}", f"Name {index:02d}", weight)
        result = compute_insights(conn, _body(("x", [{"schemeCode": "A", "weight": 100}]), ("y", [{"schemeCode": "B", "weight": 100}])))
        conn.close()
    rows = result["overlapHoldings"]["x|y"]
    assert len(rows) == 15
    assert all(row["minWeight"] > 0 for row in rows)
    assert [row["minWeight"] for row in rows] == sorted((row["minWeight"] for row in rows), reverse=True)


def test_missing_metrics_stay_none_and_never_become_zero():
    with tempfile.TemporaryDirectory() as tmp:
        conn = _conn(tmp)
        _insert_holding(conn, "s", "INE000000001", "One", 10)
        conn.execute(
            "INSERT INTO fundamentals (as_of, scheme_code, expense_ratio, pe, aum_cr, turnover) VALUES ('2026-09-30', 's', NULL, NULL, NULL, NULL)"
        )
        conn.commit()
        result = compute_insights(conn, _body(("b", [{"schemeCode": "s", "weight": 100}])))
        conn.close()
    basket = result["baskets"][0]
    assert basket["expenseRatio"] is None
    assert basket["pe"] is None
    assert basket["aumCr"] is None
    assert basket["turnover"] is None
    assert basket["fundMetrics"] == [{"schemeCode": "s", "aumCr": None, "turnover": None}]


def test_credit_is_none_exactly_when_no_debt_is_present():
    with tempfile.TemporaryDirectory() as tmp:
        conn = _conn(tmp)
        _insert_holding(conn, "eq", "INE000000001", "Equity", 10, asset="equity")
        equity = compute_insights(conn, _body(("b", [{"schemeCode": "eq", "weight": 100}])))["baskets"][0]
        _insert_holding(conn, "debt", "IN0000000001", "Bond", 20, asset="debt", rating="CRISIL AA+")
        debt = compute_insights(conn, _body(("b", [{"schemeCode": "debt", "weight": 100}])))["baskets"][0]
        conn.close()
    assert equity["credit"] is None
    assert equity["creditNote"] == CREDIT_NOTE_NO_DEBT
    assert debt["credit"] == {"AA": 20.0}
    assert debt["creditNote"] is None


def test_missing_schemes_are_exactly_schemes_without_holdings_or_mixes():
    with tempfile.TemporaryDirectory() as tmp:
        conn = _conn(tmp)
        _insert_holding(conn, "has-holdings", "INE000000001", "One", 10)
        conn.execute(
            "INSERT INTO mixes (as_of, scheme_code, kind, label, weight_pct) VALUES ('2026-09-30', 'has-mix', 'sector', 'Banks', 10)"
        )
        conn.commit()
        result = compute_insights(conn, _body(("b", [
            {"schemeCode": "has-holdings", "weight": 30},
            {"schemeCode": "has-mix", "weight": 30},
            {"schemeCode": "missing", "weight": 40},
        ])))
        conn.close()
    assert result["baskets"][0]["missingSchemes"] == ["missing"]


def test_equity_split_has_exactly_the_four_contract_buckets():
    with tempfile.TemporaryDirectory() as tmp:
        conn = _conn(tmp)
        _insert_holding(conn, "s", "INE000000001", "One", 10, mcap="unexpected")
        result = compute_insights(conn, _body(("b", [{"schemeCode": "s", "weight": 100}])))
        conn.close()
    split = result["baskets"][0]["equitySplit"]
    assert set(split) == {"large", "mid", "small", "unclassified"}
    assert split["unclassified"] == pytest.approx(10.0)
    assert all(value >= 0 for value in split.values())
