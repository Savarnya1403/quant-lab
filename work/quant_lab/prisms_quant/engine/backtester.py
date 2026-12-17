"""Vectorised backtester.

    equity_t = capital * prod(1 + r_portfolio)
    r_portfolio_t = sum_i w_{i,t-1} * r_{i,t}  -  cost_bps * turnover_t / 1e4

Weights are the strategy's positions lagged one bar (trade on the next bar, no
look-ahead), scaled by ``1 / n_assets`` so a fully-invested long book has gross 1.0.
"""
from __future__ import annotations

import time
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from . import metrics as M
from .base_strategy import BaseStrategy


@dataclass
class BacktestResult:
    parameters: dict
    equity: pd.Series
    returns: pd.Series
    weights: pd.DataFrame
    stats: dict
    runtime_s: float = 0.0
    trades: int = 0
    extras: dict = field(default_factory=dict)

    def __repr__(self) -> str:
        s = self.stats
        return (f"BacktestResult({self.parameters}, sharpe={s['sharpe']:.2f}, "
                f"drawdown={s['drawdown']:.1%}, car={s['car']:.1%}, final={s['final_equity']:,.0f})")

    def plot(self, **kw):
        import plotly.graph_objects as go
        fig = go.Figure(go.Scatter(x=self.equity.index, y=self.equity.values, mode="lines", name="Equity"))
        fig.update_layout(template="plotly_white", height=320, margin=dict(l=40, r=20, t=30, b=30),
                          title=f"Equity — {self.parameters}", **kw)
        return fig


