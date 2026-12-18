"""Live simulated ES market (single process-wide instance).

Microstructure model (1 step = 1 simulated second, run 4× faster than real time):

* A latent *fundamental* price follows a regime-switching random walk (calm / trending / volatile).
* Market orders arrive Poisson(λ_regime); their side is biased toward the fundamental, so they walk
  the book and move the price — the price is *emergent* from order flow, not drawn directly.
* Limit orders arrive per level with intensity decaying away from the touch; each resting order
  cancels with a fixed hazard; occasional large "wall" orders rest at round numbers.
* Every trade is tagged with its aggressor side → footprint (bid × ask volume per price per bar),
  delta, cumulative delta, time & sales, volume-at-price.
* SPY is quoted on four venues with different feed latencies → crossed markets = exchange arbitrage.
* The option surface (SVI per expiry) is driven by the GARCH variance forecast, intraday spot moves
  (leverage effect: vol up when ES falls) and an OU skew factor.
"""
from __future__ import annotations

import threading
import time
from collections import deque

import numpy as np
import pandas as pd

from . import history as H
from . import models as M

TICK = 0.25
N_LEVELS = 4000                  # price grid: anchor ± 500 points
SPEED = 4.0                      # simulated seconds per real second
SESSION_SECONDS = 390 * 60
EXPIRY_DTE = [7, 14, 30, 45, 60, 90]
LIVE_REGIMES = ["Calm", "Trending", "Volatile"]
LIVE_TRANS = np.array([[0.975, 0.018, 0.007], [0.025, 0.965, 0.010], [0.03, 0.02, 0.95]])  # per sim minute
REG = {  # fundamental σ (ticks/√s), drift (ticks/s), market-order rate (/s), mean size
    0: (0.55, 0.0, 4.0, 5.0),
    1: (0.6, 0.06, 6.0, 6.0),
    2: (1.3, 0.0, 11.0, 8.0),
}
VENUES = [("ARCA", 0), ("NASDAQ", 90), ("BATS", 180), ("IEX", 350)]  # (name, quote-update latency in ms)


