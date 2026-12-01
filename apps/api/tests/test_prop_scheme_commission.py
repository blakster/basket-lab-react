import math
from datetime import date, timedelta

import pytest
from hypothesis import HealthCheck, example, given, settings, strategies as st

import app.portfolio_commission as commission_module
from app.db import init_db
from app.ingest.scheme_master import SchemeMaster, _family_key
from app.portfolio import scheme_code_for_instrument
from app.portfolio_commission import (
    EXPENSE_RATIO_FRESH_DAYS,
    ExpenseRatio,
    commission_check,
    fetch_expense_ratio,
    _cache_expenses,
    _expense_ratios,
    _fresh_expense,
)

PROP = settings(
    max_examples=8,
    deadline=None,
    derandomize=True,
    suppress_health_check=[HealthCheck.function_scoped_fixture],
)
TEXT = st.text(alphabet=st.characters(whitelist_categories=("Ll", "Lu", "Nd")), min_size=1, max_size=10)


def memory_db():
    return init_db(":memory:")


def row(code, name, isin, *, amc="Prop AMC", plan="", active=True, isin2=""):
    return {
        "scheme_code": code,
        "scheme_name": name,
        "isin": isin,
        "amc": amc,
        "scheme_plan": plan,
        "is_active": active,
        "isin2": isin2,
    }


@PROP
@example(age=60, value=1.0)
@example(age=0, value=1.0)
@given(age=st.integers(min_value=-10, max_value=100), value=st.floats(min_value=0.01, max_value=3, allow_nan=False))
def test_68188c2_expense_ratios_older_than_45_days_are_stale(age, value):
    today = date(2026, 10, 31)
    as_of = today - timedelta(days=age)
    expense = ExpenseRatio(value, as_of.isoformat())
    assert _fresh_expense(expense, today=today) == (0 <= age <= EXPENSE_RATIO_FRESH_DAYS)


@PROP
@example(cache_age=60, fetched_age=0, cached_value=1.1, fetched_value=1.7)
@example(cache_age=0, fetched_age=60, cached_value=1.1, fetched_value=1.7)
@given(
    cache_age=st.integers(min_value=-2, max_value=70),
    fetched_age=st.integers(min_value=-2, max_value=70),
    cached_value=st.floats(min_value=0.1, max_value=1.5, allow_nan=False),
    fetched_value=st.floats(min_value=1.6, max_value=3.0, allow_nan=False),
)
def test_ff05fe5_expense_cache_uses_only_fresh_ratios(cache_age, fetched_age, cached_value, fetched_value):
    conn = memory_db()
    today = date.today()
    cached_as_of = (today - timedelta(days=cache_age)).isoformat()
    fetched_as_of = (today - timedelta(days=fetched_age)).isoformat()
    calls = []

    def fetch(code):
        calls.append(code)
        return ExpenseRatio(fetched_value, fetched_as_of)

    try:
        conn.execute(
            "INSERT INTO commission_expense_cache VALUES ('C',?,?, 'now')",
            (cached_value, cached_as_of),
        )
        conn.commit()
        result = _expense_ratios(conn, ["C"], fetch)
        cache_is_fresh = 0 <= cache_age <= EXPENSE_RATIO_FRESH_DAYS
        fetched_is_fresh = 0 <= fetched_age <= EXPENSE_RATIO_FRESH_DAYS
        if cache_is_fresh:
            assert calls == []
            assert result["C"].value == pytest.approx(cached_value)
        else:
            assert calls == ["C"]
            if fetched_is_fresh:
                assert result["C"].value == pytest.approx(fetched_value)
                stored = conn.execute(
                    "SELECT expense_ratio FROM commission_expense_cache WHERE scheme_code='C'"
                ).fetchone()[0]
                assert stored == pytest.approx(fetched_value)
            else:
                assert "C" not in result
                stored = conn.execute(
                    "SELECT expense_ratio FROM commission_expense_cache WHERE scheme_code='C'"
                ).fetchone()[0]
                assert stored == pytest.approx(cached_value)
    finally:
        conn.close()


@PROP
@example(raw=math.inf)
@example(raw=math.nan)
@given(raw=st.one_of(
    st.floats(min_value=0.01, max_value=3, allow_nan=False),
    st.just(math.inf), st.just(-math.inf), st.just(math.nan),
    st.booleans(), st.sampled_from(["bad", "", None]),
))
def test_703af1f_expense_ratio_rejects_nonfinite_upstream_numbers(monkeypatch, raw):
    monkeypatch.setattr(
        commission_module,
        "call_foliyo_tool",
        lambda *_args, **_kwargs: {"overview": {"expense_ratio_pct": raw, "expense_ratio_as_of": "2026-10-31"}},
    )
    result = fetch_expense_ratio("123456")
    finite = isinstance(raw, (int, float)) and not isinstance(raw, bool) and math.isfinite(raw)
    if finite:
        assert result is not None and result.value == pytest.approx(float(raw))
    else:
        assert result is None


