from __future__ import annotations

import math
from datetime import date, timedelta

import pytest


def _trading_dates(start: date, count: int) -> list[str]:
    dates: list[str] = []
    cur = start
    while len(dates) < count:
        if cur.weekday() < 5:
            dates.append(cur.isoformat())
        cur += timedelta(days=1)
    return dates


def _synth_series(n_days: int = 160) -> dict[str, list[dict[str, object]]]:
    days = _trading_dates(date(2023, 1, 2), n_days)
    # Distinct return/vol regimes with low correlation so weights differ clearly.
    r_a = [0.0012 + (0.014 if i % 2 == 0 else -0.011) for i in range(n_days)]
    r_b = [0.0008 + (0.008 if i % 3 == 0 else -0.003) for i in range(n_days)]
    r_c = [0.0004 + (0.002 if i % 4 == 0 else -0.001) for i in range(n_days)]
    out: dict[str, list[dict[str, object]]] = {}
    for code, rets in (("118741", r_a), ("122639", r_b), ("140084", r_c)):
        px = 100.0
        rows = []
        for day, r in zip(days, rets):
            px *= 1.0 + r
            rows.append({"date": day, "nav": round(px, 4)})
        out[code] = rows
    return out


def test_optimize_valid_three_fund_basket(client):
    payload = {
        "series": _synth_series(160),
        "rfAnnual": 0.065,
        "currentWeights": {"118741": 33.34, "122639": 33.33, "140084": 33.33},
    }
    res = client.post("/api/optimize", json=payload)
    assert res.status_code == 200
    body = res.json()

    assert body["alignedDays"] == 160
    assert body["rfAnnual"] == 0.065
    assert body["current"] is not None
    assert sum(body["current"]["weights"].values()) == pytest.approx(100.0, abs=1e-9)

    for key in ("min_volatility", "max_sharpe", "hrp"):
        strat = body["strategies"][key]
        assert strat["available"] is True
        weights = strat["weights"]
        assert set(weights.keys()) == {"118741", "122639", "140084"}
        assert all(w >= 0.0 for w in weights.values())
        assert sum(weights.values()) == pytest.approx(100.0, abs=1e-9)
        assert math.isfinite(strat["expectedReturnPct"])
        assert math.isfinite(strat["volatilityPct"])
        if strat["riskContributions"] is not None:
            assert sum(strat["riskContributions"].values()) == pytest.approx(100.0, abs=0.05)

    assert body["strategies"]["min_volatility"]["volatilityPct"] <= (
        body["current"]["volatilityPct"] + 1e-6
    )


def test_optimize_handles_constant_nav_fund_gracefully(client):
    days = _trading_dates(date(2023, 1, 2), 90)
    const_rows = [{"date": d, "nav": 100.0} for d in days]
    moving_rows = [
        {"date": d, "nav": round(100.0 * (1.0005 + (0.004 if i % 2 else -0.002)) ** i, 4)}
        for i, d in enumerate(days)
    ]
    res = client.post(
        "/api/optimize",
        json={"series": {"A": const_rows, "B": moving_rows}, "rfAnnual": 0.0},
    )
    assert res.status_code == 200
    body = res.json()
    for key in ("min_volatility", "hrp"):
        assert body["strategies"][key]["available"] is True
        assert sum(body["strategies"][key]["weights"].values()) == pytest.approx(100.0, abs=1e-9)


def test_optimize_down_market_marks_max_sharpe_unavailable(client):
    days = _trading_dates(date(2023, 1, 2), 100)
    px_a, px_b = 100.0, 100.0
    rows_a, rows_b = [], []
    for i, d in enumerate(days):
        px_a *= 0.997 if i % 2 == 0 else 0.999
        px_b *= 0.998 if i % 3 == 0 else 0.9995
        rows_a.append({"date": d, "nav": round(px_a, 4)})
        rows_b.append({"date": d, "nav": round(px_b, 4)})
    res = client.post("/api/optimize", json={"series": {"A": rows_a, "B": rows_b}, "rfAnnual": 0.065})
    assert res.status_code == 200
    body = res.json()
    assert body["strategies"]["max_sharpe"]["available"] is False
    assert "reason" in body["strategies"]["max_sharpe"]
    assert body["strategies"]["min_volatility"]["available"] is True
    assert body["strategies"]["hrp"]["available"] is True


@pytest.mark.parametrize(
    "payload",
    [
        {"series": {"A": [{"date": "2024-01-01", "nav": 10}]}},
        {
            "series": {
                f"F{i}": [{"date": "2024-01-01", "nav": 10}]
                for i in range(31)
            }
        },
        {
            "series": {
                "A": [{"date": d, "nav": 10.0} for d in _trading_dates(date(2024, 1, 1), 30)],
                "B": [{"date": d, "nav": 12.0} for d in _trading_dates(date(2024, 1, 1), 30)],
            }
        },
        {
            "series": {
                "A": [{"date": "2024-01-01", "nav": -5.0}],
                "B": [{"date": "2024-01-01", "nav": 10.0}],
            }
        },
        {
            "series": {
                "A": [{"date": "2024-01-01", "nav": True}],
                "B": [{"date": "2024-01-01", "nav": 10.0}],
            }
        },
        {
            "series": {
                "A": [{"date": d, "nav": 10.0} for d in _trading_dates(date(2024, 1, 1), 65)],
                "B": [{"date": d, "nav": 12.0} for d in _trading_dates(date(2024, 1, 1), 65)],
            },
            "bounds": {"minWeight": 0.6, "maxWeight": 0.8},
        },
    ],
)
def test_optimize_rejects_invalid_payloads(client, payload):
    res = client.post("/api/optimize", json=payload)
    assert res.status_code == 422


def test_optimize_is_stateless_on_sqlite(client, db):
    before = {
        tbl: db.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()[0]
        for tbl in ("holdings", "mixes", "fundamentals", "filing_status", "transactions", "snapshots")
    }
    res = client.post("/api/optimize", json={"series": _synth_series(80), "rfAnnual": 0.0})
    assert res.status_code == 200
    after = {
        tbl: db.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()[0]
        for tbl in ("holdings", "mixes", "fundamentals", "filing_status", "transactions", "snapshots")
    }
    assert after == before