class ESSim:
    def __init__(self, seed: int = 2026):
        self.rng = np.random.default_rng(seed)
        self.lock = threading.RLock()
        self.daily = H.daily_history()
        self.sessions = H.intraday_sessions(self.daily)
        self.session_date = (self.daily.index[-1] + pd.offsets.BDay(1)).normalize()
        self.prev_close = float(self.daily["close"].iloc[-1])
        # fit the daily models once (refreshed on session roll)
        self._fit_models()
        self._reset_book(self.prev_close)
        self.thread: threading.Thread | None = None
        self.running = False
        self.started_real = time.time()

    # ------------------------------------------------------------------ setup
    def _fit_models(self):
        r = 100 * np.log(self.daily["close"]).diff().dropna().to_numpy()
        self.garch = M.garch_fit(r)
        self.hmm = M.hmm_fit(r, 3)
        self.daily_returns_pct = r

    def _reset_book(self, price: float):
        self.anchor = H.rtick(price) - (N_LEVELS // 2) * TICK
        self.bid_sz = np.zeros(N_LEVELS); self.bid_n = np.zeros(N_LEVELS, int)
        self.ask_sz = np.zeros(N_LEVELS); self.ask_n = np.zeros(N_LEVELS, int)
        mid_i = N_LEVELS // 2
        for d in range(1, 60):
            shape = min(d, 10) / 10
            for side_sz, side_n, idx in ((self.bid_sz, self.bid_n, mid_i - d), (self.ask_sz, self.ask_n, mid_i + d - 1)):
                n = self.rng.poisson(2 + 5 * shape)
                side_n[idx] = n
                side_sz[idx] = sum(self.rng.geometric(1 / 7, n)) if n else 0
        self.fund = float(mid_i - 0.5)            # fundamental, in grid units
        self.regime = 0
        self.t = 0                                # sim seconds since 09:30
        self.trades: deque = deque(maxlen=400)
        self.series: deque = deque(maxlen=900)   # per-second snapshots
        self.heat: deque = deque(maxlen=240)     # liquidity snapshots
        self.bars: list[dict] = []
        self.vap = {}                             # session volume at price: idx -> [sell, buy]
        self.cum_delta = 0
        self.session_vol = 0
        self.pv_sum = 0.0; self.pv2_sum = 0.0
        self.venue_hist: deque = deque(maxlen=64)
        self.arb_events: deque = deque(maxlen=300)
        self.arb_pnl = 0.0
        self.mes_lag: deque = deque(maxlen=8)
        self.skew_factor = -0.68
        self.vol_shock = 0.0
        self.regime_log: deque = deque(maxlen=600)
        self._new_bar()

    # ------------------------------------------------------------------ helpers
    def px(self, i):
        return self.anchor + np.asarray(i) * TICK

    def best_bid(self):
        nz = np.nonzero(self.bid_sz > 0)[0]
        return int(nz[-1]) if len(nz) else N_LEVELS // 2 - 1

    def best_ask(self):
        nz = np.nonzero(self.ask_sz > 0)[0]
        return int(nz[0]) if len(nz) else N_LEVELS // 2

    def _new_bar(self):
        self.bar = {"t0": self.t, "o": None, "h": -np.inf, "l": np.inf, "c": None, "v": 0, "delta": 0, "fp": {}, "trades": 0}

    def clock(self, t=None):
        t = self.t if t is None else t
        base = pd.Timestamp(f"{self.session_date.date()} 09:30")
        return base + pd.Timedelta(seconds=int(t))

    # ------------------------------------------------------------------ one simulated second
    def step(self):
        rng = self.rng
        if self.t % 60 == 0 and self.t:
            self.regime = int(rng.choice(3, p=LIVE_TRANS[self.regime]))
        sig, drift, lam, msize = REG[self.regime]
        bb, ba = self.best_bid(), self.best_ask()
        mid = (bb + ba) / 2
        trend_dir = 1 if (self.t // 1800) % 2 == 0 else -1
        self.fund += drift * trend_dir * (self.regime == 1) + sig * rng.standard_normal()
        if rng.random() < 0.0008:                      # news jump
            self.fund += rng.choice([-1, 1]) * rng.uniform(8, 24)
            self.vol_shock += 0.02

        # ---- market orders
        for _ in range(rng.poisson(lam)):
            gap = self.fund - mid
            p_buy = 1 / (1 + np.exp(-0.45 * gap))
            buy = rng.random() < p_buy
            size = int(rng.geometric(1 / msize))
            if rng.random() < 0.025:
                size += int(rng.integers(40, 220))      # block / sweep
            self._market(buy, size)
            bb, ba = self.best_bid(), self.best_ask()
            mid = (bb + ba) / 2

        # ---- limit adds: market makers quote around the mid (intensity decays with distance)
        d = np.arange(0, 45)
        lam_add = 1.2 * np.exp(-d / 9) + 0.06
        mid_i = (bb + ba) / 2
        for is_bid in (True, False):
            idx = (int(np.ceil(mid_i)) - 1 - d) if is_bid else (int(np.floor(mid_i)) + 1 + d)
            idx = idx[idx < ba] if is_bid else idx[idx > bb]       # never cross the opposite touch
            n_new = rng.poisson(lam_add[: len(idx)])
            sz_arr, n_arr = (self.bid_sz, self.bid_n) if is_bid else (self.ask_sz, self.ask_n)
            for i, k in zip(idx[n_new > 0], n_new[n_new > 0]):
                sz_arr[i] += rng.geometric(1 / 7, k).sum()
                n_arr[i] += k
        # walls at round numbers
        if rng.random() < 0.004:
            is_bid = rng.random() < 0.5
            off = int(rng.integers(8, 36))
            i = (bb - off) if is_bid else (ba + off)
            i = int(round((round(float(self.px(i)) / 5) * 5 - self.anchor) / TICK))
            arr_s, arr_n = (self.bid_sz, self.bid_n) if is_bid else (self.ask_sz, self.ask_n)
            if (is_bid and i < bb) or (not is_bid and i > ba):
                arr_s[i] += rng.integers(250, 700); arr_n[i] += rng.integers(3, 9)

        # ---- cancels (hazard per order; far-away liquidity decays faster)
        for sz, n, ref, sgn in ((self.bid_sz, self.bid_n, bb, -1), (self.ask_sz, self.ask_n, ba, 1)):
            lo, hi = (max(ref - 120, 0), ref + 1) if sgn < 0 else (ref, min(ref + 121, N_LEVELS))
            seg_n = n[lo:hi]
            dist = np.abs(np.arange(lo, hi) - ref)
            hz = np.where(dist > 60, 0.12, np.where(dist < 12, 0.09, 0.06))
            gone = rng.binomial(seg_n, hz)
            with np.errstate(invalid="ignore", divide="ignore"):
                avg = np.where(seg_n > 0, sz[lo:hi] / np.maximum(seg_n, 1), 0)
            sz[lo:hi] = np.maximum(sz[lo:hi] - gone * avg, 0)
            n[lo:hi] = seg_n - gone
            sz[lo:hi][n[lo:hi] <= 0] = 0
            n[lo:hi][sz[lo:hi] <= 0] = 0
        # keep the book from crossing
        bb, ba = self.best_bid(), self.best_ask()
        if bb >= ba:
            self.ask_sz[: bb + 1] = 0; self.ask_n[: bb + 1] = 0
            ba = self.best_ask()

        # ---- recentre the grid if we drift near the edge
        if bb < 400 or ba > N_LEVELS - 400:
            shift = (bb + ba) // 2 - N_LEVELS // 2
            for arr in (self.bid_sz, self.bid_n, self.ask_sz, self.ask_n):
                arr[:] = np.roll(arr, -shift)
                if shift > 0:
                    arr[-shift:] = 0
                else:
                    arr[:-shift] = 0
            self.anchor += shift * TICK
            self.fund -= shift
            self.vap = {k - shift: v for k, v in self.vap.items()}
            self.bar["fp"] = {k - shift: v for k, v in self.bar["fp"].items()}
            self.heat = deque(((t, lo - shift, arr) for t, lo, arr in self.heat), maxlen=self.heat.maxlen)
            bb, ba = self.best_bid(), self.best_ask()

        self.t += 1
        self._record(bb, ba)
        if self.t % 60 == 0:
            self._close_bar()
        if self.t >= SESSION_SECONDS:
            self._roll_session()

    def _market(self, buy: bool, size: int):
        sz, n = (self.ask_sz, self.ask_n) if buy else (self.bid_sz, self.bid_n)
        remaining = size
        guard = 0
        while remaining > 0 and guard < 60:
            guard += 1
            i = self.best_ask() if buy else self.best_bid()
            avail = sz[i]
            if avail <= 0:
                # empty side: post emergency liquidity one tick away
                sz[i] = 20; n[i] = 3
                continue
            q = min(avail, remaining)
            frac = q / avail
            sz[i] -= q
            n[i] = max(int(round(n[i] * (1 - frac))), 0 if sz[i] <= 0 else 1)
            remaining -= q
            self._trade(i, int(q), buy)

    def _trade(self, i, q, buy):
        p = float(self.px(i))
        b = self.bar
        if b["o"] is None:
            b["o"] = p
        b["h"], b["l"], b["c"] = max(b["h"], p), min(b["l"], p), p
        b["v"] += q
        b["trades"] += 1
        b["delta"] += q if buy else -q
        cell = b["fp"].setdefault(i, [0, 0])
        cell[1 if buy else 0] += q
        vap = self.vap.setdefault(i, [0, 0])
        vap[1 if buy else 0] += q
        self.cum_delta += q if buy else -q
        self.session_vol += q
        self.pv_sum += p * q; self.pv2_sum += p * p * q
        self.trades.append((self.t, p, q, "B" if buy else "S"))

    def _record(self, bb, ba):
        bid, ask = float(self.px(bb)), float(self.px(ba))
        bq, aq = float(self.bid_sz[bb]), float(self.ask_sz[ba])
        top_b = float(self.bid_sz[bb - 4: bb + 1].sum()); top_a = float(self.ask_sz[ba: ba + 5].sum())
        micro = (bid * aq + ask * bq) / (bq + aq) if bq + aq > 0 else (bid + ask) / 2
        last = self.trades[-1][1] if self.trades else (bid + ask) / 2
        self.series.append((self.t, bid, ask, micro, (top_b - top_a) / max(top_b + top_a, 1), last, self.cum_delta))
        self.regime_log.append(self.regime)
        if self.t % 2 == 0:
            c = (bb + ba) // 2
            lo = c - 48
            self.heat.append((self.t, lo, (self.bid_sz[lo: lo + 97] + self.ask_sz[lo: lo + 97]).astype(int).tolist()))
        # SPY venues (fair = ES/10 adjusted for carry); each venue sees the fair value with its own lag
        fair = (bid + ask) / 2 / 10 * 0.9989
        self.venue_hist.append(fair)
        # MES mirrors ES with a 2 s lag
        self.mes_lag.append((bid, ask))
        self._scan_arb()
        # vol surface factors: OU skew + decaying shock
        self.skew_factor += 0.002 * (-0.68 - self.skew_factor) + 0.004 * self.rng.standard_normal()
        self.vol_shock *= 0.9995

    def _venue_quotes(self):
        """Each venue's quote reflects the fair value as of ``lag`` ms ago (linear within the last second)."""
        out = []
        h = list(self.venue_hist)
        f_now = h[-1] if h else 0.0
        f_prev = h[-2] if len(h) > 1 else f_now
        for name, lag_ms in VENUES:
            w = lag_ms / 1000
            f = f_now - w * (f_now - f_prev)
            bid = np.floor((f - 0.005) * 100 + 1e-9) / 100
            out.append({"venue": name, "lag_ms": lag_ms, "bid": round(float(bid), 2), "ask": round(float(bid + 0.01), 2),
                        "bid_size": int(self.rng.integers(1, 30)) * 100, "ask_size": int(self.rng.integers(1, 30)) * 100})
        return out

    def _scan_arb(self):
        q = self._venue_quotes()
        self.last_venues = q
        best_bid = max(q, key=lambda x: x["bid"])
        best_ask = min(q, key=lambda x: x["ask"])
        edge = best_bid["bid"] - best_ask["ask"]
        fee = 0.003 * 2                               # taker fee both legs, $/share
        if edge > fee and best_bid["venue"] != best_ask["venue"]:
            shares = min(best_bid["bid_size"], best_ask["ask_size"])
            net = (edge - fee) * shares
            if net > 0:
                self.arb_pnl += net
            self.arb_events.append({"t": self.t, "time": self.clock().strftime("%H:%M:%S"), "buy": best_ask["venue"],
                                    "sell": best_bid["venue"], "buy_px": best_ask["ask"], "sell_px": best_bid["bid"],
                                    "edge_c": round(edge * 100, 2), "shares": shares, "net": round(net, 2),
                                    "kind": "SPY cross-venue"})
        # ES vs MES (10 MES = 1 ES): MES quotes update one second late; act only on ≥ 2-tick dislocations
        if len(self.mes_lag) > 2:
            mb, ma = self.mes_lag[-2]
            eb, ea = self.mes_lag[-1]
            if mb >= ea + 0.5:         # MES stale bid ≥ 2 ticks above ES ask → buy ES, sell 10 MES
                self.arb_events.append({"t": self.t, "time": self.clock().strftime("%H:%M:%S"), "buy": "ES (CME)", "sell": "MES ×10",
                                        "buy_px": ea, "sell_px": mb, "edge_c": round((mb - ea) * 100, 2), "shares": 1,
                                        "net": round((mb - ea) * 50 - 4.0, 2), "kind": "ES/MES latency"})
                self.arb_pnl += max((mb - ea) * 50 - 4.0, 0)

    def _close_bar(self):
        b = self.bar
        if b["o"] is not None:
            fp = {float(self.px(i)): v for i, v in b["fp"].items()}
            self.bars.append({"time": self.clock(b["t0"]).strftime("%H:%M"), "t0": b["t0"], "open": b["o"], "high": b["h"],
                              "low": b["l"], "close": b["c"], "volume": b["v"], "delta": b["delta"], "fp": fp,
                              "regime": self.regime, "cum_delta": self.cum_delta})
            self.bars = self.bars[-400:]
        self._new_bar()

    def _roll_session(self):
        if not self.bars:
            return
        o, c = self.bars[0]["open"], self.bars[-1]["close"]
        hi = max(b["high"] for b in self.bars); lo = min(b["low"] for b in self.bars)
        day = pd.DataFrame({"open": [o], "high": [hi], "low": [lo], "close": [c], "volume": [self.session_vol],
                            "regime": [1], "true_sigma": [np.nan], "ret": [np.log(c / self.prev_close)],
                            "nq": [np.nan], "spy": [round(c / 10 * 0.9989, 2)], "days_to_roll": [0]}, index=[self.session_date])
        self.daily = pd.concat([self.daily, day]).ffill()
        sess = {"date": str(self.session_date.date()), "kind": "live",
                "time": pd.to_datetime([f"{self.session_date.date()} {b['time']}" for b in self.bars]),
                "open": np.array([b["open"] for b in self.bars]), "high": np.array([b["high"] for b in self.bars]),
                "low": np.array([b["low"] for b in self.bars]), "close": np.array([b["close"] for b in self.bars]),
                "volume": np.array([b["volume"] for b in self.bars])}
        self.sessions = (self.sessions + [sess])[-60:]
        self.prev_close = c
        self.session_date = (self.session_date + pd.offsets.BDay(1)).normalize()
        self._fit_models()
        self._reset_book(c)

    # ------------------------------------------------------------------ background loop
    def warmup(self, seconds: int = 45 * 60):
        with self.lock:
            for _ in range(seconds):
                self.step()

    def start(self):
        if self.running:
            return
        self.running = True
        self.warmup()

        def loop():
            dt = 1 / SPEED
            nxt = time.time()
            while self.running:
                with self.lock:
                    self.step()
                nxt += dt
                time.sleep(max(0.0, nxt - time.time()))
                if time.time() - nxt > 5:      # fell behind (laptop sleep) — resync
                    nxt = time.time()

        self.thread = threading.Thread(target=loop, daemon=True, name="es-sim")
        self.thread.start()

    # ================================================================== views
    def quote(self) -> dict:
        with self.lock:
            bb, ba = self.best_bid(), self.best_ask()
            bid, ask = float(self.px(bb)), float(self.px(ba))
            last = self.trades[-1][1] if self.trades else (bid + ask) / 2
            vwap = self.pv_sum / self.session_vol if self.session_vol else last
            return {"symbol": "ESH7", "bid": bid, "ask": ask, "last": last, "bid_size": int(self.bid_sz[bb]), "ask_size": int(self.ask_sz[ba]),
                    "change": last - self.prev_close, "change_pct": last / self.prev_close - 1, "prev_close": self.prev_close,
                    "volume": int(self.session_vol), "vwap": vwap, "cum_delta": int(self.cum_delta), "regime": LIVE_REGIMES[self.regime],
                    "time": self.clock().strftime("%H:%M:%S"), "date": str(self.session_date.date()),
                    "high": max([b["high"] for b in self.bars] + [self.bar["h"] if self.bar["o"] else last]),
                    "low": min([b["low"] for b in self.bars] + [self.bar["l"] if self.bar["o"] else last])}

    def book(self, depth: int = 20) -> dict:
        with self.lock:
            bb, ba = self.best_bid(), self.best_ask()
            bids = [{"price": float(self.px(i)), "size": int(self.bid_sz[i]), "orders": int(self.bid_n[i])}
                    for i in range(bb, max(bb - 200, 0), -1) if self.bid_sz[i] > 0][:depth]
            asks = [{"price": float(self.px(i)), "size": int(self.ask_sz[i]), "orders": int(self.ask_n[i])}
                    for i in range(ba, min(ba + 200, N_LEVELS)) if self.ask_sz[i] > 0][:depth]
            tape = [{"time": self.clock(t).strftime("%H:%M:%S"), "price": p, "size": q, "side": s} for t, p, q, s in list(self.trades)[-60:]][::-1]
            ser = list(self.series)[-600:]
            heat = list(self.heat)
            if heat:
                lo = min(h[1] for h in heat); hi = max(h[1] for h in heat) + 97
                mat = np.zeros((hi - lo, len(heat)), int)
                for j, (_, l, arr) in enumerate(heat):
                    mat[l - lo: l - lo + 97, j] = arr
                rows = np.arange(lo, hi)
                keep = slice(max(0, (bb + ba) // 2 - 60 - lo), min(hi - lo, (bb + ba) // 2 + 60 - lo))
                heat_out = {"times": [self.clock(h[0]).strftime("%H:%M:%S") for h in heat],
                            "prices": self.px(rows[keep]).tolist(), "z": mat[keep].tolist()}
            else:
                heat_out = None
            return {"quote": self.quote(), "bids": bids, "asks": asks, "tape": tape,
                    "series": {"time": [self.clock(s[0]).strftime("%H:%M:%S") for s in ser], "bid": [s[1] for s in ser],
                               "ask": [s[2] for s in ser], "micro": [round(s[3], 3) for s in ser], "imbalance": [round(s[4], 3) for s in ser],
                               "last": [s[5] for s in ser], "cum_delta": [s[6] for s in ser]},
                    "heat": heat_out, "spread_ticks": (ba - bb)}

    def dom(self, rows: int = 22) -> dict:
        with self.lock:
            bb, ba = self.best_bid(), self.best_ask()
            c = (bb + ba) // 2
            last_trade = self.trades[-1] if self.trades else None
            recent = {}
            for t, p, q, s in list(self.trades)[-80:]:
                if self.t - t <= 2:
                    recent.setdefault(p, [0, 0])[1 if s == "B" else 0] += q
            ladder = []
            for i in range(c + rows, c - rows - 1, -1):
                p = float(self.px(i))
                v = self.vap.get(i, [0, 0])
                ladder.append({"price": p, "bid": int(self.bid_sz[i]) if i <= bb else 0, "bid_orders": int(self.bid_n[i]) if i <= bb else 0,
                               "ask": int(self.ask_sz[i]) if i >= ba else 0, "ask_orders": int(self.ask_n[i]) if i >= ba else 0,
                               "vol_sell": int(v[0]), "vol_buy": int(v[1]), "recent": recent.get(p, [0, 0]),
                               "is_bb": i == bb, "is_ba": i == ba, "is_last": bool(last_trade and abs(last_trade[1] - p) < 1e-9)})
            tb = int(self.bid_sz[bb - 9: bb + 1].sum()); ta = int(self.ask_sz[ba: ba + 10].sum())
            ob = int(self.bid_n[bb - 9: bb + 1].sum()); oa = int(self.ask_n[ba: ba + 10].sum())
            return {"quote": self.quote(), "ladder": ladder, "totals": {"bid_size": tb, "ask_size": ta, "bid_orders": ob, "ask_orders": oa,
                    "avg_bid_order": tb / max(ob, 1), "avg_ask_order": ta / max(oa, 1)}}

    def footprint(self, n: int = 14) -> dict:
        with self.lock:
            bars = self.bars[-(n - 1):] + ([{"time": self.clock(self.bar["t0"]).strftime("%H:%M"), "open": self.bar["o"], "high": self.bar["h"],
                     "low": self.bar["l"], "close": self.bar["c"], "volume": self.bar["v"], "delta": self.bar["delta"],
                     "fp": {float(self.px(i)): v for i, v in self.bar["fp"].items()}, "live": True, "cum_delta": self.cum_delta}]
                     if self.bar["o"] is not None else [])
            out = []
            for b in bars:
                levels = sorted(([p, int(v[0]), int(v[1])] for p, v in b["fp"].items()), key=lambda x: -x[0])
                poc = max(levels, key=lambda x: x[1] + x[2])[0] if levels else None
                # diagonal imbalance: ask volume at P vs bid volume at P - 1 tick (≥ 3:1)
                bid_at = {p: s for p, s, _ in levels}
                ask_at = {p: a for p, _, a in levels}
                imb = []
                for p, s, a in levels:
                    below = bid_at.get(round(p - TICK, 2), 0)
                    above = ask_at.get(round(p + TICK, 2), 0)
                    imb.append("buy" if a >= 3 * max(below, 1) and a >= 15 else "sell" if s >= 3 * max(above, 1) and s >= 15 else None)
                out.append({**{k: b[k] for k in ("time", "open", "high", "low", "close", "volume", "delta")},
                            "cum_delta": b.get("cum_delta"), "live": b.get("live", False), "poc": poc,
                            "levels": [{"price": l[0], "bid": l[1], "ask": l[2], "imb": im} for l, im in zip(levels, imb)]})
            return {"quote": self.quote(), "bars": out, "tick": TICK}

    def session_bars(self) -> list[dict]:
        with self.lock:
            bars = list(self.bars)
            if self.bar["o"] is not None:
                bars.append({"time": self.clock(self.bar["t0"]).strftime("%H:%M"), "open": self.bar["o"], "high": self.bar["h"],
                             "low": self.bar["l"], "close": self.bar["c"], "volume": self.bar["v"], "delta": self.bar["delta"]})
            return bars

    # ------------------------------------------------------------------ volatility surface
    def surface_state(self):
        """ATM vol per expiry from the GARCH term structure, the intraday move and a shock factor."""
        g = self.garch
        q = self.quote()
        F = q["last"]
        intraday_ret = np.log(F / self.prev_close)
        s2_next = M.garch_next(g["omega"], g["alpha"], g["beta"], 100 * intraday_ret, g["sigma2"][-1])
        path = M.garch_forecast_path(g["omega"], g["alpha"], g["beta"], s2_next, horizon=max(EXPIRY_DTE))  # daily %²
        vrp = 1.12
        lev = float(np.clip(1 - 4.0 * intraday_ret, 0.7, 1.6))
        out = []
        for dte in EXPIRY_DTE:
            td = max(int(round(dte * 252 / 365)), 1)
            avg_var = path[:td].mean()                     # mean daily variance to expiry, %²
            atm = np.sqrt(avg_var * 252) / 100 * vrp * lev + self.vol_shock
            T = dte / 365
            rho = float(np.clip(self.skew_factor + 0.12 * np.log(dte / 30) * 0.5, -0.95, -0.2))
            out.append({"dte": dte, "T": T, "atm": float(atm), "params": M.svi_params(float(atm), T, rho, wing=0.11),
                        "expiry": str((self.session_date + pd.Timedelta(days=dte)).date())})
        return F, out