@PROP
@given(age=st.integers(min_value=0, max_value=44), value=st.floats(min_value=0.1, max_value=3, allow_nan=False))
def test_ff05fe5_broken_expense_cache_never_hides_current_fetch(age, value):
    conn = memory_db()
    as_of = (date.today() - timedelta(days=age)).isoformat()
    conn.close()

    def fetch(code):
        return ExpenseRatio(value, as_of)

    result = _expense_ratios(conn, ["C"], fetch)
    assert result["C"].value == pytest.approx(value)
    _cache_expenses(conn, {"C": ExpenseRatio(value, as_of)})


@PROP
@given(
    cached_ratio=st.floats(min_value=2.0, max_value=3.0, allow_nan=False),
    current_ratio=st.floats(min_value=0.1, max_value=1.0, allow_nan=False),
)
def test_5b7031e_fundamental_rows_never_override_current_expense_fetch(cached_ratio, current_ratio):
    conn = memory_db()
    as_of = date.today().isoformat()
    master = SchemeMaster.from_rows([
        row("REG", "Cache Fund Regular Plan Growth", "INFREG", amc="Prop AMC", plan="regular"),
        row("DIR", "Cache Fund Direct Plan Growth", "INFDIR", amc="Prop AMC", plan="direct"),
    ])
    try:
        conn.execute(
            "INSERT INTO instruments VALUES ('amfi:REG','mf','Cache Fund Regular Plan Growth','INFREG',NULL)"
        )
        for code in ("REG", "DIR"):
            conn.execute(
                "INSERT INTO fundamentals VALUES (?,?,?,?,?,?)",
                (as_of, code, cached_ratio, None, None, None),
            )
        conn.commit()

        def fetch(code):
            return ExpenseRatio(current_ratio, as_of)

        result = commission_check(conn, master, ["amfi:REG"], expense_fetcher=fetch, cache_conn=conn)
        assert result["rows"][0]["regularExpenseRatio"] == pytest.approx(current_ratio)
        assert result["rows"][0]["directExpenseRatio"] == pytest.approx(current_ratio)
    finally:
        conn.close()


@PROP
@given(raw_active=st.one_of(
    st.booleans(),
    st.sampled_from(["true", "false", "TRUE", "False", "0", "no", "yes", ""]),
))
def test_703af1f_scheme_master_preserves_boolean_inactive_flags(raw_active):
    master = SchemeMaster.from_rows([row("C", "Fund", "INF", active=raw_active)])
    item = master.by_code("C")
    if isinstance(raw_active, bool):
        expected = raw_active
    else:
        expected = str(raw_active if raw_active is not None else "true").strip().lower() not in {"false", "0", "no"}
    assert item is not None and item.is_active is expected


@PROP
@given(content_type=st.sampled_from(["text/plain", "text/json", "application/octet-stream", "application/xml"]))
def test_703af1f_commission_check_refuses_non_json_content_type(client, content_type):
    response = client.post(
        "/api/portfolio/commission-check",
        content="{}",
        headers={"content-type": content_type},
    )
    assert response.status_code == 415


@PROP
@given(
    family_prefix=TEXT,
    punctuation=st.sampled_from([" - ", " – ", " (", "-"]),
    option=st.sampled_from(["Growth", "Bonus", "IDCW"]),
)
def test_703af1f_regular_inside_fund_name_survives_family_matching(family_prefix, punctuation, option):
    close = ")" if punctuation == " (" else ""
    name = f"{family_prefix} Regular Savings Fund{punctuation}Direct Plan{close} {option}"
    tokens = _family_key(name).split()
    assert "regular" in tokens
    assert "savings" in tokens


@PROP
@example(case="unique", family="Alpha")
@example(case="ambiguous", family="Alpha")
@example(case="wrong-amc", family="Alpha")
@given(case=st.sampled_from(["unique", "ambiguous", "wrong-amc"]), family=TEXT)
def test_703af1f_direct_counterpart_requires_unique_same_amc_match(case, family):
    regular_name = f"{family} Fund Regular Plan Growth"
    direct_name = f"{family} Fund Direct Plan Growth"
    rows = [
        row("R", regular_name, "INFR", amc="Prop AMC"),
        row("D", direct_name, "INFD", amc="Prop AMC"),
    ]
    if case == "ambiguous":
        rows.append(row("D2", direct_name, "INFD2", amc="Prop AMC"))
    if case == "wrong-amc":
        rows[1]["amc"] = "Other AMC"
    master = SchemeMaster.from_rows(rows)
    direct = master.direct_counterpart("R")
    if case == "unique":
        assert direct is not None and direct.scheme_code == "D"
    else:
        assert direct is None


@PROP
@example(reverse=False, family="Alpha")
@given(reverse=st.booleans(), family=TEXT)
def test_703af1f_shared_isin_lookup_uses_exact_scheme_name(reverse, family):
    exact = f"{family} Legacy Fund Growth"
    other = f"{family} Other Fund Growth"
    rows = [
        row("EXACT", exact, "INFSHARED", active=False),
        row("OTHER", other, "INFSHARED", active=True),
    ]
    if reverse:
        rows.reverse()
    master = SchemeMaster.from_rows(rows)
    assert master.lookup_isin("infshared", scheme_name=exact) == "EXACT"


