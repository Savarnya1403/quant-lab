"""Unified data loader: CSV / Parquet files, the PRISMS database, or synthetic mock data.

Every path returns the same *long* OHLCV frame::

    timestamp (datetime64) | symbol | open | high | low | close | volume

Use :func:`to_wide` to pivot into a (timestamp x symbol) matrix for strategies.
"""
from __future__ import annotations

from pathlib import Path
from typing import Iterable, Sequence

import numpy as np
import pandas as pd

from ..paths import DATA_DIR

OHLCV_COLUMNS = ["timestamp", "symbol", "open", "high", "low", "close", "volume"]

_ALIASES = {
    "timestamp": ["timestamp", "date", "datetime", "time", "ts", "trade_date", "dt", "bar_time"],
    "symbol": ["symbol", "ticker", "instrument", "asset", "code", "secid", "security"],
    "open": ["open", "o", "open_price"],
    "high": ["high", "h", "high_price"],
    "low": ["low", "l", "low_price"],
    "close": ["close", "c", "close_price", "last", "price", "adj_close", "adjclose", "adj close"],
    "volume": ["volume", "v", "vol", "qty", "quantity"],
}

MOCK_SYMBOLS = ["PRSM", "ALPH", "BETA", "GAMA", "DLTA", "EPSN", "ZETA", "THTA", "IOTA", "KAPA"]


# --------------------------------------------------------------------------- normalisation
def normalize_ohlcv(df: pd.DataFrame, default_symbol: str = "ASSET") -> pd.DataFrame:
    """Map arbitrary column names onto the canonical OHLCV schema.

    * Column names are matched case-insensitively against common aliases.
    * A *wide* frame (one date column + one numeric column per symbol) is melted into
      long format and treated as close prices.
    * Missing open/high/low fall back to close; missing volume becomes 0.
    """
    if df is None or df.empty:
        raise ValueError("Empty dataset")
    df = df.copy()
    if not isinstance(df.index, pd.RangeIndex):
        df = df.reset_index()
    lower = {str(c).strip().lower(): c for c in df.columns}

    rename = {}
    for canon, aliases in _ALIASES.items():
        for a in aliases:
            if a in lower and lower[a] not in rename:
                rename[lower[a]] = canon
                break
    df = df.rename(columns=rename)

    if "timestamp" not in df.columns:
        raise ValueError(f"Could not find a timestamp/date column in {list(lower)}")

    if "close" not in df.columns:
        # wide format: every other numeric column is a symbol's close
        value_cols = [c for c in df.columns if c != "timestamp" and pd.api.types.is_numeric_dtype(df[c])]
        if not value_cols:
            raise ValueError("No close/price column and no numeric columns to treat as prices")
        df = df.melt(id_vars="timestamp", value_vars=value_cols, var_name="symbol", value_name="close")

    if "symbol" not in df.columns:
        df["symbol"] = default_symbol
    for col in ("open", "high", "low"):
        if col not in df.columns:
            df[col] = df["close"]
    if "volume" not in df.columns:
        df["volume"] = 0.0

    df["timestamp"] = pd.to_datetime(df["timestamp"], utc=False, errors="coerce")
    if getattr(df["timestamp"].dt, "tz", None) is not None:
        df["timestamp"] = df["timestamp"].dt.tz_convert(None)
    df["symbol"] = df["symbol"].astype(str)
    for col in ("open", "high", "low", "close", "volume"):
        df[col] = pd.to_numeric(df[col], errors="coerce")
    df = df.dropna(subset=["timestamp", "close"])
    df = df[OHLCV_COLUMNS].sort_values(["symbol", "timestamp"]).drop_duplicates(["symbol", "timestamp"], keep="last")
    return df.reset_index(drop=True)


def to_wide(df: pd.DataFrame, field: str = "close", max_stale: int = 5) -> pd.DataFrame:
    """Pivot a long OHLCV frame into a (timestamp x symbol) matrix.

    Gaps are forward-filled for at most ``max_stale`` bars (holidays / missing prints). Longer
    gaps — delistings, suspensions — stay NaN so the backtester can't hold a position on a stale price.
    """
    if {"timestamp", "symbol", field}.issubset(df.columns):
        wide = df.pivot_table(index="timestamp", columns="symbol", values=field, aggfunc="last")
    else:  # already wide
        wide = df
    wide = wide.sort_index().ffill(limit=max_stale)
    wide.columns.name = None
    return wide


# --------------------------------------------------------------------------- mock data
# (start, end, annual drift, annual vol) — a stylised 2017–2024 market with the
# 2020 crash, the 2020–21 recovery, the 2022 bear and the 2023–24 rally.
_REGIMES = [
    ("2017-01-01", "2020-02-19", 0.10, 0.13),
    ("2020-02-20", "2020-03-23", -2.60, 0.50),
    ("2020-03-24", "2021-12-31", 0.30, 0.19),
    ("2022-01-01", "2022-10-14", -0.20, 0.25),
    ("2022-10-15", "2023-07-31", 0.12, 0.17),
    ("2023-08-01", "2023-10-31", -0.10, 0.15),
    ("2023-11-01", "2024-12-31", 0.22, 0.15),
]


