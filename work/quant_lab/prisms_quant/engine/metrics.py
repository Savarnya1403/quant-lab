"""Performance metrics. All functions accept an equity curve or return series (pd.Series)."""
from __future__ import annotations

import numpy as np
import pandas as pd

TRADING_DAYS = 252


def periods_per_year(index: pd.Index) -> float:
    if isinstance(index, pd.DatetimeIndex) and len(index) > 2:
        span_days = (index[-1] - index[0]).days or 1
        return (len(index) - 1) / (span_days / 365.25)
    return TRADING_DAYS


def sharpe_ratio(returns: pd.Series, risk_free: float = 0.0, periods: float | None = None) -> float:
    """Annualised Sharpe ratio of periodic returns (risk_free is annual)."""
    r = returns.dropna()
    if len(r) < 2:
        return float("nan")
    periods = periods or periods_per_year(r.index)
    excess = r - risk_free / periods
    sd = excess.std(ddof=1)
    return float(excess.mean() / sd * np.sqrt(periods)) if sd > 0 else 0.0


def sortino_ratio(returns: pd.Series, risk_free: float = 0.0, periods: float | None = None) -> float:
    r = returns.dropna()
    periods = periods or periods_per_year(r.index)
    excess = r - risk_free / periods
    downside = np.sqrt((np.minimum(excess, 0) ** 2).mean())
    return float(excess.mean() / downside * np.sqrt(periods)) if downside > 0 else 0.0


def drawdown_series(equity: pd.Series) -> pd.Series:
    return equity / equity.cummax() - 1.0


def max_drawdown(equity: pd.Series) -> float:
    """Maximum peak-to-trough decline as a negative fraction (e.g. -0.234)."""
    return float(drawdown_series(equity).min()) if len(equity) else float("nan")


def compounding_annual_return(equity: pd.Series) -> float:
    """CAGR between the first and last point of the equity curve."""
    if len(equity) < 2 or equity.iloc[0] <= 0:
        return float("nan")
    if isinstance(equity.index, pd.DatetimeIndex):
        years = (equity.index[-1] - equity.index[0]).days / 365.25
    else:
        years = (len(equity) - 1) / TRADING_DAYS
    if years <= 0:
        return float("nan")
    return float((equity.iloc[-1] / equity.iloc[0]) ** (1 / years) - 1)


def annual_volatility(returns: pd.Series, periods: float | None = None) -> float:
    r = returns.dropna()
    periods = periods or periods_per_year(r.index)
    return float(r.std(ddof=1) * np.sqrt(periods))


def calmar_ratio(equity: pd.Series) -> float:
    mdd = max_drawdown(equity)
    return float(compounding_annual_return(equity) / abs(mdd)) if mdd < 0 else float("nan")


def summary(equity: pd.Series, returns: pd.Series | None = None, trades: int | None = None) -> dict:
    returns = equity.pct_change().dropna() if returns is None else returns
    out = {
        "sharpe": sharpe_ratio(returns),
        "sortino": sortino_ratio(returns),
        "drawdown": max_drawdown(equity),
        "car": compounding_annual_return(equity),
        "volatility": annual_volatility(returns),
        "calmar": calmar_ratio(equity),
        "total_return": float(equity.iloc[-1] / equity.iloc[0] - 1),
        "final_equity": float(equity.iloc[-1]),
        "win_rate": float((returns > 0).sum() / max((returns != 0).sum(), 1)),
    }
    if trades is not None:
        out["trades"] = int(trades)
    return {k: (None if isinstance(v, float) and not np.isfinite(v) else v) for k, v in out.items()}


METRIC_LABELS = {
    "sharpe": "Sharpe Ratio",
    "drawdown": "Drawdown",
    "car": "Compounding Annual Return",
    "sortino": "Sortino Ratio",
    "volatility": "Annual Volatility",
    "calmar": "Calmar Ratio",
    "total_return": "Total Return",
}


# =========================================================================== robustness / inference
# References: Lo (2002) "The Statistics of Sharpe Ratios"; Mertens (2002); Bailey & López de Prado
# (2012) "The Sharpe Ratio Efficient Frontier" (PSR) and (2014) "The Deflated Sharpe Ratio";
# Bailey, Borwein, López de Prado & Zhu (2016) "The Probability of Backtest Overfitting" (CSCV).
from math import comb as _comb  # noqa: E402
from itertools import combinations as _combinations  # noqa: E402

from scipy import stats as _st  # noqa: E402

EULER_GAMMA = 0.5772156649015329


def _moments(r: pd.Series) -> tuple[float, float, float, int]:
    r = r.dropna()
    sd = r.std(ddof=1)
    sr = r.mean() / sd if sd > 0 else 0.0
    return float(sr), float(_st.skew(r)), float(_st.kurtosis(r, fisher=False)), len(r)


def sharpe_std_error(returns: pd.Series) -> float:
    """Per-period Sharpe standard error under non-normal returns (Mertens 2002)."""
    sr, g3, g4, n = _moments(returns)
    return float(np.sqrt(max(1 - g3 * sr + (g4 - 1) / 4 * sr**2, 1e-12) / max(n - 1, 1)))


