"""PRISMS connector — PostgreSQL/TimescaleDB (SQLAlchemy) or the PRISMS REST API.

Configuration (environment variables):

    PRISMS_DB_URL         postgresql+psycopg2://user:pass@host:5432/prisms   (takes priority)
    PRISMS_OHLCV_TABLE    table/hypertable name               (default: ohlcv)
    PRISMS_API_URL        https://prisms.internal/api          (used if no DB URL)
    PRISMS_API_KEY        bearer token for the API

With neither configured the client runs in **mock mode** and serves the synthetic
universe from :func:`prisms_quant.data.loader.generate_mock_ohlcv`, so every notebook
and the dashboard work out of the box.

Expected DB schema (column names are configurable via ``columns=``)::

    ts timestamptz, symbol text, open float, high float, low float, close float, volume float

Expected API contract::

    GET {PRISMS_API_URL}/symbols                         -> ["AAA", "BBB", ...] or [{"symbol": ...}]
    GET {PRISMS_API_URL}/ohlcv?symbols=A,B&start=&end=&freq=1d -> [{timestamp, symbol, open, ...}, ...]
"""
from __future__ import annotations

import os
import re
from typing import Sequence

import pandas as pd

from .loader import MOCK_SYMBOLS, generate_mock_ohlcv, normalize_ohlcv

_IDENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_\.]*$")


class PRISMSClient:
    def __init__(
        self,
        db_url: str | None = None,
        api_url: str | None = None,
        api_key: str | None = None,
        table: str | None = None,
        columns: dict | None = None,
        timeout: float = 30.0,
    ):
        self.db_url = db_url or os.environ.get("PRISMS_DB_URL") or None
        self.api_url = (api_url or os.environ.get("PRISMS_API_URL") or "").rstrip("/") or None
        self.api_key = api_key or os.environ.get("PRISMS_API_KEY") or None
        self.table = table or os.environ.get("PRISMS_OHLCV_TABLE", "ohlcv")
        self.columns = {"timestamp": "ts", "symbol": "symbol", "open": "open", "high": "high",
                        "low": "low", "close": "close", "volume": "volume", **(columns or {})}
        self.timeout = timeout
        self._engine = None
        for name in [self.table, *self.columns.values()]:
            if not _IDENT.match(name):
                raise ValueError(f"Unsafe SQL identifier: {name!r}")

    # ------------------------------------------------------------------ meta
    @property
    def mode(self) -> str:
        if self.db_url:
            return "database"
        if self.api_url:
            return "api"
        return "mock"

    def __repr__(self) -> str:
        return f"PRISMSClient(mode={self.mode!r}, table={self.table!r})"

    @property
    def engine(self):
        if self._engine is None:
            from sqlalchemy import create_engine
            self._engine = create_engine(self.db_url, pool_pre_ping=True)
        return self._engine

    def _headers(self) -> dict:
        return {"Authorization": f"Bearer {self.api_key}"} if self.api_key else {}

    # ------------------------------------------------------------------ API
    def ping(self) -> dict:
        try:
            if self.mode == "database":
                from sqlalchemy import text
                with self.engine.connect() as c:
                    c.execute(text("SELECT 1"))
            elif self.mode == "api":
                import requests
                requests.get(f"{self.api_url}/symbols", headers=self._headers(), timeout=self.timeout).raise_for_status()
            return {"ok": True, "mode": self.mode}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "mode": self.mode, "error": str(exc)}

    def list_symbols(self) -> list[str]:
        if self.mode == "database":
            from sqlalchemy import text
            col = self.columns["symbol"]
            with self.engine.connect() as c:
                rows = c.execute(text(f"SELECT DISTINCT {col} FROM {self.table} ORDER BY 1")).fetchall()
            return [r[0] for r in rows]
        if self.mode == "api":
            import requests
            r = requests.get(f"{self.api_url}/symbols", headers=self._headers(), timeout=self.timeout)
            r.raise_for_status()
            data = r.json()
            data = data.get("symbols", data) if isinstance(data, dict) else data
            return [d["symbol"] if isinstance(d, dict) else str(d) for d in data]
        return list(MOCK_SYMBOLS)

    def list_tables(self) -> list[str]:
        if self.mode != "database":
            return [self.table] if self.mode == "api" else ["mock.ohlcv"]
        from sqlalchemy import inspect
        insp = inspect(self.engine)
        return [f"{s}.{t}" for s in insp.get_schema_names() if s not in ("information_schema", "pg_catalog")
                for t in insp.get_table_names(schema=s)]

    def fetch_ohlcv(
        self,
        symbols: Sequence[str] | None,
        start: str = "2017-01-01",
        end: str = "2024-12-31",
        freq: str = "1d",
    ) -> pd.DataFrame:
        """Return canonical long OHLCV for ``symbols`` between ``start`` and ``end``.

        ``freq`` is passed to the API as-is; for the DB path, bars finer than the stored
        resolution are not synthesised — coarser freqs (``1w``, ``1M``…) are resampled.
        """
        symbols = list(symbols) if symbols else None
        if self.mode == "database":
            df = self._fetch_db(symbols, start, end)
        elif self.mode == "api":
            df = self._fetch_api(symbols, start, end, freq)
        else:
            df = generate_mock_ohlcv(symbols, start=start, end=end)
        df = normalize_ohlcv(df)
        return self._resample(df, freq) if self.mode == "database" else df

    # ------------------------------------------------------------------ internals
    def _fetch_db(self, symbols, start, end) -> pd.DataFrame:
        from sqlalchemy import bindparam, text
        c = self.columns
        select = ", ".join(f"{c[k]} AS {k}" for k in ("timestamp", "symbol", "open", "high", "low", "close", "volume"))
        sql = f"SELECT {select} FROM {self.table} WHERE {c['timestamp']} >= :start AND {c['timestamp']} <= :end"
        params = {"start": pd.Timestamp(start).to_pydatetime(), "end": pd.Timestamp(end).to_pydatetime()}
        stmt = text(sql + (f" AND {c['symbol']} IN :symbols" if symbols else "") + f" ORDER BY {c['timestamp']}")
        if symbols:
            stmt = stmt.bindparams(bindparam("symbols", expanding=True))
            params["symbols"] = symbols
        with self.engine.connect() as conn:
            return pd.read_sql(stmt, conn, params=params)

    def _fetch_api(self, symbols, start, end, freq) -> pd.DataFrame:
        import requests
        params = {"start": str(start), "end": str(end), "freq": freq}
        if symbols:
            params["symbols"] = ",".join(symbols)
        r = requests.get(f"{self.api_url}/ohlcv", params=params, headers=self._headers(), timeout=self.timeout)
        r.raise_for_status()
        data = r.json()
        return pd.DataFrame(data.get("data", data) if isinstance(data, dict) else data)

    @staticmethod
    def _resample(df: pd.DataFrame, freq: str) -> pd.DataFrame:
        rule = {"1w": "W-FRI", "1M": "ME", "1mo": "ME"}.get(freq)
        if not rule:
            return df
        out = (df.set_index("timestamp").groupby("symbol")
               .resample(rule).agg({"open": "first", "high": "max", "low": "min", "close": "last", "volume": "sum"})
               .dropna(subset=["close"]).reset_index())
        return out[["timestamp", "symbol", "open", "high", "low", "close", "volume"]]
