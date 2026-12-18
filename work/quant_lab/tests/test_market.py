"""ES desk: pricing identities, Breeden–Litzenberger, GARCH/HMM recovery and simulator invariants."""
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from prisms_quant.market import analytics as A  # noqa: E402
from prisms_quant.market import models as M  # noqa: E402
from prisms_quant.market.sim import ESSim  # noqa: E402


def test_put_call_parity_black76():
    F, K, T, r, v = 6000.0, np.array([5500.0, 6000.0, 6500.0]), 0.25, 0.045, 0.18
    c, p = M.black76(F, K, T, r, v), M.black76(F, K, T, r, v, call=False)
    assert np.allclose(c - p, np.exp(-r * T) * (F - K))


def test_breeden_litzenberger_recovers_lognormal():
    """Flat vol ⇒ BL density must equal the Black (lognormal) density and integrate to 1."""
    F, T, r, v = 6000.0, 30 / 365, 0.045, 0.16
    K = np.arange(3500.0, 9000.0, 0.5)
    bl = M.breeden_litzenberger(K, M.black76(F, K, T, r, v), T, r)
    ln = M.lognormal_pdf(K, F, v, T)
    inner = slice(10, -10)
    assert np.max(np.abs(bl["pdf"][inner] - ln[inner])) < 1e-6
    st = M.density_stats(K, bl["pdf"])
    assert st["mass"] == pytest.approx(1.0, abs=1e-3)
    assert st["mean"] == pytest.approx(F, rel=1e-3)       # martingale: E[F_T] = F


def test_svi_skewed_density_is_valid_and_left_skewed():
    F, T, r = 6000.0, 30 / 365, 0.045
    p = M.svi_params(0.15, T, -0.7, wing=0.11)
    K = np.arange(F * 0.4, F * 1.6, 1.0)
    bl = M.breeden_litzenberger(K, M.black76(F, K, T, r, M.svi_vol(K, F, T, p)), T, r)
    assert bl["pdf"].min() > -1e-7                         # no butterfly arbitrage
    st = M.density_stats(K, bl["pdf"])
    assert st["skew"] < -0.3 and st["mean"] == pytest.approx(F, rel=2e-3)


def test_svi_fit_recovers_smile():
    F, T = 6000.0, 45 / 365
    true = M.svi_params(0.17, T, -0.65, wing=0.11)
    K = np.linspace(5000, 6600, 60)
    fit, rmse = M.fit_svi(K, F, T, M.svi_vol(K, F, T, true))
    assert rmse < 1e-3
    assert np.allclose(M.svi_vol(K, F, T, fit), M.svi_vol(K, F, T, true), atol=2e-3)


def test_garch_recovers_parameters():
    rng = np.random.default_rng(3)
    s2, r = 1.0, []
    for _ in range(3000):
        e = rng.standard_normal() * np.sqrt(s2)
        r.append(e)
        s2 = 0.05 + 0.1 * e * e + 0.85 * s2
    g = M.garch_fit(np.array(r))
    assert g["alpha"] == pytest.approx(0.10, abs=0.04)
    assert g["beta"] == pytest.approx(0.85, abs=0.05)
    nxt = M.garch_next(g["omega"], g["alpha"], g["beta"], 1.5, 2.0)
    assert nxt == pytest.approx(g["omega"] + g["alpha"] * 2.25 + g["beta"] * 2.0)


def test_hmm_separates_vol_states():
    rng = np.random.default_rng(1)
    x = np.concatenate([rng.normal(0, 0.5, 500), rng.normal(0, 2.5, 300), rng.normal(0, 0.5, 500)])
    h = M.hmm_fit(x, 2)
    assert (h["viterbi"][520:780] == 1).mean() > 0.9


@pytest.fixture(scope="module")
def sim():
    s = ESSim(seed=5)
    s.warmup(40 * 60)
    return s


def test_book_never_crossed_and_footprint_consistent(sim):
    for _ in range(600):
        sim.step()
        assert sim.best_bid() < sim.best_ask()
    for b in sim.footprint(10)["bars"][:-1]:
        assert sum(l["bid"] + l["ask"] for l in b["levels"]) == b["volume"]
        assert sum(l["ask"] - l["bid"] for l in b["levels"]) == b["delta"]
        assert b["low"] <= b["poc"] <= b["high"]


def test_dom_and_profile_payloads(sim):
    d = sim.dom(15)
    assert len(d["ladder"]) == 31 and sum(r["is_bb"] for r in d["ladder"]) == 1
    p = A.profile_view(sim, "today")["profile"]
    assert p["val"] <= p["poc"] <= p["vah"]


def test_density_heatmap_columns_are_probabilities(sim):
    d = A.density(sim, 2, 40)
    z = np.array(d["heatmap"]["z"])
    assert z.min() >= -1e-9 and np.all(z.sum(0) <= 1 + 1e-6) and np.all(z.sum(0) > 0.8)
    assert d["stats"]["mean"] == pytest.approx(d["spot"], rel=3e-3)


def test_surface_has_put_skew_and_six_expiries(sim):
    s = A.surface(sim)
    assert len(s["term"]) == 6 and all(t["rr25"] < 0 for t in s["term"])