@PROP
@given(family=TEXT, noise=st.sampled_from(["Direct Plan", "Growth", "Regular Plan"]))
def test_ee50167_portfolio_isin_miss_never_falls_back_to_fuzzy_names(family, noise):
    master = SchemeMaster.from_rows([
        row("SIMILAR", f"{family} Fund {noise}", "INFOTHER"),
    ])
    assert scheme_code_for_instrument(
        "isin:INFMISSING", "INFMISSING", master, f"{family} Fund {noise}"
    ) is None


@PROP
@given(family=TEXT, semi=st.sampled_from(["Semi Annual", "Half Yearly"]))
def test_ff05fe5_growth_plan_and_semi_annual_wrappers_match_direct(family, semi):
    master = SchemeMaster.from_rows([
        row("D1", f"{family} Advantage Fund - Growth - Direct Plan", "INFD1", amc="Prop AMC", plan="direct"),
        row("R1", f"{family} Advantage Fund - Growth Plan", "INFR1", amc="Prop AMC", plan=""),
        row("D2", f"{family} Income Fund - Direct - {semi} IDCW", "INFD2", amc="Prop AMC", plan="direct"),
        row("R2", f"{family} Income Fund - Regular - {semi} IDCW", "INFR2", amc="Prop AMC", plan="regular"),
    ])
    assert master.direct_counterpart("R1").scheme_code == "D1"
    assert master.direct_counterpart("R2").scheme_code == "D2"


@PROP
@given(family=TEXT)
def test_09aab3e_commission_resolution_prefers_active_isin_successor(family):
    inactive = row(
        "OLD", f"{family} Fund Regular Plan Growth", "INFSHARED", active=False, plan="regular"
    )
    active = row(
        "NEW", f"{family} Fund Direct Plan Growth", "INFSHARED", active=True, plan="direct"
    )
    master = SchemeMaster.from_rows([inactive, active])
    assert scheme_code_for_instrument(
        "isin:INFSHARED", "INFSHARED", master, inactive["scheme_name"], prefer_current=True
    ) == "NEW"


@PROP
@given(family=TEXT)
def test_73aad4b_legacy_amfi_holding_resolves_current_isin_successor(family):
    inactive = row(
        "OLD", f"{family} Fund Regular Plan Growth", "INFSHARED", active=False, plan="regular"
    )
    successor = row(
        "SUCCESSOR", f"{family} Fund Regular Plan Growth", "INFSHARED", active=True, plan="regular"
    )
    master = SchemeMaster.from_rows([inactive, successor])
    assert scheme_code_for_instrument(
        "amfi:OLD", "INFSHARED", master, inactive["scheme_name"], prefer_current=True
    ) == "SUCCESSOR"


@PROP
@given(family=TEXT)
def test_3bd5e6b_active_explicit_amfi_wins_over_shared_isin_successor(family):
    regular = row(
        "REG", f"{family} Fund Regular Plan Growth", "INFSHARED", active=True, plan="regular"
    )
    direct = row(
        "DIR", f"{family} Fund Direct Plan Growth", "INFSHARED", active=True, plan="direct"
    )
    master = SchemeMaster.from_rows([regular, direct])
    assert scheme_code_for_instrument(
        "amfi:REG", "INFSHARED", master, f"{family.lower()} active regular growth", prefer_current=True
    ) == "REG"


@PROP
@given(age=st.integers(min_value=0, max_value=44), family=TEXT)
def test_1c0e211_unlabeled_legacy_plan_matches_direct_counterpart(age, family):
    conn = memory_db()
    regular_name = f"{family} Fund Growth"
    direct_name = f"{family} Fund Direct Plan Growth"
    as_of = (date.today() - timedelta(days=age)).isoformat()
    master = SchemeMaster.from_rows([
        row("REG", regular_name, "INFREG", amc="Prop AMC", active=False),
        row("DIR", direct_name, "INFDIR", amc="Prop AMC", active=True),
    ])
    try:
        conn.execute(
            "INSERT INTO instruments VALUES ('amfi:REG','mf',?,?,NULL)",
            (regular_name, "INFREG"),
        )
        conn.commit()

        def fetch(code):
            return ExpenseRatio(1.8 if code == "REG" else 0.8, as_of)

        result = commission_check(conn, master, ["amfi:REG"], expense_fetcher=fetch)
        assert result["rows"][0]["status"] == "ready"
        assert result["rows"][0]["directSchemeCode"] == "DIR"
        assert result["rows"][0]["expenseGapPct"] == pytest.approx(1.0)
    finally:
        conn.close()


@PROP
@given(isin2=TEXT.map(lambda s: "inf" + s.lower()), code=st.integers(min_value=100000, max_value=999999).map(str))
def test_1c0e211_secondary_isins_resolve_to_scheme_codes(isin2, code):
    master = SchemeMaster.from_rows([
        row(code, "Secondary Fund Direct Growth", "INFPRIMARY", isin2=isin2.upper()),
    ])
    assert master.lookup_isin(isin2.upper()) == code
    assert master.lookup_isin(isin2.lower()) == code
