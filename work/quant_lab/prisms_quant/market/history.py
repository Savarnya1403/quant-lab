"""Synthetic ES history: regime-switching GARCH daily bars (+ NQ / SPY for stat-arb) and
intraday 1-minute RTH sessions with a U-shaped volume curve (for VWAP / profile work)."""
from __future__ import annotations

import numpy as np
import pandas as pd

TICK = 0.25
REGIMES = ["Calm bull", "Normal", "Stress"]
# daily drift, long-run annual vol
REGIME_PARAMS = {0: (0.16, 0.10), 1: (0.05, 0.17), 2: (-0.30, 0.34)}
TRANS = np.array([[0.985, 0.013, 0.002], [0.02, 0.965, 0.015], [0.01, 0.06, 0.93]])
G_ALPHA, G_BETA = 0.08, 0.89
RATE, DIV = 0.045, 0.013


def rtick(x):
    return np.round(np.asarray(x) / TICK) * TICK


def daily_history(n_days: int = 1000, end_price: float = 6050.0, seed: int = 7, end: pd.Timestamp | None = None) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    end = end or (pd.Timestamp.today().normalize() - pd.offsets.BDay(1))
    dates = pd.bdate_range(end=end, periods=n_days)
    state = np.zeros(n_days, int)
    s = 1
    for t in range(n_days):
        s = rng.choice(3, p=TRANS[s]) if t else 1
        state[t] = s
    r = np.zeros(n_days); s2 = np.zeros(n_days)
    # variance = regime level × GARCH(1,1) multiplier h_t (mean 1): the regime sets the vol level
    # immediately, the multiplier adds clustering within it.
    h, z_prev = 1.0, 0.0
    for t in range(n_days):
        mu_a, vol_a = REGIME_PARAMS[state[t]]
        vl = (vol_a / np.sqrt(252)) ** 2
        h = (1 - G_ALPHA - G_BETA) + G_ALPHA * z_prev**2 + G_BETA * h
        var = vl * h
        s2[t] = var
        z = rng.standard_t(6) * np.sqrt(4 / 6)
        z_prev = z * np.sqrt(h)
        r[t] = mu_a / 252 - 0.5 * var + np.sqrt(var) * z
    close = end_price * np.exp(np.cumsum(r) - np.sum(r))
    prev = np.concatenate([[close[0] / np.exp(r[0])], close[:-1]])
    sig = np.sqrt(s2)
    open_ = prev * np.exp(rng.normal(0, 0.25, n_days) * sig)
    hi = np.maximum(open_, close) * np.exp(np.abs(rng.normal(0, 0.55, n_days)) * sig)
    lo = np.minimum(open_, close) * np.exp(-np.abs(rng.normal(0, 0.55, n_days)) * sig)
    vol = (1.4e6 * (sig / sig.mean()) ** 0.8 * rng.lognormal(0, 0.15, n_days)).astype(int)

    # NQ: cointegrated with ES (β≈1.25 in logs) + OU residual (half-life ≈ 8d)
    kappa = np.log(2) / 8
    u = np.zeros(n_days)
    for t in range(1, n_days):
        u[t] = u[t - 1] * (1 - kappa) + rng.normal(0, 0.0045)
    nq = np.exp(np.log(21500) + 1.25 * (np.log(close) - np.log(close[-1])) + u - u[-1])
    # SPY: ES/10 carried back by (r−q) to the next quarterly roll + OU basis noise (cents)
    days_to_roll = 63 - (np.arange(n_days) % 63)
    carry = np.exp(-(RATE - DIV) * days_to_roll / 365)
    basis = np.zeros(n_days)
    for t in range(1, n_days):
        basis[t] = basis[t - 1] * 0.75 + rng.normal(0, 0.06)
    spy = close / 10 * carry * 0.9995 + basis
    return pd.DataFrame({"open": rtick(open_), "high": rtick(hi), "low": rtick(lo), "close": rtick(close), "volume": vol,
                         "regime": state, "true_sigma": sig, "ret": r, "nq": np.round(nq, 2), "spy": np.round(spy, 2),
                         "days_to_roll": days_to_roll}, index=dates)


