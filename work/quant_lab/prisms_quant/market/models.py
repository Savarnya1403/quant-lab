"""Pricing & econometric models used by the ES desk.

* Black-76 for options on futures (+ greeks)
* SVI smile  w(k) = a + b(ρ(k−m) + √((k−m)² + s²)),  k = ln(K/F), w = σ²T
* Breeden–Litzenberger:  f(K) = e^{rT} ∂²C/∂K²   and   P(F_T ≤ K) = 1 + e^{rT} ∂C/∂K
* GARCH(1,1):  σ²_{t+1} = ω + α ε²_t + β σ²_t   (MLE)
* Gaussian hidden Markov model (Baum–Welch / Viterbi) for regimes
"""
from __future__ import annotations

import numpy as np
from scipy import optimize
from scipy.stats import norm

# =========================================================================== Black-76
def black76(F, K, T, r, vol, call=True):
    F, K, vol = np.asarray(F, float), np.asarray(K, float), np.maximum(np.asarray(vol, float), 1e-6)
    sq = vol * np.sqrt(T)
    d1 = (np.log(F / K) + 0.5 * sq**2) / sq
    d2 = d1 - sq
    df = np.exp(-r * T)
    if call:
        return df * (F * norm.cdf(d1) - K * norm.cdf(d2))
    return df * (K * norm.cdf(-d2) - F * norm.cdf(-d1))


def black76_greeks(F, K, T, r, vol):
    sq = vol * np.sqrt(T)
    d1 = (np.log(F / K) + 0.5 * sq**2) / sq
    d2 = d1 - sq
    df = np.exp(-r * T)
    pdf = norm.pdf(d1)
    c = df * (F * norm.cdf(d1) - K * norm.cdf(d2))
    p = df * (K * norm.cdf(-d2) - F * norm.cdf(-d1))
    gamma = df * pdf / (F * sq)
    vega = df * F * pdf * np.sqrt(T) / 100           # per 1 vol point
    theta_c = (-df * F * pdf * vol / (2 * np.sqrt(T)) + r * c) / 365
    theta_p = (-df * F * pdf * vol / (2 * np.sqrt(T)) + r * p) / 365
    return {"call": c, "put": p, "call_delta": df * norm.cdf(d1), "put_delta": -df * norm.cdf(-d1),
            "gamma": gamma, "vega": vega, "call_theta": theta_c, "put_theta": theta_p}


def implied_vol(price, F, K, T, r, call=True):
    """Vectorised IV by bisection (robust, 60 iterations)."""
    price, K = np.asarray(price, float), np.asarray(K, float)
    lo, hi = np.full_like(K, 1e-4), np.full_like(K, 5.0)
    for _ in range(60):
        mid = 0.5 * (lo + hi)
        too_high = black76(F, K, T, r, mid, call) > price
        hi = np.where(too_high, mid, hi)
        lo = np.where(too_high, lo, mid)
    return 0.5 * (lo + hi)


# =========================================================================== SVI
def svi_w(k, a, b, rho, m, s):
    return a + b * (rho * (k - m) + np.sqrt((k - m) ** 2 + s**2))


def svi_params(atm_vol: float, T: float, rho: float = -0.7, wing: float = 0.16, s: float | None = None) -> tuple:
    """SVI parameters with a given ATM vol and skew. ``wing`` scales the slope (b) with √T."""
    b = wing * np.sqrt(T)
    s = s if s is not None else 0.04 + 0.12 * np.sqrt(T)
    m = 0.0
    a = atm_vol**2 * T - b * (np.sqrt(m**2 + s**2) - rho * m)
    a = max(a, -b * s * np.sqrt(1 - rho**2) + 1e-6)   # keep min total variance positive
    return (a, b, rho, m, s)


def svi_vol(K, F, T, params):
    k = np.log(np.asarray(K, float) / F)
    return np.sqrt(np.maximum(svi_w(k, *params), 1e-8) / T)


def fit_svi(K, F, T, iv, weights=None):
    """Least-squares SVI fit to quoted IVs (in total-variance space)."""
    k = np.log(np.asarray(K, float) / F)
    w_mkt = np.asarray(iv) ** 2 * T
    wts = np.ones_like(k) if weights is None else np.asarray(weights)
    atm = float(np.interp(0, k, w_mkt))
    x0 = [atm * 0.5, 0.1 * np.sqrt(T) + 0.01, -0.5, 0.0, 0.1]
    lb = [-1.0, 1e-4, -0.999, -1.0, 1e-3]
    ub = [2.0, 5.0, 0.999, 1.0, 2.0]

    def resid(p):
        return (svi_w(k, *p) - w_mkt) * wts

    res = optimize.least_squares(resid, x0, bounds=(lb, ub), max_nfev=400)
    return tuple(res.x), float(np.sqrt(np.mean(((svi_w(k, *res.x) - w_mkt) / (2 * np.sqrt(w_mkt * T))) ** 2)))


