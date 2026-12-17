"""Additional built-in strategies. Each declares ``param_space`` (min, max, step) so the
optimizer / dashboard know a sensible default grid for its first two parameters."""
from __future__ import annotations

import numpy as np
import pandas as pd

from .base_strategy import BARS_PER_MONTH, BaseStrategy


class MACrossoverStrategy(BaseStrategy):
    """Classic trend: long when the fast moving average is above the slow one."""
    name = "MA Crossover"
    default_parameters = {"fast": 30, "slow": 160}
    param_space = {"fast": (10, 50, 10), "slow": (100, 250, 30)}

    @property
    def warmup_bars(self) -> int:
        return int(self.slow)

    def generate_signals(self, data):
        px = self.prices(data)
        fast = px.rolling(int(self.fast), min_periods=int(self.fast)).mean()
        slow = px.rolling(int(self.slow), min_periods=int(self.slow)).mean()
        return (fast > slow).astype(float).where(slow.notna(), 0.0)


class CrossSectionalMomentum(BaseStrategy):
    """Rank the universe on trailing ``months`` return (skipping the last month) and hold the
    ``top_n`` winners equally weighted. Rebalanced on the first bar of each month."""
    name = "Cross-Sectional Momentum"
    default_parameters = {"months": 12, "top_n": 3}
    param_space = {"months": (3, 18, 3), "top_n": (1, 5, 1)}

    def generate_signals(self, data):
        px = self.prices(data)
        lb, skip = int(self.months * BARS_PER_MONTH), BARS_PER_MONTH
        mom = px.shift(skip) / px.shift(lb) - 1
        rank = mom.rank(axis=1, ascending=False)
        n = max(int(self.top_n), 1)
        w = (rank <= n).astype(float) * (px.shape[1] / n)  # backtester divides by n_assets
        per = px.index.to_series().dt.to_period("M")
        month_start = per.ne(per.shift(1)).to_numpy()  # first bar of each month (causal)
        w = w.where(np.broadcast_to(month_start[:, None], w.shape)).ffill().fillna(0.0)
        return w.where(mom.notna().any(axis=1), 0.0, axis=0).clip(upper=px.shape[1] / n)


class VolTargetTrend(BaseStrategy):
    """Time-series trend sized to a volatility target: exposure = target_vol / realised vol."""
    name = "Vol-Targeted Trend"
    default_parameters = {"months": 9, "target_vol": 0.12}
    param_space = {"months": (3, 18, 3), "target_vol": (0.06, 0.18, 0.03)}

    def generate_signals(self, data):
        px = self.prices(data)
        lb = int(self.months * BARS_PER_MONTH)
        trend = np.sign(px / px.shift(lb) - 1).clip(lower=0)
        rv = px.pct_change(fill_method=None).rolling(42, min_periods=42).std() * np.sqrt(252)
        size = (float(self.target_vol) / rv).clip(upper=1.0)
        return (trend * size).fillna(0.0)
