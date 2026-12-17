"""Multi-strategy portfolio construction and risk: weighting schemes, VaR/CVaR, stress tests."""
from __future__ import annotations

import numpy as np
import pandas as pd
from scipy import optimize, stats

from ..engine import metrics as M

STRESS_WINDOWS = {
    "COVID crash (Feb–Mar 2020)": ("2020-02-19", "2020-03-23"),
    "2022 bear market": ("2022-01-03", "2022-10-14"),
    "Q3 2023 pullback": ("2023-08-01", "2023-10-31"),
}


def _cov(r: pd.DataFrame) -> np.ndarray:
    try:
        from sklearn.covariance import LedoitWolf
        return LedoitWolf().fit(r.to_numpy()).covariance_
    except Exception:  # noqa: BLE001
        return r.cov().to_numpy()


def weights_for(r: pd.DataFrame, method: str) -> np.ndarray:
    n = r.shape[1]
    cov = _cov(r) * 252
    vol = np.sqrt(np.diag(cov))
    bounds = [(0, 1)] * n
    cons = [{"type": "eq", "fun": lambda w: w.sum() - 1}]
    w0 = np.full(n, 1 / n)
    if method == "equal":
        return w0
    if method == "inverse_vol":
        w = 1 / np.where(vol > 0, vol, np.inf)
        return w / w.sum()
    if method == "risk_parity":  # equal risk contribution
        def f(w):
            pv = w @ cov @ w
            rc = w * (cov @ w) / pv
            return ((rc - 1 / n) ** 2).sum()
        return optimize.minimize(f, w0, bounds=bounds, constraints=cons, method="SLSQP").x
    if method == "min_variance":
        return optimize.minimize(lambda w: w @ cov @ w, w0, bounds=bounds, constraints=cons, method="SLSQP").x
    if method == "max_sharpe":
        mu = r.mean().to_numpy() * 252
        # shrink means toward the grand mean — raw sample means are the noisiest input in finance
        mu = 0.5 * mu + 0.5 * mu.mean()
        return optimize.minimize(lambda w: -(w @ mu) / np.sqrt(w @ cov @ w + 1e-12), w0, bounds=bounds,
                                 constraints=cons, method="SLSQP").x
    raise ValueError(f"Unknown method {method!r}")


def var_cvar(r: pd.Series, level: float) -> dict:
    q = np.quantile(r, 1 - level)
    mu, sd = r.mean(), r.std(ddof=1)
    z = stats.norm.ppf(1 - level)
    cf_z = z  # Cornish-Fisher modified VaR
    s, k = stats.skew(r), stats.kurtosis(r)
    cf_z = z + (z**2 - 1) * s / 6 + (z**3 - 3 * z) * k / 24 - (2 * z**3 - 5 * z) * s**2 / 36
    return {"level": level, "historical_var": float(-q), "historical_cvar": float(-r[r <= q].mean()),
            "parametric_var": float(-(mu + z * sd)), "cornish_fisher_var": float(-(mu + cf_z * sd))}


def build_portfolio(returns: pd.DataFrame, method: str = "risk_parity", capital: float = 100_000,
                    benchmark: pd.Series | None = None) -> dict:
    r = returns.dropna(how="all").fillna(0.0)
    r = r.loc[r.index[1:]]  # first bar is the 0-return anchor
    w = np.clip(weights_for(r, method), 0, None)
    w = w / w.sum()
    port = r @ w
    eq = capital * (1 + port).cumprod()
    cov = _cov(r) * 252
    pvol = float(np.sqrt(w @ cov @ w))
    rc = w * (cov @ w) / (pvol**2) if pvol > 0 else w
    corr = r.corr().round(3)
    stress = []
    for name, (a, b) in STRESS_WINDOWS.items():
        seg = port.loc[a:b]
        if len(seg):
            row = {"scenario": name, "portfolio": float((1 + seg).prod() - 1)}
            if benchmark is not None:
                row["benchmark"] = float((1 + benchmark.loc[a:b]).prod() - 1)
            stress.append(row)
    monthly = (1 + port).resample("ME").prod() - 1
    stress.append({"scenario": f"Worst month ({monthly.idxmin():%b %Y})", "portfolio": float(monthly.min()),
                   **({"benchmark": float(((1 + benchmark).resample('ME').prod() - 1).get(monthly.idxmin(), np.nan))}
                      if benchmark is not None else {})})
    out = {
        "method": method,
        "labels": list(r.columns),
        "weights": w.round(4).tolist(),
        "risk_contribution": np.round(rc, 4).tolist(),
        "dates": [d.strftime("%Y-%m-%d") for d in eq.index],
        "equity": np.round(eq.to_numpy(), 2).tolist(),
        "stats": {**M.summary(eq, port), "volatility_ex_ante": pvol,
                  "diversification_ratio": float((w * np.sqrt(np.diag(cov))).sum() / pvol) if pvol > 0 else None},
        "correlation": corr.to_numpy().tolist(),
        "var": [var_cvar(port, 0.95), var_cvar(port, 0.99)],
        "stress": stress,
        "capital": capital,
    }
    if benchmark is not None:
        b = benchmark.reindex(eq.index).fillna(0)
        out["benchmark"] = np.round((capital * (1 + b).cumprod()).to_numpy(), 2).tolist()
        out["stats"].update(M.beta_alpha(port, b))
    return out