# =========================================================================== Breeden–Litzenberger
def breeden_litzenberger(K, C, T, r):
    """Density and CDF from call prices on a uniform strike grid.

    slope  = ∂C/∂K                (central differences)
    cdf    = 1 + e^{rT} ∂C/∂K     (= P(F_T ≤ K))
    pdf    = e^{rT} ∂²C/∂K²       (risk-neutral density of F_T)
    """
    K, C = np.asarray(K, float), np.asarray(C, float)
    h = K[1] - K[0]
    slope = np.gradient(C, h)
    curv = np.gradient(slope, h)
    g = np.exp(r * T)
    return {"slope": slope, "cdf": np.clip(1 + g * slope, 0, 1), "pdf": g * curv}


def density_stats(K, pdf):
    K, pdf = np.asarray(K, float), np.clip(np.asarray(pdf, float), 0, None)
    mass = np.trapezoid(pdf, K)
    p = pdf / mass if mass > 0 else pdf
    mean = np.trapezoid(K * p, K)
    var = np.trapezoid((K - mean) ** 2 * p, K)
    sd = np.sqrt(max(var, 1e-12))
    skew = np.trapezoid(((K - mean) / sd) ** 3 * p, K)
    kurt = np.trapezoid(((K - mean) / sd) ** 4 * p, K)
    cdf = np.cumsum(p) * (K[1] - K[0])
    q = {f"q{int(x * 100):02d}": float(np.interp(x, cdf, K)) for x in (0.01, 0.05, 0.25, 0.5, 0.75, 0.95, 0.99)}
    return {"mass": float(mass), "mean": float(mean), "sd": float(sd), "skew": float(skew), "kurtosis": float(kurt), **q}


def lognormal_pdf(K, F, vol, T):
    K = np.asarray(K, float)
    s = vol * np.sqrt(T)
    return np.exp(-((np.log(K / F) + 0.5 * s**2) ** 2) / (2 * s**2)) / (K * s * np.sqrt(2 * np.pi))


# =========================================================================== GARCH(1,1)
def _garch_var(r, omega, alpha, beta, s0):
    s2 = np.empty(len(r) + 1)
    s2[0] = s0
    for t in range(len(r)):
        s2[t + 1] = omega + alpha * r[t] ** 2 + beta * s2[t]
    return s2


def garch_fit(returns_pct: np.ndarray) -> dict:
    """MLE of GARCH(1,1) with constant mean on % returns. Returns params, s.e., σ² path, forecasts."""
    r_raw = np.asarray(returns_pct, float)
    mu = r_raw.mean()
    r = r_raw - mu
    s0 = r.var()

    def nll(p):
        omega, alpha, beta = p
        if omega <= 0 or alpha < 0 or beta < 0 or alpha + beta >= 0.9999:
            return 1e10
        s2 = _garch_var(r, omega, alpha, beta, s0)[:-1]
        return 0.5 * np.sum(np.log(2 * np.pi) + np.log(s2) + r**2 / s2)

    best = None
    for a0, b0 in ((0.05, 0.9), (0.1, 0.85), (0.08, 0.9), (0.15, 0.8)):
        x0 = [s0 * (1 - a0 - b0), a0, b0]
        res = optimize.minimize(nll, x0, method="Nelder-Mead", options={"xatol": 1e-8, "fatol": 1e-8, "maxiter": 4000})
        if best is None or res.fun < best.fun:
            best = res
    omega, alpha, beta = best.x
    # standard errors from a numerical Hessian
    se = [None] * 3
    try:
        h = np.array([1e-5 * max(abs(omega), 1e-4), 1e-5, 1e-5])
        H = np.zeros((3, 3))
        x = np.array(best.x)
        for i in range(3):
            for j in range(3):
                e_i, e_j = np.eye(3)[i] * h[i], np.eye(3)[j] * h[j]
                H[i, j] = (nll(x + e_i + e_j) - nll(x + e_i - e_j) - nll(x - e_i + e_j) + nll(x - e_i - e_j)) / (4 * h[i] * h[j])
        cov = np.linalg.inv(H)
        se = [float(np.sqrt(v)) if v > 0 else None for v in np.diag(cov)]
    except Exception:  # noqa: BLE001
        pass
    s2 = _garch_var(r, omega, alpha, beta, s0)
    persistence = alpha + beta
    vl = omega / (1 - persistence)
    return {"mu": float(mu), "omega": float(omega), "alpha": float(alpha), "beta": float(beta), "se": se,
            "loglik": float(-best.fun), "persistence": float(persistence), "long_run_var": float(vl),
            "half_life": float(np.log(0.5) / np.log(persistence)) if 0 < persistence < 1 else None,
            "sigma2": s2, "resid": r, "aic": float(2 * best.fun + 6), "n": len(r)}


