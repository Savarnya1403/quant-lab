"""Shared filesystem locations used by notebooks *and* the dashboard backend.

The notebook kernel and the FastAPI backend never talk to each other directly:
both read/write the same JSON state file, so `optimizer.run()` in any kernel shows
up on the dashboard on its next poll.
"""
from __future__ import annotations

import os
from pathlib import Path

QUANT_LAB_DIR = Path(os.environ.get("QUANTLAB_HOME", Path(__file__).resolve().parent.parent))
DATA_DIR = Path(os.environ.get("QUANTLAB_DATA_DIR", QUANT_LAB_DIR.parent / "data"))
STATE_PATH = Path(os.environ.get("QUANTLAB_STATE_PATH", QUANT_LAB_DIR / ".state" / "optimization_state.json"))
