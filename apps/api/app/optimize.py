"""Stateless portfolio weight optimization via PyPortfolioOpt."""

from __future__ import annotations

import math
from datetime import date
from typing import Any

import numpy as np
import pandas as pd
from pypfopt import EfficientFrontier, HRPOpt, expected_returns, risk_models

MIN_ALIGNED_DAYS = 60
MAX_FUNDS = 30


def _finite_float(name: str, value: object) -> float:
    if isinstance(value, bool):
        raise ValueError(f"{name} must be a number.")
    try:
        num = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        raise ValueError(f"{name} must be a number.") from None
    if not math.isfinite(num):
        raise ValueError(f"{name} must be finite.")
    return num


def _iso_date(value: object) -> str:
    if not isinstance(value, str) or len(value) != 10 or value[4] != "-" or value[7] != "-":
        raise ValueError("NAV date must be YYYY-MM-DD.")
    try:
        return date.fromisoformat(value).isoformat()
    except ValueError:
        raise ValueError("NAV date must be YYYY-MM-DD.") from None


def _parse_series(raw_series: object) -> dict[str, dict[str, float]]:
    if not isinstance(raw_series, dict):
        raise ValueError("series must be an object mapping schemeCode to NAV points.")
    if len(raw_series) < 2:
        raise ValueError("At least 2 funds are required to optimize.")
    if len(raw_series) > MAX_FUNDS:
        raise ValueError(f"At most {MAX_FUNDS} funds can be optimized at once.")

    parsed: dict[str, dict[str, float]] = {}
    for raw_code, points in raw_series.items():
        code = str(raw_code).strip()
        if not code:
            raise ValueError("Scheme code cannot be blank.")
        if code in parsed:
            raise ValueError(f"Duplicate scheme code: {code}.")
        if not isinstance(points, list) or not points:
            raise ValueError(f"NAV history for {code} must be a non-empty list.")
        by_date: dict[str, float] = {}
        for point in points:
            if not isinstance(point, dict):
                raise ValueError(f"Invalid NAV row for {code}.")
            day = _iso_date(point.get("date"))
            nav = _finite_float(f"nav[{code}]", point.get("nav"))
            if nav <= 0:
                raise ValueError(f"NAV values for {code} must be greater than zero.")
            by_date[day] = nav
        parsed[code] = dict(sorted(by_date.items()))
    return parsed


def _parse_bounds(raw: object, n_funds: int) -> tuple[float, float]:
    if raw is None:
        return 0.0, 1.0
    if not isinstance(raw, dict):
        raise ValueError("bounds must be an object.")
    min_w = _finite_float("minWeight", raw.get("minWeight", 0.0))
    max_w = _finite_float("maxWeight", raw.get("maxWeight", 1.0))
    if min_w < 0.0 or max_w > 1.0 or min_w >= max_w:
        raise ValueError("bounds must satisfy 0 <= minWeight < maxWeight <= 1.")
    if min_w * n_funds > 1.0 + 1e-9 or max_w * n_funds < 1.0 - 1e-9:
        raise ValueError("Weight bounds cannot sum to 100%.")
    return min_w, max_w


def _parse_current_weights(raw: object, codes: list[str]) -> dict[str, float] | None:
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise ValueError("currentWeights must be an object.")
    collected: dict[str, float] = {}
    total = 0.0
    for code in codes:
        val = raw.get(code)
        if val is None:
            collected[code] = 0.0
            continue
        w = _finite_float(f"currentWeights[{code}]", val)
        if w < 0.0:
            raise ValueError("currentWeights cannot be negative.")
        collected[code] = w
        total += w
    if total <= 0.0:
        return None
    return _round_weights_pct(collected, codes)


def _round_weights_pct(raw: dict[str, float], codes: list[str]) -> dict[str, float]:
    vals = []
    for code in codes:
        v = raw.get(code, 0.0)
        vals.append(float(v) if isinstance(v, (int, float)) and math.isfinite(v) and v > 0 else 0.0)
    total = sum(vals)
    if total <= 0.0:
        vals = [1.0] * len(codes)
        total = float(len(codes))
    exact_cents = [v / total * 10000.0 for v in vals]
    cents = [int(math.floor(x)) for x in exact_cents]
    remainder = 10000 - sum(cents)
    order = sorted(
        range(len(codes)),
        key=lambda i: (-(exact_cents[i] - cents[i]), i),
    )
    for idx in order[: max(0, remainder)]:
        cents[idx] += 1
    return {codes[i]: round(cents[i] / 100.0, 2) for i in range(len(codes))}


