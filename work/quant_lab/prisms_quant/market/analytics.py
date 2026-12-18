"""Page payloads for the ES desk (all JSON-ready)."""
from __future__ import annotations

import numpy as np
import pandas as pd
from scipy.stats import norm

from . import history as H
from . import models as M
from .sim import EXPIRY_DTE, LIVE_REGIMES, ESSim

R = H.RATE


def _f(x, n=4):
    return np.round(np.asarray(x, float), n).tolist()


# =========================================================================== volatility surface
def surface(sim: ESSim) -> dict:
    with sim.lock:
        F, exp = sim.surface_state()
    m = np.linspace(-0.15, 0.10, 51)                    # log-moneyness grid (86%–110% of spot)
    K = F * np.exp(m)
    z, smiles, term, skew = [], [], [], []
    for e in exp:
        iv = M.svi_vol(K, F, e["T"], e["params"])
        z.append(_f(iv * 100, 3))
        # 25-delta strikes (Black-76 call delta = e^{-rT} N(d1))
        sq = e["atm"] * np.sqrt(e["T"])
        k25p = F * np.exp(-norm.ppf(0.75) * sq + 0.5 * sq**2)
        k25c = F * np.exp(norm.ppf(0.75) * sq + 0.5 * sq**2)
        v25p, v25c = float(M.svi_vol(k25p, F, e["T"], e["params"])), float(M.svi_vol(k25c, F, e["T"], e["params"]))
        atm = float(M.svi_vol(F, F, e["T"], e["params"]))
        term.append({"dte": e["dte"], "expiry": e["expiry"], "atm": atm, "rr25": v25c - v25p, "bf25": 0.5 * (v25c + v25p) - atm,
                     "put25": v25p, "call25": v25c, "expected_move": F * atm * np.sqrt(e["T"]),
                     "straddle": float(M.black76(F, F, e["T"], R, atm) * 2)})
        Ks = F * np.exp(np.linspace(-0.15, 0.08, 60))
        smiles.append({"dte": e["dte"], "expiry": e["expiry"], "strikes": _f(Ks, 1), "iv": _f(M.svi_vol(Ks, F, e["T"], e["params"]) * 100, 3),
                       "moneyness": _f(Ks / F * 100, 2)})
    return {"spot": F, "moneyness": _f(np.exp(m) * 100, 2), "strikes": _f(K, 1), "dte": [e["dte"] for e in exp],
            "expiries": [e["expiry"] for e in exp], "iv": z, "smiles": smiles, "term": term, "quote": sim.quote()}


def chain(sim: ESSim, idx: int) -> dict:
    with sim.lock:
        F, exp = sim.surface_state()
    e = exp[idx]
    step = 5 if e["dte"] <= 14 else 10 if e["dte"] <= 45 else 25
    K = np.arange(np.round(F * 0.9 / step) * step, F * 1.06, step)
    iv = M.svi_vol(K, F, e["T"], e["params"])
    g = M.black76_greeks(F, K, e["T"], R, iv)
    rows = [{"strike": float(k), "iv": float(v), **{kk: float(vv[i]) for kk, vv in g.items()}} for i, (k, v) in enumerate(zip(K, iv))]
    return {"spot": F, "expiry": e["expiry"], "dte": e["dte"], "rows": rows}


# =========================================================================== Breeden–Litzenberger
def _density_grid(F, T, params, lo, hi, h=1.0):
    K = np.arange(lo, hi + h, h)
    C = M.black76(F, K, T, R, M.svi_vol(K, F, T, params))
    return K, C, M.breeden_litzenberger(K, C, T, R)


