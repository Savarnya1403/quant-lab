"""Shared optimisation-state file (JSON) read by the dashboard and written by notebooks.

Writes are atomic (temp file + ``os.replace``) so the backend never reads a half-written
file, and every write bumps ``version`` so the frontend can cheaply detect changes.
"""
from __future__ import annotations

import json
import math
import os
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

from .paths import STATE_PATH

# QCC = "quant compute credits": billed per second of backtest wall-time.
# Calibrated so the reference run (258 s total) costs 6.23 QCC.
QCC_PER_SECOND = 6.23 / 258

_lock = threading.Lock()


def fmt_hms(seconds: float) -> str:
    s = int(round(max(seconds, 0)))
    return f"{s // 3600:02d}:{s % 3600 // 60:02d}:{s % 60:02d}"


def default_config() -> dict:
    return {
        "strategy": "Grid Search",
        "objective": "sharpe",
        "direction": "max",
        "strategy_name": "Momentum Bands",
        "strategy_key": "momentum",
        "data_source": "mock",
        "parameters": [
            {"name": "MONTHS", "key": "months", "min": 6, "max": 36, "step": 6},
            {"name": "STD_PERIOD", "key": "std_period", "min": 1, "max": 3, "step": 0.5},
        ],
        "constraints": [],
    }


def _clean(o: Any) -> Any:
    """Replace NaN/inf with None so the file is strict JSON."""
    if isinstance(o, float):
        return o if math.isfinite(o) else None
    if isinstance(o, dict):
        return {k: _clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_clean(v) for v in o]
    return o


def read_state(path: str | Path = STATE_PATH) -> dict | None:
    path = Path(path)
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return None


def write_state(state: dict, path: str | Path = STATE_PATH) -> dict:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with _lock:
        prev = read_state(path)
        prev_v = (prev or {}).get("version", 0)
        state["version"] = max(int(time.time() * 1000), prev_v + 1)
        state["updated_at"] = time.time()
        fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".state-", suffix=".json")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(_clean(state), f, separators=(",", ":"))
            os.replace(tmp, path)
        except BaseException:
            if os.path.exists(tmp):
                os.unlink(tmp)
            raise
    return state
