"""PRISMS Quant Lab — research toolkit for the PRISMS trading platform.

Typical notebook flow::

    from prisms_quant import load, MomentumBandStrategy, GridSearchOptimizer

    data = load("mock")                      # or load("prisms", symbols=[...]) / load("my_file.csv")
    opt = GridSearchOptimizer(MomentumBandStrategy, data)
    result = opt.run()                       # streams live progress to the dashboard
    result.best
"""
from .paths import QUANT_LAB_DIR, DATA_DIR, STATE_PATH
from .data.loader import load, normalize_ohlcv, to_wide, generate_mock_ohlcv, list_data_files
from .data.prisms_client import PRISMSClient
from .engine.base_strategy import BaseStrategy, MomentumBandStrategy, MeanReversionStrategy, STRATEGIES
from .engine.backtester import Backtester, BacktestResult
from .engine import metrics
from .engine.optimizer import GridSearchOptimizer, OptimizationResult, DEFAULT_GRID

__all__ = [
    "QUANT_LAB_DIR", "DATA_DIR", "STATE_PATH",
    "load", "normalize_ohlcv", "to_wide", "generate_mock_ohlcv", "list_data_files",
    "PRISMSClient",
    "BaseStrategy", "MomentumBandStrategy", "MeanReversionStrategy", "STRATEGIES",
    "Backtester", "BacktestResult", "metrics",
    "GridSearchOptimizer", "OptimizationResult", "DEFAULT_GRID",
]
__version__ = "1.0.0"