def density(sim: ESSim, idx: int, history_days: int = 90) -> dict:
    rng = np.random.default_rng(int(sim.t))
    with sim.lock:
        F, exp = sim.surface_state()
        daily = sim.daily.iloc[-history_days:].copy()
        garch = sim.garch
        hmm_state = sim.hmm["viterbi"][-history_days:]
        bars_today = sim.session_bars()
    e = exp[idx]
    T, atm = e["T"], e["atm"]
    sd = atm * np.sqrt(T)
    # ---- market quotes (noisy mid IVs) → fit SVI → fitted call curve → BL
    step = 5 if e["dte"] <= 14 else 10 if e["dte"] <= 45 else 25
    Kq = np.arange(np.round(F * np.exp(-3.6 * sd) / step) * step, F * np.exp(2.6 * sd), step)
    iv_true = M.svi_vol(Kq, F, T, e["params"])
    iv_mkt = iv_true + rng.normal(0, 0.0015, len(Kq))
    C_mkt = M.black76(F, Kq, T, R, iv_mkt)
    fit, rmse = M.fit_svi(Kq, F, T, iv_mkt)
    lo, hi = F * np.exp(-9 * sd), F * np.exp(5 * sd)
    K, C, bl = _density_grid(F, T, fit, lo, hi, 1.0)
    raw = M.breeden_litzenberger(Kq, C_mkt, T, R)       # unsmoothed — shows why we fit first
    logn = M.lognormal_pdf(K, F, atm, T)
    stats = M.density_stats(K, bl["pdf"])
    lstats = M.density_stats(K, logn)
    probs = []
    for pct in (-0.10, -0.05, -0.02, 0.02, 0.05, 0.10):
        lvl = F * (1 + pct)
        cdf = float(np.interp(lvl, K, bl["cdf"]))
        probs.append({"move": pct, "level": lvl, "prob": cdf if pct < 0 else 1 - cdf,
                      "lognormal": float(norm.cdf(np.log(lvl / F) / sd + sd / 2)) if pct < 0 else float(1 - norm.cdf(np.log(lvl / F) / sd + sd / 2))})

    # ---- every expiry's density (bell curves) on a common axis
    allK = np.arange(F * 0.70, F * 1.25, 2.0)
    curves = []
    for x in exp:
        _, _, b = _density_grid(F, x["T"], x["params"], allK[0], allK[-1], 2.0)
        curves.append({"dte": x["dte"], "expiry": x["expiry"], "pdf": _f(np.clip(b["pdf"], 0, None), 7)})

    # ---- probability heatmap behind daily candles (10-point bands)
    band = 10.0
    closes = daily["close"].to_numpy()
    y_lo = np.floor(min(daily["low"].min(), F * np.exp(-3 * sd)) / band) * band
    y_hi = np.ceil(max(daily["high"].max(), F * np.exp(2.5 * sd)) / band) * band
    edges = np.arange(y_lo, y_hi + band, band)
    s2 = garch["sigma2"][-history_days - 1: -1]     # σ² forecast available on each day
    vl = garch["long_run_var"]
    pers = garch["persistence"]
    td = max(int(round(e["dte"] * 252 / 365)), 1)
    cols, col_dates = [], []
    regime_rho = {0: -0.55, 1: -0.68, 2: -0.82}
    for j, (d, c) in enumerate(zip(daily.index, closes)):
        path = vl + pers ** np.arange(td) * (s2[j] - vl)
        a = np.sqrt(path.mean() * 252) / 100 * 1.12
        p = M.svi_params(a, T, regime_rho.get(int(hmm_state[j]), -0.68), wing=0.11)
        cols.append(_band_probs(c, T, p, edges))
        col_dates.append(str(d.date()))
    # today (live)
    cols.append(_band_probs(F, T, e["params"], edges))
    col_dates.append(str(sim.session_date.date()))
    # forward cone: density of ES at each business day until expiry
    cone, cone_dates = [], []
    exp_date = pd.Timestamp(e["expiry"])
    fdays = pd.bdate_range(sim.session_date + pd.offsets.BDay(1), exp_date)
    for d in fdays[:: max(len(fdays) // 40, 1)]:
        th = max((d - sim.session_date).days, 1) / 365
        p = M.svi_params(atm, th, e["params"][2], wing=0.11)
        cone.append(_band_probs(F, th, p, edges))
        cone_dates.append(str(d.date()))
    candles = {"dates": col_dates, "open": _f(list(daily["open"]) + [bars_today[0]["open"] if bars_today else F], 2),
               "high": _f(list(daily["high"]) + [max([b["high"] for b in bars_today] or [F])], 2),
               "low": _f(list(daily["low"]) + [min([b["low"] for b in bars_today] or [F])], 2),
               "close": _f(list(daily["close"]) + [F], 2)}
    return {
        "spot": F, "expiry": e["expiry"], "dte": e["dte"], "T": T, "atm": atm, "rate": R, "discount": float(np.exp(-R * T)),
        "expiries": [{"dte": x["dte"], "expiry": x["expiry"], "atm": x["atm"]} for x in exp],
        "quotes": {"strikes": _f(Kq, 1), "iv": _f(iv_mkt * 100, 3), "call": _f(C_mkt, 3), "raw_pdf": _f(raw["pdf"], 7),
                   "raw_slope": _f(raw["slope"], 5)},
        "fit": {"params": [float(v) for v in fit], "rmse_vol": rmse, "strikes": _f(K[::2], 1), "call": _f(C[::2], 4),
                "slope": _f(bl["slope"][::2], 6), "cdf": _f(bl["cdf"][::2], 6), "pdf": _f(np.clip(bl["pdf"][::2], 0, None), 8),
                "lognormal": _f(logn[::2], 8), "iv": _f(M.svi_vol(K[::2], F, T, fit) * 100, 3),
                "negative_mass": float(-np.clip(bl["pdf"], None, 0).sum())},
        "stats": stats, "lognormal_stats": lstats, "probabilities": probs,
        "all": {"strikes": _f(allK, 1), "curves": curves},
        "heatmap": {"band": band, "edges": _f(edges, 1), "mids": _f(edges[:-1] + band / 2, 1), "dates": col_dates,
                    "z": np.array(cols).T.round(5).tolist(), "cone_dates": cone_dates,
                    "cone_z": (np.array(cone).T.round(5).tolist() if cone else [])},
        "candles": candles,
    }


def _band_probs(F, T, params, edges):
    """Mass of the BL density in each price band = CDF(upper) − CDF(lower)."""
    lo, hi = edges[0] - 50, edges[-1] + 50
    K = np.arange(lo, hi, 2.5)
    C = M.black76(F, K, T, R, M.svi_vol(K, F, T, params))
    cdf = np.clip(1 + np.exp(R * T) * np.gradient(C, K), 0, 1)
    cdf = np.maximum.accumulate(cdf)
    c_e = np.interp(edges, K, cdf)
    return np.diff(c_e)


# =========================================================================== GARCH
def garch_view(sim: ESSim) -> dict:
    with sim.lock:
        g = sim.garch
        daily = sim.daily
        q = sim.quote()
        true_sig = daily["true_sigma"].to_numpy()[1:]
    r = sim.daily_returns_pct
    s2 = g["sigma2"]
    eps_today = 100 * np.log(q["last"] / sim.prev_close) - g["mu"]
    s2_t = float(s2[-1])
    s2_next = M.garch_next(g["omega"], g["alpha"], g["beta"], eps_today, s2_t)
    path = M.garch_forecast_path(g["omega"], g["alpha"], g["beta"], s2_next, 120)
    z = g["resid"] / np.sqrt(s2[:-1])
    hist, ed = np.histogram(z, bins=50, density=True)
    qs = np.linspace(0.005, 0.995, 120)
    nic_e = np.linspace(-5, 5, 81)
    dates = [str(d.date()) for d in daily.index[1:]]
    n_show = 500
    fit_sig = np.sqrt(s2[:-1])
    corr_true = float(np.corrcoef(fit_sig[-n_show:], (true_sig * 100)[-n_show:])[0, 1]) if np.isfinite(true_sig[-n_show:]).all() else None
    mz_x, mz_y = s2[:-1][50:], (g["resid"] ** 2)[50:]
    beta_mz = np.polyfit(mz_x, mz_y, 1)
    breaches = float(np.mean(np.abs(g["resid"]) > 2 * fit_sig))
    return {
        "params": {k: g[k] for k in ("mu", "omega", "alpha", "beta", "persistence", "long_run_var", "half_life", "loglik", "aic", "n")},
        "se": g["se"],
        "long_run_vol_ann": float(np.sqrt(g["long_run_var"] * 252)),
        "live": {"eps_t": float(eps_today), "sigma2_t": s2_t, "sigma2_next": float(s2_next), "sigma_next": float(np.sqrt(s2_next)),
                 "sigma_next_ann": float(np.sqrt(s2_next * 252)), "terms": {"omega": g["omega"], "alpha_eps2": g["alpha"] * eps_today**2,
                 "beta_sigma2": g["beta"] * s2_t}, "price": q["last"], "prev_close": sim.prev_close, "time": q["time"]},
        "series": {"dates": dates[-n_show:], "ret": _f(r[-n_show:], 4), "sigma": _f(fit_sig[-n_show:], 4),
                   "true_sigma": _f(true_sig[-n_show:] * 100, 4), "abs_ret": _f(np.abs(r[-n_show:]), 4)},
        "forecast": {"h": list(range(1, 121)), "sigma_ann": _f(np.sqrt(path * 252), 3)},
        "acf": {"ret": M.acf(r, 30), "sq": M.acf(r**2, 30), "abs": M.acf(np.abs(r), 30), "band": 1.96 / np.sqrt(len(r))},
        "news_impact": {"eps": _f(nic_e, 2), "sigma2": _f(g["omega"] + g["alpha"] * nic_e**2 + g["beta"] * s2_t, 4)},
        "resid_hist": {"x": _f((ed[:-1] + ed[1:]) / 2, 3), "density": _f(hist, 4), "normal": _f(norm.pdf((ed[:-1] + ed[1:]) / 2), 4)},
        "qq": {"theoretical": _f(norm.ppf(qs), 3), "sample": _f(np.quantile(z, qs), 3)},
        "diagnostics": {"corr_with_true_sigma": corr_true, "mz_slope": float(beta_mz[0]), "mz_intercept": float(beta_mz[1]),
                        "breach_2sigma": breaches, "kurtosis_resid": float(pd.Series(z).kurt() + 3), "kurtosis_raw": float(pd.Series(r).kurt() + 3)},
    }


# =========================================================================== regimes
def regimes_view(sim: ESSim) -> dict:
    with sim.lock:
        h = sim.hmm
        daily = sim.daily.iloc[1:]
        live_log = list(sim.regime_log)
        live_regime = sim.regime
        bars = sim.session_bars()
    r = sim.daily_returns_pct
    n = 500
    names = ["Low-vol", "Mid-vol", "High-vol"]
    A = h["A"]
    states = []
    for i in range(3):
        mask = h["viterbi"] == i
        states.append({"state": i, "name": names[i], "mean_ann": float(h["mu"][i] * 252 / 100), "vol_ann": float(h["sd"][i] * np.sqrt(252) / 100),
                       "freq": float(mask.mean()), "duration": float(1 / max(1 - A[i, i], 1e-6)), "mu": float(h["mu"][i]), "sd": float(h["sd"][i])})
    true = daily["regime"].to_numpy()
    if np.isfinite(true).all():
        conf = np.zeros((3, 3), int)
        for a, b in zip(true.astype(int), h["viterbi"]):
            conf[a, b] += 1
        acc = float(np.trace(conf) / conf.sum())
    else:
        conf, acc = None, None
    x = np.linspace(-6, 6, 241)
    hist, ed = np.histogram(r, bins=80, range=(-6, 6), density=True)
    closes = daily["close"].to_numpy()
    nowcast = h["gamma"][-1]
    # intraday features on the live session
    feats = None
    if len(bars) > 20:
        c = np.array([b["close"] for b in bars])
        rets = np.diff(np.log(c))
        win = min(30, len(rets))
        er = abs(c[-1] - c[-win - 1]) / max(np.abs(np.diff(c[-win - 1:])).sum(), 1e-9)
        feats = {"realized_vol_ann": float(rets[-win:].std() * np.sqrt(390 * 252)), "efficiency_ratio": float(er),
                 "classified": "Trending" if er > 0.35 else ("Volatile" if rets[-win:].std() * np.sqrt(390 * 252) > 0.25 else "Calm")}
    return {
        "states": states, "transition": A.round(4).tolist(), "accuracy_vs_truth": acc,
        "confusion": conf.tolist() if conf is not None else None, "true_names": H.REGIMES,
        "current": {"probs": nowcast.round(4).tolist(), "next": (nowcast @ A).round(4).tolist(), "state": int(h["viterbi"][-1])},
        "series": {"dates": [str(d.date()) for d in daily.index[-n:]], "close": _f(closes[-n:], 2), "state": h["viterbi"][-n:].tolist(),
                   "probs": np.round(h["gamma"][-n:], 4).T.tolist(), "ret": _f(r[-n:], 3), "true": true[-n:].astype(int).tolist()},
        "dist": {"x": _f(x, 3), "hist_x": _f((ed[:-1] + ed[1:]) / 2, 3), "hist": _f(hist, 4),
                 "pdfs": [_f(st["freq"] * norm.pdf(x, st["mu"], st["sd"]), 5) for st in states]},
        "live": {"regime": LIVE_REGIMES[live_regime], "log": [LIVE_REGIMES[v] for v in live_log[-600:][::10]], "features": feats,
                 "bars": [{"time": b["time"], "close": b["close"]} for b in bars][-200:]},
    }


# =========================================================================== arbitrage
def _adf_t(x: np.ndarray) -> float:
    """ADF t-stat (constant, 1 lag) for H0: unit root."""
    dx = np.diff(x)
    y = dx[1:]
    X = np.column_stack([np.ones(len(y)), x[1:-1], dx[:-1]])
    b, *_ = np.linalg.lstsq(X, y, rcond=None)
    resid = y - X @ b
    s2 = resid @ resid / (len(y) - 3)
    cov = s2 * np.linalg.inv(X.T @ X)
    return float(b[1] / np.sqrt(cov[1, 1]))


def arb_view(sim: ESSim) -> dict:
    with sim.lock:
        venues = list(getattr(sim, "last_venues", []))
        events = list(sim.arb_events)[-60:][::-1]
        pnl = sim.arb_pnl
        fair_hist = list(sim.venue_hist)
        daily = sim.daily.dropna(subset=["nq"]).copy()
        q = sim.quote()
        t_now = sim.t
    nbbo_bid = max(venues, key=lambda v: v["bid"]) if venues else None
    nbbo_ask = min(venues, key=lambda v: v["ask"]) if venues else None
    from .sim import VENUES
    fh = np.array(fair_hist) if fair_hist else np.zeros(1)
    prev = np.concatenate([[fh[0]], fh[:-1]])
    lag_view = {"t": list(range(-len(fh) + 1, 1)), "fair": _f(fh, 4),
                "venues": [{"venue": name, "lag": lag_ms, "seen": _f(fh - lag_ms / 1000 * (fh - prev), 4)} for name, lag_ms in VENUES]}
    total_secs = max(t_now, 1)
    # ---- ES / NQ cointegration pairs trade (Engle–Granger)
    les, lnq = np.log(daily["close"].to_numpy()), np.log(daily["nq"].to_numpy())
    n = len(les)
    form = int(n * 0.6)
    beta, alpha = np.polyfit(les[:form], lnq[:form], 1)
    spread = lnq - (alpha + beta * les)
    mu, sd = spread[:form].mean(), spread[:form].std()
    z = (spread - mu) / sd
    adf = _adf_t(spread[:form])
    lag = spread[:-1] - spread[:-1].mean()
    phi = np.polyfit(lag, np.diff(spread), 1)[0]
    half_life = float(-np.log(2) / phi) if phi < 0 else None
    pos = np.zeros(n); cur = 0
    entries = []
    for t in range(n):
        if cur == 0 and z[t] > 2: cur = -1; entries.append((t, "short spread", z[t]))
        elif cur == 0 and z[t] < -2: cur = 1; entries.append((t, "long spread", z[t]))
        elif cur != 0 and abs(z[t]) < 0.5: cur = 0; entries.append((t, "exit", z[t]))
        elif cur != 0 and abs(z[t]) > 4.5: cur = 0; entries.append((t, "stop", z[t]))
        pos[t] = cur
    spread_ret = np.diff(lnq) - beta * np.diff(les)
    pnl_pairs = np.concatenate([[0], pos[:-1] * spread_ret]) * 1_000_000
    eq = np.cumsum(pnl_pairs)
    oos = pnl_pairs[form:]
    sharpe_oos = float(oos.mean() / oos.std() * np.sqrt(252)) if oos.std() > 0 else None
    dates = [str(d.date()) for d in daily.index]
    # ---- ES vs SPY basis (fair value with carry)
    dtr = daily["days_to_roll"].to_numpy()
    fair_spy = daily["close"].to_numpy() / 10 * np.exp(-(H.RATE - H.DIV) * dtr / 365) * 0.9995
    mis = (daily["spy"].to_numpy() - fair_spy) * 100
    mz = (mis - mis.mean()) / mis.std()
    show = 400
    return {
        "live": {"venues": venues, "nbbo": {"bid": nbbo_bid, "ask": nbbo_ask}, "events": events, "pnl": pnl,
                 "n_events": len(events), "events_per_hour": len([e for e in events if t_now - e["t"] <= 3600]), "es": q, "lag_view": lag_view, "time": q["time"],
                 "crossed": bool(nbbo_bid and nbbo_ask and nbbo_bid["bid"] > nbbo_ask["ask"]), "t": t_now},
        "pairs": {"beta": float(beta), "alpha": float(alpha), "adf_t": adf, "adf_crit_5": -3.37, "cointegrated": adf < -3.37,
                  "half_life": half_life, "formation_end": dates[form], "sharpe_oos": sharpe_oos,
                  "total_pnl": float(eq[-1]), "trades": sum(1 for e in entries if e[1] != "exit" and e[1] != "stop"),
                  "dates": dates[-show:], "es_norm": _f(np.exp(les - les[-show])[-show:] * 100, 3),
                  "nq_norm": _f(np.exp(lnq - lnq[-show])[-show:] * 100, 3), "z": _f(z[-show:], 3), "equity": _f(eq[-show:], 0),
                  "markers": [{"date": dates[t], "kind": k, "z": float(zz)} for t, k, zz in entries if t >= n - show],
                  "scatter": {"x": _f(les[::3], 4), "y": _f(lnq[::3], 4)}},
        "basis": {"dates": dates[-show:], "mispricing_c": _f(mis[-show:], 2), "z": _f(mz[-show:], 3),
                  "mean_c": float(mis.mean()), "sd_c": float(mis.std())},
    }


# =========================================================================== VWAP / volume-profile strategies
PT = 50.0       # $ per ES point
COST = 4.5      # $ round-trip commission
SLIP = 0.25     # points per side


def _trade(date, strat, side, t_in, p_in, t_out, p_out, reason):
    pts = (p_out - p_in) * (1 if side == "long" else -1) - 2 * SLIP
    return {"date": date, "strategy": strat, "side": side, "entry_time": t_in, "entry": p_in, "exit_time": t_out, "exit": p_out,
            "points": pts, "pnl": pts * PT - COST, "reason": reason}


def vwap_strategies(sim: ESSim) -> dict:
    with sim.lock:
        sessions = list(sim.sessions)
    trades = []
    prior_va = None
    avg_curve = np.mean([s["volume"] / s["volume"].sum() for s in sessions], axis=0)
    exec_rows = []
    for s in sessions:
        d = s["date"]; o, hi, lo, c, v = s["open"], s["high"], s["low"], s["close"], s["volume"]
        tm = [t.strftime("%H:%M") for t in s["time"]]
        vw, sd = H.vwap_bands(hi, lo, c, v)
        n = len(c)
        # 1) VWAP ±2σ reversion
        pos = None
        for t in range(30, n):
            if pos is None:
                if hi[t] >= vw[t] + 2 * sd[t] and c[t] < vw[t] + 2 * sd[t] and sd[t] > 0.5:
                    pos = ("short", t, c[t])
                elif lo[t] <= vw[t] - 2 * sd[t] and c[t] > vw[t] - 2 * sd[t] and sd[t] > 0.5:
                    pos = ("long", t, c[t])
            else:
                side, ti, pi = pos
                stop = vw[t] + 3 * sd[t] if side == "short" else vw[t] - 3 * sd[t]
                if (side == "short" and lo[t] <= vw[t]) or (side == "long" and hi[t] >= vw[t]):
                    trades.append(_trade(d, "VWAP 2σ reversion", side, tm[ti], pi, tm[t], float(vw[t]), "target VWAP")); pos = None
                elif (side == "short" and hi[t] >= stop) or (side == "long" and lo[t] <= stop):
                    trades.append(_trade(d, "VWAP 2σ reversion", side, tm[ti], pi, tm[t], float(stop), "stop 3σ")); pos = None
        if pos:
            trades.append(_trade(d, "VWAP 2σ reversion", pos[0], tm[pos[1]], pos[2], tm[-1], c[-1], "EOD"))
        # 2) VWAP trend pullback
        done = False
        for t in range(60, n - 30):
            if done:
                break
            slope = vw[t] - vw[t - 30]
            if slope > 1.0 and lo[t] <= vw[t] < c[t]:
                exit_t = next((k for k in range(t + 1, n) if c[k] < vw[k] - sd[k]), n - 1)
                trades.append(_trade(d, "VWAP trend pullback", "long", tm[t], c[t], tm[exit_t], c[exit_t], "EOD" if exit_t == n - 1 else "lost VWAP-1σ")); done = True
            elif slope < -1.0 and hi[t] >= vw[t] > c[t]:
                exit_t = next((k for k in range(t + 1, n) if c[k] > vw[k] + sd[k]), n - 1)
                trades.append(_trade(d, "VWAP trend pullback", "short", tm[t], c[t], tm[exit_t], c[exit_t], "EOD" if exit_t == n - 1 else "lost VWAP+1σ")); done = True
        # 3) Value-area 80% rule (uses prior session's VA)
        if prior_va and prior_va["val"] is not None:
            val, vah = prior_va["val"], prior_va["vah"]
            side = "long" if o[0] < val else "short" if o[0] > vah else None
            if side:
                inside = 0
                for t in range(1, n):
                    inside = inside + 1 if val <= c[t] <= vah else 0
                    if inside == 2:
                        target = vah if side == "long" else val
                        stop = min(lo[: t + 1]) if side == "long" else max(hi[: t + 1])
                        exit_t, exit_p, why = n - 1, c[-1], "EOD"
                        for k in range(t + 1, n):
                            if (side == "long" and hi[k] >= target) or (side == "short" and lo[k] <= target):
                                exit_t, exit_p, why = k, target, "other side of VA"; break
                            if (side == "long" and lo[k] <= stop) or (side == "short" and hi[k] >= stop):
                                exit_t, exit_p, why = k, stop, "stop"; break
                        trades.append(_trade(d, "Value-area 80% rule", side, tm[t], c[t], tm[exit_t], float(exit_p), why))
                        break
        # 4) Initial-balance breakout
        ib_h, ib_l = hi[:60].max(), lo[:60].min()
        rng_ib = ib_h - ib_l
        for t in range(60, n):
            if c[t] > ib_h or c[t] < ib_l:
                side = "long" if c[t] > ib_h else "short"
                target = ib_h + rng_ib if side == "long" else ib_l - rng_ib
                stop = (ib_h + ib_l) / 2
                exit_t, exit_p, why = n - 1, c[-1], "EOD"
                for k in range(t + 1, n):
                    if (side == "long" and hi[k] >= target) or (side == "short" and lo[k] <= target):
                        exit_t, exit_p, why = k, target, "1× IB extension"; break
                    if (side == "long" and lo[k] <= stop) or (side == "short" and hi[k] >= stop):
                        exit_t, exit_p, why = k, stop, "IB midpoint stop"; break
                trades.append(_trade(d, "Initial-balance breakout", side, tm[t], c[t], tm[exit_t], float(exit_p), why))
                break
        prices, vol = H.session_profile([s], 1.0)
        prior_va = H.value_area(prices, vol)
        # ---- execution: 400-lot buy, TWAP vs VWAP-schedule vs aggressive
        parent = 400
        arrival, sess_vwap = o[0], vw[-1]
        tp = (hi + lo + c) / 3

        def cost(sched):
            impact = SLIP + 0.9 * (sched / np.maximum(v, 1)) ** 0.6 * (hi - lo + 0.25)
            px = tp + impact
            avg = (px * sched).sum() / sched.sum()
            return (avg - arrival) / arrival * 1e4, (avg - sess_vwap) / sess_vwap * 1e4
        twap = np.full(n, parent / n)
        vwap_s = parent * avg_curve
        aggr = np.zeros(n); aggr[:10] = parent / 10
        for name, sch in (("TWAP", twap), ("VWAP schedule", vwap_s), ("Aggressive (10 min)", aggr)):
            a, b = cost(sch)
            exec_rows.append({"date": d, "algo": name, "vs_arrival_bps": a, "vs_vwap_bps": b})
    df = pd.DataFrame(trades)
    strategies = []
    order = ["VWAP 2σ reversion", "VWAP trend pullback", "Initial-balance breakout", "Value-area 80% rule"]
    for name in [o for o in order if o in set(df["strategy"])]:
        g = df[df["strategy"] == name]
        pnl = g["pnl"].to_numpy()
        wins = pnl[pnl > 0]; losses = pnl[pnl <= 0]
        daily_pnl = g.groupby("date")["pnl"].sum()
        eq = np.cumsum(pnl)
        dd = eq - np.maximum.accumulate(np.concatenate([[0], eq]))[1:]
        strategies.append({"name": name, "trades": int(len(g)), "win_rate": float((pnl > 0).mean()), "avg_points": float(g["points"].mean()),
                           "total_pnl": float(pnl.sum()), "profit_factor": float(wins.sum() / -losses.sum()) if losses.sum() < 0 else None,
                           "sharpe": float(daily_pnl.mean() / daily_pnl.std() * np.sqrt(252)) if daily_pnl.std() > 0 else None,
                           "max_dd": float(dd.min()), "equity": _f(eq, 0), "pnl_hist": _f(pnl, 0)})
    ex = pd.DataFrame(exec_rows)
    exec_summary = [{"algo": a, "mean_vs_arrival_bps": float(g["vs_arrival_bps"].mean()), "sd_vs_arrival_bps": float(g["vs_arrival_bps"].std()),
                     "mean_vs_vwap_bps": float(g["vs_vwap_bps"].mean()), "values": _f(g["vs_vwap_bps"], 3)} for a, g in ex.groupby("algo", sort=False)]
    return {"strategies": strategies, "trades": df.round(3).to_dict("records")[-300:], "execution": exec_summary,
            "sessions": [{"date": s["date"], "kind": s["kind"]} for s in sessions], "avg_volume_curve": _f(avg_curve * 100, 4)}


def session_detail(sim: ESSim, i: int) -> dict:
    with sim.lock:
        sessions = list(sim.sessions)
    s = sessions[i]
    vw, sd = H.vwap_bands(s["high"], s["low"], s["close"], s["volume"])
    prev = H.value_area(*H.session_profile([sessions[i - 1]], 1.0)) if i > 0 else None
    prices, vol = H.session_profile([s], 1.0)
    return {"date": s["date"], "kind": s["kind"], "time": [t.strftime("%H:%M") for t in s["time"]],
            "open": _f(s["open"], 2), "high": _f(s["high"], 2), "low": _f(s["low"], 2), "close": _f(s["close"], 2),
            "volume": s["volume"].tolist(), "vwap": _f(vw, 2), "sd": _f(sd, 3), "prior_va": prev,
            "ib": [float(s["high"][:60].max()), float(s["low"][:60].min())],
            "profile": {"prices": _f(prices, 2), "volume": _f(vol, 0), **H.value_area(prices, vol)}}


# =========================================================================== volume profile page
def profile_view(sim: ESSim, scope: str = "today", bin_size: float | None = None) -> dict:
    with sim.lock:
        bars = sim.session_bars()
        sessions = list(sim.sessions)
        vap = {float(sim.px(i)): v for i, v in sim.vap.items()}
        q = sim.quote()
    live = {"time": pd.to_datetime([f"{q['date']} {b['time']}" for b in bars]), "open": np.array([b["open"] for b in bars]),
            "high": np.array([b["high"] for b in bars]), "low": np.array([b["low"] for b in bars]),
            "close": np.array([b["close"] for b in bars]), "volume": np.array([b["volume"] for b in bars])}
    n_prev = {"today": 0, "5d": 4, "20d": 19}.get(scope, 0)
    use = sessions[-n_prev:] + [live] if n_prev else [live]
    bin_size = bin_size or (0.25 if scope == "today" else 1.0 if scope == "5d" else 2.0)
    if scope == "today" and vap:
        ps = np.array(sorted(vap)); vol = np.array([sum(vap[p]) for p in ps])
        buy = np.array([vap[p][1] for p in ps]); sell = np.array([vap[p][0] for p in ps])
        prices = ps
    else:
        prices, vol = H.session_profile(use, bin_size)
        buy = sell = None
    va = H.value_area(prices, vol)
    # HVN / LVN: local extrema of a smoothed profile
    k = max(3, int(len(vol) / 40))
    sm = np.convolve(vol, np.ones(k) / k, mode="same")
    peaks = [i for i in range(1, len(sm) - 1) if sm[i] >= sm[i - 1] and sm[i] >= sm[i + 1]]
    troughs = [i for i in range(1, len(sm) - 1) if sm[i] <= sm[i - 1] and sm[i] <= sm[i + 1]]
    hvn = sorted(peaks, key=lambda i: -sm[i])[:4]
    lvn = [i for i in sorted(troughs, key=lambda i: sm[i]) if sm[i] > 0][:4]
    w = vol / vol.sum() if vol.sum() else vol
    mean = float((prices * w).sum()); sdv = float(np.sqrt((w * (prices - mean) ** 2).sum()))
    skew = float((w * ((prices - mean) / max(sdv, 1e-9)) ** 3).sum())
    shape = "P-shape (short covering / buying)" if skew < -0.35 else "b-shape (long liquidation / selling)" if skew > 0.35 else "D-shape (balanced)"
    # candles: 1-min today; 5-min composite otherwise
    cat = {k2: np.concatenate([s[k2] for s in use]) for k2 in ("open", "high", "low", "close", "volume")}
    times = np.concatenate([np.asarray(s["time"]) for s in use])
    df = pd.DataFrame(cat, index=pd.DatetimeIndex(times))
    if scope != "today":
        df = df.resample("5min").agg({"open": "first", "high": "max", "low": "min", "close": "last", "volume": "sum"}).dropna()
    lv = live
    vw, sd = H.vwap_bands(lv["high"], lv["low"], lv["close"], lv["volume"]) if len(bars) else (np.array([]), np.array([]))
    prev_va = H.value_area(*H.session_profile([sessions[-1]], 1.0))
    return {
        "scope": scope, "bin": bin_size, "quote": q,
        "profile": {"prices": _f(prices, 2), "volume": _f(vol, 0), "buy": _f(buy, 0) if buy is not None else None,
                    "sell": _f(sell, 0) if sell is not None else None, **va,
                    "hvn": [float(prices[i]) for i in hvn], "lvn": [float(prices[i]) for i in lvn],
                    "mean": mean, "sd": sdv, "skew": skew, "shape": shape,
                    "normal_fit": _f(norm.pdf(prices, mean, max(sdv, 1e-6)) * vol.sum() * (prices[1] - prices[0] if len(prices) > 1 else 1), 1)},
        "candles": {"time": [t.strftime("%m-%d %H:%M") for t in df.index], "open": _f(df["open"], 2), "high": _f(df["high"], 2),
                    "low": _f(df["low"], 2), "close": _f(df["close"], 2), "volume": df["volume"].astype(int).tolist()},
        "vwap": {"time": [t.strftime("%m-%d %H:%M") for t in lv["time"]], "vwap": _f(vw, 2), "sd": _f(sd, 3)},
        "prev_va": prev_va,
        "volume_curve": None,
    }