def generate_mock_ohlcv(
    symbols: Sequence[str] | None = None,
    start: str = "2017-01-02",
    end: str = "2024-12-31",
    seed: int = 130,
) -> pd.DataFrame:
    """Realistic synthetic daily OHLCV for a multi-asset universe.

    A common market factor follows regime-dependent drift/volatility; each asset loads
    on it with its own beta and adds idiosyncratic noise. Deterministic for a seed.
    """
    symbols = list(symbols or MOCK_SYMBOLS)
    rng = np.random.default_rng(seed)
    dates = pd.bdate_range(start, end)
    n, k = len(dates), len(symbols)

    mu = np.zeros(n)
    sig = np.zeros(n)
    for s, e, m, v in _REGIMES:
        mask = (dates >= s) & (dates <= e)
        mu[mask], sig[mask] = m / 252, v / np.sqrt(252)
    mask = sig == 0
    mu[mask], sig[mask] = 0.08 / 252, 0.15 / np.sqrt(252)

    # market factor with mild fat tails
    mkt = mu + sig * rng.standard_t(df=5, size=n) * np.sqrt(3 / 5)

    beta = rng.uniform(0.75, 1.25, k)
    idio_vol = rng.uniform(0.12, 0.28, k) / np.sqrt(252)
    alpha = rng.normal(0.0, 0.04, k) / 252
    eps = rng.standard_normal((n, k)) * idio_vol
    rets = mkt[:, None] * beta + alpha + eps

    close = 100 * np.exp(np.cumsum(rets, axis=0)) * rng.uniform(0.4, 3.0, k)
    prev = np.vstack([close[0], close[:-1]])
    gap = rng.normal(0, 0.003, (n, k))
    open_ = prev * np.exp(gap)
    rng_hi = np.abs(rng.normal(0, 0.008, (n, k)))
    rng_lo = np.abs(rng.normal(0, 0.008, (n, k)))
    high = np.maximum(open_, close) * (1 + rng_hi)
    low = np.minimum(open_, close) * (1 - rng_lo)
    volume = rng.lognormal(13, 0.4, (n, k)) * (1 + 3 * np.abs(rets) / idio_vol.mean() / 10)

    frames = []
    for j, sym in enumerate(symbols):
        frames.append(pd.DataFrame({
            "timestamp": dates, "symbol": sym,
            "open": open_[:, j], "high": high[:, j], "low": low[:, j],
            "close": close[:, j], "volume": volume[:, j].round(),
        }))
    return pd.concat(frames, ignore_index=True)[OHLCV_COLUMNS]


# --------------------------------------------------------------------------- files
def read_file(path: str | Path) -> pd.DataFrame:
    path = Path(path)
    if not path.is_absolute() and not path.exists():
        path = DATA_DIR / path
    suffix = path.suffix.lower()
    if suffix in (".parquet", ".pq"):
        raw = pd.read_parquet(path)
    elif suffix in (".csv", ".txt"):
        raw = pd.read_csv(path)
    elif suffix in (".tsv",):
        raw = pd.read_csv(path, sep="\t")
    else:
        raise ValueError(f"Unsupported file type: {suffix} (use CSV or Parquet)")
    return normalize_ohlcv(raw, default_symbol=path.stem.upper())


def list_data_files() -> list[dict]:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    out = []
    for p in sorted(DATA_DIR.iterdir()):
        if p.suffix.lower() in (".csv", ".parquet", ".pq", ".tsv") and not p.name.startswith("."):
            out.append({"name": p.name, "bytes": p.stat().st_size, "modified": p.stat().st_mtime})
    return out


# --------------------------------------------------------------------------- unified entry
def load(
    source: str = "mock",
    symbols: Iterable[str] | None = None,
    start: str | None = None,
    end: str | None = None,
    freq: str = "1d",
    **kwargs,
) -> pd.DataFrame:
    """Load OHLCV from ``"mock"``, ``"prisms"`` or a CSV/Parquet path (absolute or in DATA_DIR).

    ``"upload:<file>"`` is accepted as an alias for a file in DATA_DIR (used by the dashboard).
    """
    symbols = list(symbols) if symbols else None
    if source == "mock":
        df = generate_mock_ohlcv(symbols, **({"start": start} if start else {}), **({"end": end} if end else {}),
                                 seed=kwargs.get("seed", 130))
    elif source == "prisms":
        from .prisms_client import PRISMSClient
        df = PRISMSClient().fetch_ohlcv(symbols, start or "2017-01-01", end or "2024-12-31", freq)
    else:
        if source.startswith("upload:"):
            source = source.split(":", 1)[1]
        df = read_file(source)
        if symbols:
            df = df[df["symbol"].isin(symbols)]
    if start:
        df = df[df["timestamp"] >= pd.Timestamp(start)]
    if end:
        df = df[df["timestamp"] <= pd.Timestamp(end)]
    return df.reset_index(drop=True)
