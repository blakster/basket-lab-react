from datetime import date, timedelta

import pytest
from hypothesis import example, given, settings, strategies as st

from app.db import init_db
from app.portfolio_health import HealthPosition, _merge_positions, portfolio_health

PROP = settings(max_examples=8, deadline=None, derandomize=True)
TEXT = st.text(alphabet=st.characters(whitelist_categories=("Ll", "Lu", "Nd")), min_size=1, max_size=10)


def memory_db():
    return init_db(":memory:")


def add_holding(conn, scheme, as_of, name, weight, *, isin=None, asset="equity", sector=None):
    conn.execute(
        "INSERT INTO holdings VALUES (?,?,?,?,?,?,?,?,?)",
        (as_of, scheme, isin, name, asset, sector, None, None, weight),
    )


def add_sector_mix(conn, scheme, as_of, label, weight):
    conn.execute(
        "INSERT INTO mixes VALUES (?,?,?,?,?)",
        (as_of, scheme, "sector", label, weight),
    )


def mf_position(scheme, pct, instrument="mf-instrument", name="Fund"):
    return {
        "instrumentId": instrument,
        "kind": "mf",
        "name": name,
        "isin": None,
        "schemeCode": scheme,
        "portfolioPct": pct,
    }


def stock_position(instrument, name, pct, *, isin=None):
    return {
        "instrumentId": instrument,
        "kind": "stock",
        "name": name,
        "isin": isin,
        "schemeCode": None,
        "portfolioPct": pct,
    }


def health(conn, positions):
    return portfolio_health(conn, {"positions": positions}, None)


@PROP
@given(days_a=st.integers(min_value=1, max_value=900), gap=st.integers(min_value=1, max_value=300), pct=st.floats(min_value=1, max_value=100, allow_nan=False))
def test_791e368_health_asof_scopes_dates_to_analyzed_filings(days_a, gap, pct):
    conn = memory_db()
    base = date(2024, 1, 1) + timedelta(days=days_a)
    older = base.isoformat()
    newer = (base + timedelta(days=gap)).isoformat()
    try:
        add_holding(conn, "OLDER", older, "Older Holding", 10)
        add_holding(conn, "NEWER", newer, "Newer Holding", 10)
        conn.commit()
        older_result = health(conn, [mf_position("OLDER", pct)])
        newer_result = health(conn, [mf_position("NEWER", pct)])
        assert older_result["asOf"] == older
        assert newer_result["asOf"] == newer
    finally:
        conn.close()


@PROP
@given(
    first_pct=st.floats(min_value=1, max_value=40, allow_nan=False),
    second_pct=st.floats(min_value=1, max_value=40, allow_nan=False),
    weight=st.floats(min_value=1, max_value=80, allow_nan=False),
)
def test_8bce677_duplicate_positions_merge_before_overlap_math(first_pct, second_pct, weight):
    conn = memory_db()
    try:
        add_holding(conn, "FUND", "2026-09-30", "HDFC Bank", weight, isin="INEHDFC")
        conn.commit()
        positions = [
            mf_position("FUND", first_pct, instrument="mf-a"),
            mf_position("FUND", second_pct, instrument="mf-b"),
        ]
        result = health(conn, positions)
        assert result["coverage"]["mfTotal"] == 1
        assert result["overlaps"] == []
        exposure = next(row for row in result["stockExposures"] if row["key"] == "i:INEHDFC")
        assert exposure["fundPct"] == pytest.approx((first_pct + second_pct) * weight / 100, abs=0.0001)
    finally:
        conn.close()


@PROP
@given(first_weight=st.floats(min_value=1, max_value=30, allow_nan=False), zero_weight=st.floats(min_value=0, max_value=0, allow_nan=False))
def test_8bce677_later_isin_aliases_rekey_all_rows_before_weighting(first_weight, zero_weight):
    conn = memory_db()
    try:
        add_holding(conn, "FUND", "2026-09-30", "HDFC Bank Ltd", first_weight, isin=None)
        add_holding(conn, "FUND", "2026-09-30", "HDFC Bank Ltd", zero_weight, isin="INEHDFC")
        conn.commit()
        result = health(conn, [mf_position("FUND", 50)])
        exposures = [row for row in result["stockExposures"] if "HDFC" in row["name"].upper()]
        assert len(exposures) == 1
        assert exposures[0]["key"] == "i:INEHDFC"
        assert exposures[0]["fundPct"] == pytest.approx(50 * first_weight / 100, abs=0.0001)
    finally:
        conn.close()