def sharpe_confidence_interval(returns: pd.Series, level: float = 0.95, periods: float | None = None) -> tuple[float, float]:
    """Annualised Sharpe CI using the Mertens standard error."""
    r = returns.dropna()
    periods = periods or periods_per_year(r.index)
    sr, *_ = _moments(r)
    z = _st.norm.ppf(0.5 + level / 2)
    se = sharpe_std_error(r)
    return float((sr - z * se) * np.sqrt(periods)), float((sr + z * se) * np.sqrt(periods))


def probabilistic_sharpe_ratio(returns: pd.Series, benchmark_sr_annual: float = 0.0, periods: float | None = None) -> float:
    """P(true Sharpe > benchmark) given sample length, skew and kurtosis (Bailey & López de Prado)."""
    r = returns.dropna()
    periods = periods or periods_per_year(r.index)
    sr, g3, g4, n = _moments(r)
    sr_star = benchmark_sr_annual / np.sqrt(periods)
    denom = np.sqrt(max(1 - g3 * sr + (g4 - 1) / 4 * sr**2, 1e-12))
    return float(_st.norm.cdf((sr - sr_star) * np.sqrt(n - 1) / denom))


def expected_max_sharpe(trial_srs: np.ndarray) -> float:
    """Expected maximum per-period Sharpe of N unskilled trials with the observed SR variance."""
    trial_srs = np.asarray([s for s in trial_srs if np.isfinite(s)])
    n = len(trial_srs)
    if n < 2:
        return 0.0
    v = trial_srs.var(ddof=1)
    return float(np.sqrt(v) * ((1 - EULER_GAMMA) * _st.norm.ppf(1 - 1 / n) + EULER_GAMMA * _st.norm.ppf(1 - 1 / (n * np.e))))


def deflated_sharpe_ratio(best_returns: pd.Series, trial_returns: pd.DataFrame) -> float:
    """PSR of the selected strategy against the Sharpe you'd expect from the best of N lucky trials."""
    per_period = trial_returns.apply(lambda c: _moments(c)[0])
    sr0 = expected_max_sharpe(per_period.to_numpy())
    r = best_returns.dropna()
    sr, g3, g4, n = _moments(r)
    denom = np.sqrt(max(1 - g3 * sr + (g4 - 1) / 4 * sr**2, 1e-12))
    return float(_st.norm.cdf((sr - sr0) * np.sqrt(n - 1) / denom))


def probability_of_backtest_overfitting(trial_returns: pd.DataFrame, n_splits: int = 10) -> dict:
    """Combinatorially-symmetric cross-validation (CSCV).

    Split time into ``n_splits`` blocks; for every half/half combination pick the in-sample
    best trial and record where it ranks out-of-sample. PBO = P(IS-best is below OOS median).
    """
    m = trial_returns.dropna(how="all").fillna(0.0).to_numpy()
    t, n = m.shape
    if n < 2 or t < n_splits * 5:
        return {"pbo": None, "n_combinations": 0, "logits": []}
    n_splits -= n_splits % 2
    blocks = np.array_split(np.arange(t), n_splits)
    logits = []
    for is_idx in _combinations(range(n_splits), n_splits // 2):
        is_rows = np.concatenate([blocks[i] for i in is_idx])
        oos_rows = np.concatenate([blocks[i] for i in range(n_splits) if i not in is_idx])

        def _sr(rows):
            x = m[rows]
            sd = x.std(axis=0, ddof=1)
            return np.divide(x.mean(axis=0), sd, out=np.zeros(n), where=sd > 0)

        best = int(np.argmax(_sr(is_rows)))
        oos = _sr(oos_rows)
        w = (_st.rankdata(oos)[best]) / (n + 1)
        logits.append(float(np.log(w / (1 - w))))
    logits_a = np.array(logits)
    return {"pbo": float((logits_a <= 0).mean()), "n_combinations": len(logits), "logits": logits}


def beta_alpha(returns: pd.Series, benchmark: pd.Series, periods: float | None = None) -> dict:
    df = pd.concat([returns, benchmark], axis=1, join="inner").dropna()
    if len(df) < 3:
        return {"beta": None, "alpha": None, "information_ratio": None, "tracking_error": None}
    periods = periods or periods_per_year(df.index)
    y, x = df.iloc[:, 0], df.iloc[:, 1]
    var = x.var(ddof=1)
    beta = float(y.cov(x) / var) if var > 0 else 0.0
    alpha = float((y.mean() - beta * x.mean()) * periods)
    active = y - x
    te = float(active.std(ddof=1) * np.sqrt(periods))
    ir = float(active.mean() * periods / te) if te > 0 else 0.0
    return {"beta": beta, "alpha": alpha, "information_ratio": ir, "tracking_error": te}


def breakeven_cost_bps(gross_returns: pd.Series, turnover: pd.Series) -> float:
    """Round-trip cost (bps per unit turnover) at which the strategy's mean return hits zero."""
    to = turnover.mean()
    return float(gross_returns.mean() / to * 1e4) if to > 0 else float("inf")


METRIC_LABELS.update({
    "psr": "Probabilistic Sharpe",
    "oos_sharpe": "Out-of-Sample Sharpe",
    "is_sharpe": "In-Sample Sharpe",
    "turnover": "Annual Turnover",
    "breakeven_bps": "Breakeven Cost (bps)",
    "information_ratio": "Information Ratio",
    "beta": "Beta",
    "alpha": "Alpha",
})
