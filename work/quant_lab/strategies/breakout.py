"""My PRISMS strategy."""
import numpy as np
import pandas as pd
from prisms_quant import BaseStrategy


class BreakoutStrategy(BaseStrategy):
    """Donchian breakout: long when price closes above its N-day high, flat below the N/2-day low."""
    name = "Donchian Breakout"
    default_parameters = {"lookback": 55, "exit_ratio": 0.5}
    param_space = {"lookback": (20, 120, 20), "exit_ratio": (0.25, 0.75, 0.125)}

    def generate_signals(self, data: pd.DataFrame) -> pd.DataFrame:
        px = self.prices(data)                       # wide close prices (date x symbol)
        n = int(self.lookback)
        hi = px.rolling(n).max().shift(1)            # shift(1): only use completed bars
        lo = px.rolling(max(int(n * self.exit_ratio), 2)).min().shift(1)
        sig = pd.DataFrame(np.nan, index=px.index, columns=px.columns)
        sig[px > hi] = 1.0
        sig[px < lo] = 0.0
        return sig.ffill().fillna(0.0)               # positions in [-1, 1]