@PROP
@example(marker="bondada", casing="title")
@example(marker="bond", casing="upper")
@given(
    marker=st.sampled_from([
        "bondada", "bond", "bonds", "debenture", "gilt", "gsec", "treps",
        "government security", "government bond", "treasury bill", "commercial paper",
    ]),
    casing=st.sampled_from(["lower", "title", "upper"]),
)
def test_b18217f_fixed_income_markers_are_word_and_phrase_based(marker, casing):
    conn = memory_db()
    if marker == "bondada":
        name = "Bondada Engineering"
    else:
        name = f"7% {marker} 2030"
    if casing == "title":
        name = name.title()
    elif casing == "upper":
        name = name.upper()
    try:
        add_holding(conn, "FUND", "2026-09-30", name, 20, asset=None)
        conn.commit()
        result = health(conn, [mf_position("FUND", 50)])
        has_exposure = bool(result["stockExposures"])
        assert has_exposure == (marker == "bondada")
    finally:
        conn.close()


@PROP
@given(pct=st.floats(min_value=1, max_value=100, allow_nan=False), mix_weight=st.floats(min_value=1, max_value=100, allow_nan=False))
def test_8bce677_sector_exposure_uses_mix_totals_not_stock_rows(pct, mix_weight):
    conn = memory_db()
    try:
        add_holding(conn, "FUND", "2026-09-30", "Row Stock", 80, sector="Row Sector")
        add_sector_mix(conn, "FUND", "2026-09-30", "Mix Sector", mix_weight)
        conn.commit()
        result = health(conn, [mf_position("FUND", pct)])
        sectors = {row["label"]: row for row in result["sectorExposures"]}
        assert "Row Sector" not in sectors
        assert sectors["Mix Sector"]["fundPct"] == pytest.approx(pct * mix_weight / 100, abs=0.0001)
    finally:
        conn.close()


@PROP
@example(newer_mix=True, mix_weight=30.0)
@example(newer_mix=False, mix_weight=30.0)
@given(newer_mix=st.booleans(), mix_weight=st.floats(min_value=1, max_value=100, allow_nan=False))
def test_165c396_current_sector_mix_overrides_only_stale_holdings_sectors(newer_mix, mix_weight):
    conn = memory_db()
    holdings_date = "2026-09-30"
    mix_date = "2026-10-31" if newer_mix else "2026-08-31"
    try:
        add_holding(conn, "FUND", holdings_date, "Row Stock", 80, sector="Row Sector")
        add_sector_mix(conn, "FUND", mix_date, "Mix Sector", mix_weight)
        conn.commit()
        result = health(conn, [mf_position("FUND", 50)])
        labels = {row["label"] for row in result["sectorExposures"]}
        assert labels == {"Mix Sector"} if newer_mix else labels == {"Row Sector"}
    finally:
        conn.close()


@PROP
@given(pct=st.floats(min_value=1, max_value=100, allow_nan=False), weight=st.floats(min_value=1, max_value=100, allow_nan=False))
def test_4c639ef_sector_only_filings_participate_in_health(pct, weight):
    conn = memory_db()
    try:
        add_sector_mix(conn, "FUND", "2026-10-31", "Financials", weight)
        conn.commit()
        result = health(conn, [mf_position("FUND", pct)])
        assert result["coverage"]["mfWithFilings"] == 1
        assert result["asOf"] == "2026-10-31"
        row = next(item for item in result["sectorExposures"] if item["label"] == "Financials")
        assert row["fundPct"] == pytest.approx(pct * weight / 100, abs=0.0001)
    finally:
        conn.close()


@PROP
@given(first_pct=st.floats(min_value=1, max_value=40, allow_nan=False), second_pct=st.floats(min_value=1, max_value=40, allow_nan=False), fund_weight=st.floats(min_value=1, max_value=40, allow_nan=False))
def test_900fb9c_same_isin_position_aliases_merge_across_name_variants(first_pct, second_pct, fund_weight):
    conn = memory_db()
    try:
        add_holding(conn, "FUND", "2026-09-30", "Housing Development Finance Corporation Bank", fund_weight, isin=None)
        conn.commit()
        positions = [
            mf_position("FUND", 20),
            stock_position("stock-a", "HDFC Bank Limited", first_pct, isin="INEHDFC"),
            stock_position("stock-b", "Housing Development Finance Corporation Bank", second_pct, isin="INEHDFC"),
        ]
        result = health(conn, positions)
        exposures = result["stockExposures"]
        assert len(exposures) == 1
        assert exposures[0]["directPct"] == pytest.approx(first_pct + second_pct, abs=0.0001)
        assert exposures[0]["fundPct"] == pytest.approx(20 * fund_weight / 100, abs=0.0001)
    finally:
        conn.close()