def garch_next(omega, alpha, beta, eps_t, sigma2_t):
    return omega + alpha * eps_t**2 + beta * sigma2_t


def garch_forecast_path(omega, alpha, beta, sigma2_next, horizon=60):
    vl = omega / (1 - alpha - beta)
    h = np.arange(1, horizon + 1)
    return vl + (alpha + beta) ** (h - 1) * (sigma2_next - vl)


def acf(x, lags=30):
    x = np.asarray(x, float) - np.mean(x)
    d = np.dot(x, x)
    return [float(np.dot(x[:-k], x[k:]) / d) for k in range(1, lags + 1)]


# =========================================================================== Gaussian HMM
def hmm_fit(x: np.ndarray, n_states: int = 3, iters: int = 150, seed: int = 0) -> dict:
    """Baum–Welch for a univariate Gaussian HMM; states ordered by volatility (0 = calmest)."""
    x = np.asarray(x, float)
    T = len(x)
    qs = np.quantile(np.abs(x - x.mean()), np.linspace(0.2, 0.9, n_states))
    mu = np.full(n_states, x.mean())
    sd = np.maximum(qs * 1.25, 1e-4)
    A = np.full((n_states, n_states), 0.05 / (n_states - 1))
    np.fill_diagonal(A, 0.95)
    pi = np.full(n_states, 1 / n_states)
    ll_prev = -np.inf
    for _ in range(iters):
        B = norm.pdf(x[:, None], mu, sd) + 1e-300
        alpha = np.zeros((T, n_states)); c = np.zeros(T)
        alpha[0] = pi * B[0]; c[0] = alpha[0].sum(); alpha[0] /= c[0]
        for t in range(1, T):
            alpha[t] = (alpha[t - 1] @ A) * B[t]
            c[t] = alpha[t].sum(); alpha[t] /= c[t]
        beta = np.ones((T, n_states))
        for t in range(T - 2, -1, -1):
            beta[t] = (A @ (B[t + 1] * beta[t + 1])) / c[t + 1]
        gamma = alpha * beta
        gamma /= gamma.sum(1, keepdims=True)
        xi = np.zeros((n_states, n_states))
        for t in range(T - 1):
            m = alpha[t][:, None] * A * (B[t + 1] * beta[t + 1])[None, :] / c[t + 1]
            xi += m
        A = xi / xi.sum(1, keepdims=True)
        pi = gamma[0]
        w = gamma.sum(0)
        mu = (gamma * x[:, None]).sum(0) / w
        sd = np.sqrt((gamma * (x[:, None] - mu) ** 2).sum(0) / w) + 1e-6
        ll = np.log(c).sum()
        if abs(ll - ll_prev) < 1e-6:
            break
        ll_prev = ll
    order = np.argsort(sd)
    mu, sd, gamma = mu[order], sd[order], gamma[:, order]
    A = A[np.ix_(order, order)]
    # Viterbi
    B = norm.pdf(x[:, None], mu, sd) + 1e-300
    logA = np.log(A + 1e-300)
    delta = np.log(pi[order] + 1e-300) + np.log(B[0])
    psi = np.zeros((T, n_states), int)
    for t in range(1, T):
        tmp = delta[:, None] + logA
        psi[t] = tmp.argmax(0)
        delta = tmp.max(0) + np.log(B[t])
    path = np.zeros(T, int)
    path[-1] = delta.argmax()
    for t in range(T - 2, -1, -1):
        path[t] = psi[t + 1][path[t + 1]]
    return {"mu": mu, "sd": sd, "A": A, "gamma": gamma, "viterbi": path, "loglik": float(ll_prev)}