class Backtester:
    def __init__(
        self,
        data: pd.DataFrame,
        initial_capital: float = 100_000,
        cost_bps: float = 5.0,
        start: str | None = "2020-01-01",
        end: str | None = None,
        max_gross: float = 1.0,
        oos_fraction: float = 0.3,
        benchmark: pd.Series | None = None,
    ):
        """``oos_fraction``: trailing share of the window held out as out-of-sample (0 disables).
        ``benchmark``: price or equity series; defaults to an equal-weight buy-and-hold of the universe."""
        self.prices = BaseStrategy.prices(data).dropna(how="all")
        self.tradable = self.prices.notna()  # can't hold a position on a missing / stale bar
        self.initial_capital = float(initial_capital)
        self.cost_bps = float(cost_bps)
        self.start = pd.Timestamp(start) if start else None
        self.end = pd.Timestamp(end) if end else None
        self.max_gross = max_gross
        self.asset_returns = self.prices.pct_change(fill_method=None).fillna(0.0)
        self.oos_fraction = float(oos_fraction)
        idx = self.asset_returns.loc[slice(self.start, self.end)].index
        self.window_index = idx
        self.oos_start = idx[int(len(idx) * (1 - self.oos_fraction))] if 0 < self.oos_fraction < 1 and len(idx) > 10 else None
        if benchmark is None:
            bench_r = self.asset_returns.loc[idx].where(self.tradable.loc[idx]).mean(axis=1).fillna(0.0)
            self.benchmark_name = "Equal-weight buy & hold"
        else:
            b = benchmark.reindex(self.prices.index).ffill()
            bench_r = b.pct_change(fill_method=None).fillna(0.0).loc[idx]
            self.benchmark_name = getattr(benchmark, "name", None) or "Benchmark"
        if len(bench_r):
            bench_r.iloc[0] = 0.0
        self.benchmark_returns = bench_r
        self.benchmark_equity = self.initial_capital * (1 + bench_r).cumprod()

    def check_lookahead(self, strategy: BaseStrategy, n_checks: int = 6, seed: int = 0) -> dict:
        """Truncation test for future-data leakage.

        A causal strategy's signal at date *t* must be identical whether it sees history up to
        *t* or the full sample. Recompute signals on prefixes ending at random dates and compare
        the last row. Catches ``shift(-k)``, centred windows, full-sample normalisation, etc.
        """
        full = strategy.generate_signals(self.prices)
        full = full if isinstance(full, pd.DataFrame) else pd.DataFrame({c: full for c in self.prices.columns})
        idx = self.window_index
        if len(idx) < 20:
            return {"ok": True, "checked": 0, "mismatches": []}
        rng = np.random.default_rng(seed)
        dates = sorted(rng.choice(idx[5:-5], size=min(n_checks, len(idx) - 10), replace=False))
        bad = []
        for d in dates:
            part = strategy.generate_signals(self.prices.loc[:d])
            part = part if isinstance(part, pd.DataFrame) else pd.DataFrame({c: part for c in self.prices.columns})
            a = full.loc[d].reindex(self.prices.columns).fillna(0).to_numpy(dtype=float)
            b = part.loc[d].reindex(self.prices.columns).fillna(0).to_numpy(dtype=float)
            if not np.allclose(a, b, atol=1e-9):
                bad.append(str(pd.Timestamp(d).date()))
        return {"ok": not bad, "checked": len(dates), "mismatches": bad}

    def run(self, strategy: BaseStrategy) -> BacktestResult:
        t0 = time.perf_counter()
        sig = strategy.generate_signals(self.prices)
        if isinstance(sig, pd.Series):
            sig = pd.DataFrame({c: sig for c in self.prices.columns})
        sig = sig.reindex(index=self.prices.index, columns=self.prices.columns).fillna(0.0).clip(-1, 1)
        sig = sig.where(self.tradable, 0.0)

        n = max(self.prices.shape[1], 1)
        weights = sig / n
        gross = weights.abs().sum(axis=1)
        scale = np.where(gross > self.max_gross, self.max_gross / gross.replace(0, np.nan), 1.0)
        weights = weights.mul(pd.Series(scale, index=weights.index).fillna(1.0), axis=0)
        held = weights.shift(1).fillna(0.0)  # trade at next bar

        window = slice(self.start, self.end)
        held = held.loc[window]
        rets = self.asset_returns.loc[window]
        turnover = held.diff().abs().sum(axis=1)
        if len(turnover):
            turnover.iloc[0] = held.iloc[0].abs().sum()  # initial entry
        gross_r = (held * rets).sum(axis=1)
        cost_r = turnover * self.cost_bps / 1e4
        port = gross_r - cost_r
        if len(port):
            port.iloc[0] = 0.0  # equity curve starts exactly at initial capital
        equity = self.initial_capital * (1 + port).cumprod()
        equity.name = "equity"
        trades = int((held.diff().abs() > 1e-9).sum().sum())
        stats = M.summary(equity, port, trades=trades)
        ppy = M.periods_per_year(port.index)
        lo, hi = M.sharpe_confidence_interval(port, periods=ppy)
        stats.update(
            sharpe_ci_low=lo, sharpe_ci_high=hi,
            psr=M.probabilistic_sharpe_ratio(port, 0.0, periods=ppy),
            turnover=float(turnover.mean() * ppy),
            breakeven_bps=M.breakeven_cost_bps(gross_r, turnover),
            cost_drag=float(cost_r.mean() * ppy),
            **M.beta_alpha(port, self.benchmark_returns, periods=ppy),
        )
        if self.oos_start is not None:
            is_r, oos_r = port.loc[: self.oos_start].iloc[:-1], port.loc[self.oos_start:]
            stats.update(is_sharpe=M.sharpe_ratio(is_r, periods=ppy), oos_sharpe=M.sharpe_ratio(oos_r, periods=ppy),
                         is_car=M.compounding_annual_return((1 + is_r).cumprod()),
                         oos_car=M.compounding_annual_return((1 + oos_r).cumprod()))
        stats = {k: (None if isinstance(v, float) and not np.isfinite(v) else v) for k, v in stats.items()}
        return BacktestResult(
            parameters=dict(strategy.parameters), equity=equity, returns=port, weights=held,
            stats=stats, runtime_s=time.perf_counter() - t0, trades=trades,
        )