@PROP
@given(first_pct=st.floats(min_value=1, max_value=40, allow_nan=False), second_pct=st.floats(min_value=1, max_value=40, allow_nan=False), fund_weight=st.floats(min_value=1, max_value=40, allow_nan=False))
def test_5ce12ff_isinless_position_aliases_merge_across_name_variants(first_pct, second_pct, fund_weight):
    conn = memory_db()
    try:
        add_holding(conn, "FUND", "2026-09-30", "Housing Development Finance Corporation Bank", fund_weight, isin=None)
        conn.commit()
        positions = [
            mf_position("FUND", 20),
            stock_position("stock-a", "HDFC Bank Limited", first_pct),
            stock_position("stock-a", "Housing Development Finance Corporation Bank", second_pct),
        ]
        result = health(conn, positions)
        exposures = result["stockExposures"]
        assert len(exposures) == 1
        assert exposures[0]["directPct"] == pytest.approx(first_pct + second_pct, abs=0.0001)
        assert exposures[0]["fundPct"] == pytest.approx(20 * fund_weight / 100, abs=0.0001)
    finally:
        conn.close()


@PROP
@example(phrase="money market")
@example(phrase="certificate of deposit")
@given(phrase=st.sampled_from(["money market", "treasury bill", "reverse repo", "certificate of deposit"]))
def test_900fb9c_money_market_rows_are_not_equity_exposure(phrase):
    conn = memory_db()
    try:
        add_holding(conn, "FUND", "2026-09-30", f"Liquid {phrase} instrument", 30, asset=None)
        conn.commit()
        result = health(conn, [mf_position("FUND", 50)])
        assert result["stockExposures"] == []
    finally:
        conn.close()


@PROP
@given(gap_days=st.integers(min_value=1, max_value=120))
def test_900fb9c_health_asof_remains_holdings_date_when_mix_is_newer(gap_days):
    conn = memory_db()
    holdings_date = date(2026, 1, 31)
    mix_date = holdings_date + timedelta(days=gap_days)
    try:
        add_holding(conn, "FUND", holdings_date.isoformat(), "Row Stock", 80, sector="Row Sector")
        add_sector_mix(conn, "FUND", mix_date.isoformat(), "Mix Sector", 30)
        conn.commit()
        result = health(conn, [mf_position("FUND", 50)])
        assert result["asOf"] == holdings_date.isoformat()
    finally:
        conn.close()


class CountingAliases(tuple):
    additions = 0

    def __add__(self, other):
        type(self).additions += 1
        return type(self)(super().__add__(other))


@PROP
@given(
    count=st.integers(min_value=2, max_value=24),
    names=st.lists(TEXT, min_size=24, max_size=24, unique=True),
)
def test_3d1d772_position_alias_merge_does_not_concatenate_quadratically(count, names):
    CountingAliases.additions = 0
    positions = [
        HealthPosition(
            instrument_id="stock-a",
            kind="stock",
            name=names[index],
            isin=None,
            scheme_code=None,
            portfolio_pct=0.1,
            name_aliases=CountingAliases((names[index],)),
        )
        for index in range(count)
    ]
    merged = _merge_positions(positions)
    assert len(merged) == 1
    assert set(merged[0].name_aliases) == set(names[:count])
    assert CountingAliases.additions == 0


@PROP
@example(count=201)
@given(count=st.integers(min_value=201, max_value=215))
def test_0772e9a_large_position_lists_are_analyzed(count):
    conn = memory_db()
    positions = [
        mf_position(f"SCHEME{index}", 0.1, instrument=f"mf-{index}", name=f"Fund {index}")
        for index in range(count)
    ]
    try:
        result = health(conn, positions)
        assert result["coverage"]["mfTotal"] == count
    finally:
        conn.close()
