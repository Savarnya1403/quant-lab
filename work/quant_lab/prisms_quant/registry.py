"""Strategy registry: built-ins + user strategies in ``quant_lab/strategies/*.py``.

A user strategy file may define any number of ``BaseStrategy`` subclasses; each is registered
under ``user.<file>.<ClassName>`` (and the short key ``<file>`` if the file has exactly one).
User code runs in-process — this is a single-user research sandbox, same trust level as a notebook.
"""
from __future__ import annotations

import importlib.util
import inspect
import re
import sys
import textwrap
import traceback
from pathlib import Path

from .engine.base_strategy import STRATEGIES, BaseStrategy
from .paths import QUANT_LAB_DIR

USER_DIR = QUANT_LAB_DIR / "strategies"
_SAFE = re.compile(r"^[a-z][a-z0-9_]{1,40}$")

STRATEGY_TEMPLATE = '''"""My PRISMS strategy."""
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
'''


def _load_module(path: Path):
    name = f"prisms_user_{path.stem}"
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


def _classes(mod) -> list[type[BaseStrategy]]:
    return [c for _, c in inspect.getmembers(mod, inspect.isclass)
            if issubclass(c, BaseStrategy) and c is not BaseStrategy and c.__module__ == mod.__name__
            and not inspect.isabstract(c)]


def user_strategies() -> tuple[dict[str, type[BaseStrategy]], dict[str, str]]:
    USER_DIR.mkdir(parents=True, exist_ok=True)
    found, errors = {}, {}
    for p in sorted(USER_DIR.glob("*.py")):
        if p.name.startswith("_"):
            continue
        try:
            classes = _classes(_load_module(p))
        except Exception:  # noqa: BLE001
            errors[p.stem] = traceback.format_exc(limit=3)
            continue
        for c in classes:
            found[p.stem if len(classes) == 1 else f"{p.stem}.{c.__name__}"] = c
    return found, errors


def all_strategies() -> dict[str, type[BaseStrategy]]:
    user, _ = user_strategies()
    return {**STRATEGIES, **{f"user:{k}": v for k, v in user.items()}}


def get_strategy(key: str) -> type[BaseStrategy]:
    allk = all_strategies()
    if key not in allk:
        raise KeyError(f"Unknown strategy {key!r}. Available: {sorted(allk)}")
    return allk[key]


def param_space(cls: type[BaseStrategy]) -> dict[str, tuple]:
    if getattr(cls, "param_space", None):
        return dict(cls.param_space)
    out = {}
    for k, v in cls.default_parameters.items():
        if isinstance(v, bool) or not isinstance(v, (int, float)):
            continue
        out[k] = (v * 0.5, v * 1.5, v * 0.25) if v else (0, 1, 0.25)
        if len(out) == 2:
            break
    return out


def describe(key: str, cls: type[BaseStrategy]) -> dict:
    try:
        src = inspect.getsource(cls)
        path = inspect.getsourcefile(cls)
    except (OSError, TypeError):
        src, path = "", None
    if key.startswith("user:") and path:
        src = Path(path).read_text()
    return {
        "key": key,
        "name": getattr(cls, "name", cls.__name__),
        "class": cls.__name__,
        "builtin": not key.startswith("user:"),
        "doc": textwrap.dedent(cls.__doc__ or "").strip(),
        "parameters": {k: v for k, v in cls.default_parameters.items()},
        "param_space": {k: list(v) for k, v in param_space(cls).items()},
        "source": src,
        "file": path,
    }


def list_strategies() -> dict:
    user, errors = user_strategies()
    items = [describe(k, v) for k, v in STRATEGIES.items()]
    items += [describe(f"user:{k}", v) for k, v in user.items()]
    return {"strategies": items, "errors": errors}


def compile_source(code: str) -> list[type[BaseStrategy]]:
    """Exec user code in a throwaway module and return the strategy classes it defines."""
    import types
    mod = types.ModuleType("prisms_user_scratch")
    exec(compile(code, "<strategy>", "exec"), mod.__dict__)  # noqa: S102 — sandbox, user-owned code
    classes = [c for c in mod.__dict__.values() if inspect.isclass(c) and issubclass(c, BaseStrategy)
               and c is not BaseStrategy and c.__module__ == "prisms_user_scratch" and not inspect.isabstract(c)]
    if not classes:
        raise ValueError("No BaseStrategy subclass found — define `class MyStrategy(BaseStrategy): ...`")
    return classes


def save_source(file_stem: str, code: str) -> Path:
    if not _SAFE.match(file_stem):
        raise ValueError("File name must be lowercase letters, digits or _ (2-41 chars), starting with a letter")
    compile_source(code)  # validate first
    USER_DIR.mkdir(parents=True, exist_ok=True)
    p = USER_DIR / f"{file_stem}.py"
    p.write_text(code)
    return p