def intraday_sessions(daily: pd.DataFrame, n_sessions: int = 60, seed: int = 11) -> list[dict]:
    """1-min RTH bars (390/session) for the last ``n_sessions`` days, consistent with daily closes."""
    rng = np.random.default_rng(seed)
    out = []
    t = np.arange(390)
    ushape = 1 + 2.6 * np.exp(-t / 25) + 1.6 * np.exp(-(389 - t) / 25)
    ushape /= ushape.sum()
    days = daily.iloc[-n_sessions:]
    prev_close = float(daily["close"].iloc[-n_sessions - 1])
    for date, row in days.iterrows():
        o, c = prev_close * np.exp(rng.normal(0, 0.002)), float(row["close"])
        day_sig = float(row["true_sigma"])
        kind = rng.choice(["trend", "range", "volatile"], p=[0.3, 0.5, 0.2])
        sig_min = day_sig / np.sqrt(390) * (1.5 if kind == "volatile" else 1.0)
        # Brownian bridge from open to close; range days get mean reversion toward the open
        w = np.cumsum(rng.standard_normal(390)) * sig_min
        bridge = w - t / 389 * w[-1]
        if kind == "range":
            bridge *= 0.6
        path = o * np.exp(np.log(c / o) * t / 389 + bridge)
        path = rtick(path)
        opens = rtick(np.concatenate([[o], path[:-1]]))
        noise = np.abs(rng.normal(0, 0.45, (2, 390))) * sig_min * path
        highs = rtick(np.maximum(opens, path) + noise[0])
        lows = rtick(np.minimum(opens, path) - noise[1])
        vols = np.maximum((row["volume"] * 0.85 * ushape * rng.lognormal(0, 0.35, 390)).astype(int), 50)
        times = pd.date_range(f"{date.date()} 09:30", periods=390, freq="1min")
        out.append({"date": str(date.date()), "kind": kind, "time": times, "open": opens, "high": highs, "low": lows,
                    "close": path, "volume": vols})
        prev_close = float(path[-1])
    return out


def session_profile(sessions: list[dict], bin_size: float = 1.0) -> tuple[np.ndarray, np.ndarray]:
    """Volume-at-price: spread each bar's volume uniformly over its [low, high] range."""
    lo = min(float(s["low"].min()) for s in sessions)
    hi = max(float(s["high"].max()) for s in sessions)
    edges = np.arange(np.floor(lo / bin_size) * bin_size, hi + bin_size * 2, bin_size)
    vol = np.zeros(len(edges) - 1)
    for s in sessions:
        for l, h, v in zip(s["low"], s["high"], s["volume"]):
            i0 = int((l - edges[0]) // bin_size)
            i1 = max(int((h - edges[0]) // bin_size), i0)
            vol[i0:i1 + 1] += v / (i1 - i0 + 1)
    return edges[:-1], vol


def value_area(prices: np.ndarray, vol: np.ndarray, pct: float = 0.70) -> dict:
    """POC + value area grown outward from the POC (CBOT method)."""
    if vol.sum() <= 0:
        return {"poc": None, "vah": None, "val": None}
    poc = int(np.argmax(vol))
    lo = hi = poc
    acc, target = vol[poc], vol.sum() * pct
    while acc < target and (lo > 0 or hi < len(vol) - 1):
        up = vol[hi + 1] if hi < len(vol) - 1 else -1
        dn = vol[lo - 1] if lo > 0 else -1
        if up >= dn:
            hi += 1; acc += vol[hi]
        else:
            lo -= 1; acc += vol[lo]
    return {"poc": float(prices[poc]), "vah": float(prices[hi]), "val": float(prices[lo])}


def vwap_bands(high, low, close, volume):
    tp = (np.asarray(high) + np.asarray(low) + np.asarray(close)) / 3
    v = np.asarray(volume, float)
    cv = np.cumsum(v)
    vwap = np.cumsum(tp * v) / cv
    var = np.maximum(np.cumsum(tp**2 * v) / cv - vwap**2, 0)
    sd = np.sqrt(var)
    return vwap, sd
