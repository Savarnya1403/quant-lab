"""jupyter-server-proxy entry point: registers the dashboard + API at /quant-lab/.

Declared in pyproject.toml under ``[project.entry-points.jupyter_serverproxy_servers]`` so
any JupyterLab in the same environment shows a "PRISMS Quant Lab" Launcher tile that opens
the dashboard in a main-area tab.
"""
from __future__ import annotations

import os
import sys

from .paths import DATA_DIR, QUANT_LAB_DIR


def setup_quantlab() -> dict:
    return {
        "command": [sys.executable, "-m", "uvicorn", "backend.main:app",
                    "--app-dir", str(QUANT_LAB_DIR), "--host", "127.0.0.1", "--port", "{port}",
                    "--log-level", "warning"],
        "cwd": str(QUANT_LAB_DIR),
        "environment": {"QUANTLAB_HOME": str(QUANT_LAB_DIR),
                        "QUANTLAB_DATA_DIR": os.environ.get("QUANTLAB_DATA_DIR", str(DATA_DIR))},
        "timeout": 60,
        "absolute_url": False,
        "new_browser_tab": False,
        "launcher_entry": {
            "enabled": True,
            "title": "PRISMS Quant Lab",
            "icon_path": str(QUANT_LAB_DIR / "frontend" / "icon.svg"),
            "category": "Notebook",
        },
    }
