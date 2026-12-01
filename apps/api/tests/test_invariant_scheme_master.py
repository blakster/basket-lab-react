from hypothesis import given, settings
from hypothesis import strategies as st

from app.ingest.scheme_master import SchemeMaster, _norm, month_end
from app.main import _scheme_master, app


def _row(code, name, **overrides):
    row = {
        "scheme_code": code,
        "scheme_name": name,
        "isin": overrides.pop("isin", ""),
        "amc": overrides.pop("amc", "AMC"),
        "scheme_plan": overrides.pop("scheme_plan", ""),
        "scheme_option": overrides.pop("scheme_option", ""),
        "is_active": overrides.pop("is_active", True),
    }
    row.update(overrides)
    return row


@given(text=st.text(max_size=80))
@settings(max_examples=30, deadline=None)
def test_scheme_name_normalization_is_idempotent(text):
    assert _norm(_norm(text)) == _norm(text)


def test_current_isin_successor_requires_exactly_one_active_row():
    isin = "INF0000000S1"
    for old_active in (False, True):
        for new_active in (False, True):
            master = SchemeMaster.from_rows([
                _row("old", "Old Fund", isin=isin, is_active=old_active),
                _row("new", "New Fund", isin=isin, is_active=new_active),
            ])
            result = master.lookup_current_isin(isin)
            if old_active ^ new_active:
                assert result == ("old" if old_active else "new")
            else:
                # With no unique successor the historical ISIN lookup order is kept.
                assert result == "new"


def test_direct_counterpart_boundary_quotient_is_exact():
    cases = 0
    for active in (False, True):
        for same_amc in (False, True):
            for candidates in (1, 2):
                cases += 1
                rows = [
                    _row(
                        "regular",
                        "Example Fund - Regular Plan - Growth",
                        scheme_plan="Regular",
                        scheme_option="Growth",
                    )
                ]
                for index in range(candidates):
                    rows.append(
                        _row(
                            f"direct{index}",
                            "Example Fund - Direct Plan - Growth",
                            scheme_plan="Direct",
                            scheme_option="Growth",
                            amc="AMC" if same_amc else "Other AMC",
                            is_active=active,
                        )
                    )
                counterpart = SchemeMaster.from_rows(rows).direct_counterpart("regular")
                if active and same_amc and candidates == 1:
                    assert counterpart is not None
                    assert counterpart.scheme_code == "direct0"
                else:
                    assert counterpart is None
    # Complete reduced domain: active x same AMC x one/two candidates = 2^3.
    assert cases == 8


def test_isin_lookup_is_exact_not_fuzzy_and_case_insensitive():
    master = SchemeMaster.from_rows([
        _row("fund", "Example Fund", isin="INF000000001"),
    ])

    assert master.lookup_isin("inf000000001") == "fund"
    assert master.lookup_isin("INF000000002") is None
    assert master.lookup_isin("INF00000000") is None


def test_month_end_handles_leap_boundary_cases():
    assert month_end("2024-02") == "2024-02-29"
    assert month_end("2023-02") == "2023-02-28"
    assert month_end("2000-02") == "2000-02-29"
    assert month_end("2100-02") == "2100-02-28"
    assert month_end("2026-04") == "2026-04-30"
    assert month_end("2026-05") == "2026-05-31"


def test_failed_scheme_master_load_is_not_cached(monkeypatch):
    monkeypatch.delattr(app.state, "scheme_master", raising=False)
    monkeypatch.setattr(
        SchemeMaster,
        "load_cached",
        classmethod(lambda cls, path: (_ for _ in ()).throw(OSError("offline"))),
    )

    empty = _scheme_master(app)

    assert empty.by_code("anything") is None
    assert not hasattr(app.state, "scheme_master")
    monkeypatch.undo()
    monkeypatch.delattr(app.state, "scheme_master", raising=False)
    monkeypatch.setattr(
        SchemeMaster,
        "load_cached",
        classmethod(lambda cls, path: SchemeMaster.from_rows([_row("ok", "OK Fund")])),
    )
    try:
        assert _scheme_master(app).by_code("ok") is not None
    finally:
        if hasattr(app.state, "scheme_master"):
            delattr(app.state, "scheme_master")
