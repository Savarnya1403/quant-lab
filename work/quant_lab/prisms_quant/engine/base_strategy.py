"""Strategy base class + two ready-to-optimise reference strategies.

A strategy receives *wide* close prices (timestamp x symbol) — or a long OHLCV frame,
which is pivoted for you — and returns target positions in [-1, 1]:

* ``pd.Series``    → one position series applied to every column (or to a single asset)
* ``pd.DataFrame`` → per-asset positions (same shape as the price matrix)

Positions are evaluated *at the close* and traded on the next bar by the backtester,
so a strategy can never peek at the return it is trading.

Write your own::

    class MyStrategy(BaseStrategy):
        name = "My idea"
        default_parameters = {"months": 12, "std_period": 2.0}

        def generate_signals(self, data):
            px = self.prices(data)
            ...
            return positions
"""
from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any

import numpy as np
import pandas as pd

BARS_PER_MONTH = 21


class BaseStrategy(ABC):
    name: str = "Base Strategy"
    default_parameters: dict[str, Any] = {}
    #: {param: (min, max, step)} — default optimisation grid (first two params → heatmap axes)
    param_space: dict[str, tuple] = {}

    def __init__(self, **parameters: Any):
        unknown = set(parameters) - set(self.default_parameters)
        if self.default_parameters and unknown:
            raise TypeError(f"{type(self).__name__} got unknown parameters {sorted(unknown)}; "
                            f"expected {sorted(self.default_parameters)}")
        self.parameters: dict[str, Any] = {**self.default_parameters, **parameters}

    def __getattr__(self, item: str):
        params = self.__dict__.get("parameters", {})
        if item in params:
            return params[item]
        raise AttributeError(item)

    def __repr__(self) -> str:
        args = ", ".join(f"{k}={v!r}" for k, v in self.parameters.items())
        return f"{type(self).__name__}({args})"

    # ---------------------------------------------------------------- helpers
    @staticmethod
    def prices(data: pd.DataFrame, field: str = "close") -> pd.DataFrame:
        if {"timestamp", "symbol"}.issubset(data.columns):
            from ..data.loader import to_wide
            return to_wide(data, field)
        return data

    @property
    def warmup_bars(self) -> int:
        """Bars of history the strategy needs before its first valid signal."""
        months = self.parameters.get("months")
        return int(months * BARS_PER_MONTH) if months else 0

    # ---------------------------------------------------------------- contract
    @abstractmethod
    def generate_signals(self, data: pd.DataFrame) -> pd.Series | pd.DataFrame:
        """Return target positions in [-1, 1] indexed by timestamp."""


class MomentumBandStrategy(BaseStrategy):
    """Time-series momentum with a volatility-band stop.

    * Long an asset while its ``months``-month return is positive.
    * Stand aside when price falls more than ``std_period`` rolling standard deviations
      below its ``months``-month mean (trend break / crash filter).
    * ``core`` is a permanent strategic allocation (0 = pure timing, 1 = buy & hold);
      the momentum overlay controls the remaining ``1 - core``.
    """
    name = "Momentum Bands"
    default_parameters = {"months": 12, "std_period": 2.0, "core": 0.4}
    param_space = {"months": (6, 36, 6), "std_period": (1, 3, 0.5)}

    def generate_signals(self, data: pd.DataFrame) -> pd.DataFrame:
        px = self.prices(data)
        lb = max(int(self.months * BARS_PER_MONTH), 2)
        mom = px / px.shift(lb) - 1
        # band uses a shorter window so the stop reacts within weeks, not years
        win = max(lb // 4, 20)
        mean = px.rolling(win, min_periods=win).mean()
        sd = px.rolling(win, min_periods=win).std()
        z = (px - mean) / sd
        long = (mom > 0) & (z > -float(self.std_period))
        # once stopped out, wait for price to reclaim the mean before re-entering
        stopped = z <= -float(self.std_period)
        reclaimed = z >= 0
        state = pd.DataFrame(np.nan, index=px.index, columns=px.columns)
        state[stopped] = 0.0
        state[reclaimed] = 1.0
        state = state.ffill().fillna(1.0)
        overlay = (long & (state > 0)).astype(float).where(mom.notna(), 0.0)
        core = float(self.core)
        return core + (1 - core) * overlay


class MeanReversionStrategy(BaseStrategy):
    """Bollinger-band mean reversion.

    Buy when price drops ``std_period`` standard deviations below its ``months``-month
    mean, exit when it reverts to the mean. Long-only by default (``allow_short=False``).
    """
    name = "Mean Reversion"
    default_parameters = {"months": 6, "std_period": 2.0, "allow_short": False}
    param_space = {"months": (6, 36, 6), "std_period": (1, 3, 0.5)}

    def generate_signals(self, data: pd.DataFrame) -> pd.DataFrame:
        px = self.prices(data)
        lb = max(int(self.months * BARS_PER_MONTH), 2)
        mean = px.rolling(lb, min_periods=lb).mean()
        sd = px.rolling(lb, min_periods=lb).std()
        z = (px - mean) / sd
        k = float(self.std_period)
        sig = pd.DataFrame(np.nan, index=px.index, columns=px.columns)
        sig[z < -k] = 1.0
        if self.allow_short:
            sig[z > k] = -1.0
        sig[(z.abs() < 0.1)] = 0.0  # exit at the mean
        return sig.ffill().fillna(0.0)


STRATEGIES: dict[str, type[BaseStrategy]] = {
    "momentum": MomentumBandStrategy,
    "mean_reversion": MeanReversionStrategy,
}


def _register_library() -> None:
    from .library import CrossSectionalMomentum, MACrossoverStrategy, VolTargetTrend
    STRATEGIES.update({"ma_crossover": MACrossoverStrategy, "xs_momentum": CrossSectionalMomentum,
                       "vol_target_trend": VolTargetTrend})


_register_library()