def _portfolio_stats(
    weights_pct: dict[str, float],
    codes: list[str],
    mu: pd.Series,
    cov: pd.DataFrame,
    rf_annual: float,
) -> dict[str, Any]:
    w = np.array([weights_pct[c] / 100.0 for c in codes], dtype=float)
    mu_vec = np.array([float(mu[c]) for c in codes], dtype=float)
    cov_mat = cov.loc[codes, codes].to_numpy(dtype=float)

    exp_ret = float(w @ mu_vec)
    var = max(0.0, float(w @ cov_mat @ w))
    vol = math.sqrt(var)
    sharpe = round((exp_ret - rf_annual) / vol, 2) if vol > 1e-12 else None

    risk_contrib: dict[str, float] | None = None
    if var > 1e-12:
        marginal = cov_mat @ w
        raw_rc = {codes[i]: max(0.0, float(w[i] * marginal[i] / var * 100.0)) for i in range(len(codes))}
        risk_contrib = _round_weights_pct(raw_rc, codes)

    return {
        "weights": weights_pct,
        "expectedReturnPct": round(exp_ret * 100.0, 2),
        "volatilityPct": round(vol * 100.0, 2),
        "sharpe": sharpe,
        "riskContributions": risk_contrib,
    }


def _solve_strategy(
    label: str,
    solver,
    codes: list[str],
    mu: pd.Series,
    cov: pd.DataFrame,
    rf_annual: float,
    unavailable_reason: str,
) -> dict[str, Any]:
    try:
        raw = solver()
        weights_pct = _round_weights_pct({str(k): float(v) for k, v in raw.items()}, codes)
        stats = _portfolio_stats(weights_pct, codes, mu, cov, rf_annual)
        return {"available": True, "label": label, **stats}
    except Exception:
        return {"available": False, "label": label, "reason": unavailable_reason}


def optimize_basket(body: object) -> dict[str, Any]:
    """Compute Min-Volatility, Max-Sharpe, and HRP weights from client NAV series."""
    if not isinstance(body, dict):
        raise ValueError("Request body must be a JSON object.")

    parsed_series = _parse_series(body.get("series"))
    codes = list(parsed_series.keys())

    raw_rf = body.get("rfAnnual")
    rf_annual = 0.0 if raw_rf is None else _finite_float("rfAnnual", raw_rf)
    if rf_annual < -0.1 or rf_annual > 0.25:
        raise ValueError("rfAnnual must be between -0.1 and 0.25.")

    min_w, max_w = _parse_bounds(body.get("bounds"), len(codes))
    current_weights = _parse_current_weights(body.get("currentWeights"), codes)

    df = pd.DataFrame({code: pd.Series(series) for code, series in parsed_series.items()})
    df = df.sort_index().ffill().dropna()
    if len(df) < MIN_ALIGNED_DAYS:
        raise ValueError(
            f"Need at least {MIN_ALIGNED_DAYS} overlapping NAV days to optimize."
        )

    mu = expected_returns.mean_historical_return(df, frequency=252)
    cov = risk_models.CovarianceShrinkage(df, frequency=252).ledoit_wolf()

    if not np.all(np.isfinite(mu.to_numpy(dtype=float))) or not np.all(
        np.isfinite(cov.to_numpy(dtype=float))
    ):
        raise ValueError("Could not estimate finite returns or covariance from NAV series.")

    current = (
        {
            "label": "Current",
            **_portfolio_stats(current_weights, codes, mu, cov, rf_annual),
        }
        if current_weights is not None
        else None
    )

    def solve_min_vol() -> dict[str, float]:
        ef = EfficientFrontier(mu, cov, weight_bounds=(min_w, max_w))
        ef.min_volatility()
        return ef.clean_weights(cutoff=1e-4)

    def solve_max_sharpe() -> dict[str, float]:
        ef = EfficientFrontier(mu, cov, weight_bounds=(min_w, max_w))
        ef.max_sharpe(risk_free_rate=rf_annual)
        return ef.clean_weights(cutoff=1e-4)

    def solve_hrp() -> dict[str, float]:
        hrp = HRPOpt(cov_matrix=cov)
        hrp.optimize()
        return hrp.clean_weights(cutoff=1e-4)

    strategies = {
        "min_volatility": _solve_strategy(
            "Min Volatility",
            solve_min_vol,
            codes,
            mu,
            cov,
            rf_annual,
            "Could not solve minimum-volatility portfolio.",
        ),
        "max_sharpe": _solve_strategy(
            "Max Sharpe",
            solve_max_sharpe,
            codes,
            mu,
            cov,
            rf_annual,
            "No fund outperformed the risk-free rate in this window.",
        ),
        "hrp": _solve_strategy(
            "Risk Parity (HRP)",
            solve_hrp,
            codes,
            mu,
            cov,
            rf_annual,
            "Could not solve hierarchical risk-parity portfolio.",
        ),
    }

    return {
        "alignedDays": int(len(df)),
        "startDate": str(df.index[0]),
        "endDate": str(df.index[-1]),
        "rfAnnual": rf_annual,
        "current": current,
        "strategies": strategies,
    }
