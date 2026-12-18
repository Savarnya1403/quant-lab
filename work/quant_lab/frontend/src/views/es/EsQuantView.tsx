import { useState } from "react";
import Plot from "../../components/Plot";
import { Badge, Panel, Spinner, Table } from "../../components/ui";
import { baseLayout, C } from "../../lib/chart";
import { money, num, pct } from "../../lib/fmt";
import { useResource } from "../../lib/hooks";
import { ES_GREEN, ES_RED, EsHeader, Formula, SubTabs, useTab } from "./common";

const TABS = [
  { id: "garch", label: "Volatility Clustering · GARCH", hint: "σ²ₜ₊₁ = ω + αε²ₜ + βσ²ₜ" },
  { id: "regimes", label: "Market Regimes", hint: "Hidden Markov model on ES returns" },
  { id: "arb", label: "Statistical & Exchange Arbitrage", hint: "Cross-venue, latency and pairs trading" },
  { id: "vwap", label: "VWAP & Volume-Profile Strategies", hint: "Intraday strategies and execution algos" },
] as const;
type Tab = (typeof TABS)[number]["id"];
const STATE_COLORS = ["#26a69a", "#f0a030", "#e53935"];

export default function EsQuantView() {
  const [tab, setTab] = useTab<Tab>("garch", TABS.map((t) => t.id));
  return (
    <div className="ql-view ql-view--tabs">
      <EsHeader title="ES Quant" sub="Volatility, regimes, arbitrage and intraday strategies on the simulated ES market" />
      <SubTabs tabs={TABS as any} value={tab} onChange={setTab} />
      <div className="ql-esbody">
        {tab === "garch" && <Garch />}
        {tab === "regimes" && <Regimes />}
        {tab === "arb" && <Arb />}
        {tab === "vwap" && <Vwap />}
      </div>
    </div>
  );
}

/* ====================================================================== GARCH */
function Garch() {
  const { data: g } = useResource<any>("es/garch", 2000);
  if (!g) return <Spinner label="Fitting GARCH(1,1) by maximum likelihood…" />;
  const p = g.params, L = g.live, se = g.se || [];
  const s = g.series;
  const up = s.sigma.map((v: number) => 2 * v), dn = s.sigma.map((v: number) => -2 * v);
  const lags = g.acf.ret.map((_: any, i: number) => i + 1);
  return (
    <div className="ql-esgrid ql-esgrid--garch">
      <Panel title="Tomorrow's variance forecast — live" className="span-2">
        <Formula>
          <div className="ql-formula__big">σ²<sub>t+1</sub> = ω + α·ε²<sub>t</sub> + β·σ²<sub>t</sub></div>
          <div className="ql-formula__nums">
            = {num(p.omega, 4)} + {num(p.alpha, 4)} × ({num(L.eps_t, 3)})² + {num(p.beta, 4)} × {num(L.sigma2_t, 4)}
          </div>
          <div className="ql-formula__nums">
            = {num(L.terms.omega, 4)} + {num(L.terms.alpha_eps2, 4)} + {num(L.terms.beta_sigma2, 4)} = <b>{num(L.sigma2_next, 4)}</b> %²
            &nbsp;→ σ<sub>t+1</sub> = <b>{num(L.sigma_next, 3)}%</b> daily = <b>{pct(L.sigma_next_ann / 100, 1)}</b> annualised
          </div>
          <div className="ql-formula__note">
            ε<sub>t</sub> = today's return so far minus μ ({num(L.eps_t, 3)}%: ES {L.price.toFixed(2)} vs prior close {L.prev_close.toFixed(2)}, {L.time}) — updates every tick.
            Long-run vol √(ω/(1−α−β)·252) = {pct(g.long_run_vol_ann / 100, 1)}; shocks decay with half-life {num(p.half_life, 1)} days (α+β = {num(p.persistence, 4)}).
          </div>
        </Formula>
      </Panel>
      <Panel title="MLE estimates">
        <table className="ql-stattable">
          <thead><tr><th>Param</th><th>Estimate</th><th>Std. err</th></tr></thead>
          <tbody>
            <tr><td>μ (mean, %)</td><td>{num(p.mu, 4)}</td><td /></tr>
            <tr><td>ω</td><td>{num(p.omega, 5)}</td><td className="ql-muted">{num(se[0], 5)}</td></tr>
            <tr><td>α (ARCH — reaction)</td><td>{num(p.alpha, 4)}</td><td className="ql-muted">{num(se[1], 4)}</td></tr>
            <tr><td>β (GARCH — memory)</td><td>{num(p.beta, 4)}</td><td className="ql-muted">{num(se[2], 4)}</td></tr>
            <tr><td>α + β persistence</td><td>{num(p.persistence, 4)}</td><td /></tr>
            <tr><td>Log-likelihood</td><td>{num(p.loglik, 1)}</td><td /></tr>
            <tr><td>AIC</td><td>{num(p.aic, 1)}</td><td /></tr>
            <tr><td>Observations</td><td>{p.n}</td><td /></tr>
          </tbody>
        </table>
        <div className="ql-formsec">Diagnostics</div>
        <div className="ql-fact"><span>Corr(fitted σ, true simulator σ)</span><b>{num(g.diagnostics.corr_with_true_sigma, 3)}</b></div>
        <div className="ql-fact"><span>|ε| &gt; 2σ breaches (≈4.6% if normal)</span><b>{pct(g.diagnostics.breach_2sigma, 1)}</b></div>
        <div className="ql-fact"><span>Mincer–Zarnowitz slope (ideal 1)</span><b>{num(g.diagnostics.mz_slope, 2)}</b></div>
        <div className="ql-fact"><span>Kurtosis raw → standardised</span><b>{num(g.diagnostics.kurtosis_raw, 2)} → {num(g.diagnostics.kurtosis_resid, 2)}</b></div>
      </Panel>

      <Panel title="Daily returns with ±2σ GARCH bands — clustering is visible as bursts" className="span-2">
        <div className="ql-chartbox" style={{ height: 250 }}>
          <Plot data={[
            { type: "scatter", mode: "lines", x: s.dates, y: up, line: { color: "rgba(229,57,53,0.5)", width: 1 }, name: "+2σ" },
            { type: "scatter", mode: "lines", x: s.dates, y: dn, line: { color: "rgba(229,57,53,0.5)", width: 1 }, name: "−2σ", fill: "tonexty", fillcolor: "rgba(229,57,53,0.06)" },
            { type: "bar", x: s.dates, y: s.ret, marker: { color: s.ret.map((r: number) => (r >= 0 ? ES_GREEN : ES_RED)) }, name: "Return %" },
          ]} layout={baseLayout({ showlegend: true, margin: { t: 26 }, bargap: 0, yaxis: { ticksuffix: "%" }, uirevision: "gr" })} />
        </div>
      </Panel>
      <Panel title="Conditional volatility vs truth">
        <div className="ql-chartbox" style={{ height: 250 }}>
          <Plot data={[
            { type: "scatter", mode: "lines", x: s.dates, y: s.abs_ret, name: "|return|", line: { color: "#ddd", width: 1 } },
            { type: "scatter", mode: "lines", x: s.dates, y: s.true_sigma, name: "True σ (sim)", line: { color: "#999", width: 1.2, dash: "dot" } },
            { type: "scatter", mode: "lines", x: s.dates, y: s.sigma, name: "GARCH σ", line: { color: C.strategy, width: 1.8 } },
          ]} layout={baseLayout({ showlegend: true, margin: { t: 26 }, yaxis: { ticksuffix: "%" }, uirevision: "gs" })} />
        </div>
      </Panel>

      <Panel title="Autocorrelation: returns vs squared returns (volatility clustering)">
        <div className="ql-chartbox" style={{ height: 220 }}>
          <Plot data={[
            { type: "bar", x: lags, y: g.acf.ret, name: "ACF r", marker: { color: "#bbb" } },
            { type: "bar", x: lags, y: g.acf.sq, name: "ACF r²", marker: { color: C.strategy } },
          ]} layout={baseLayout({ showlegend: true, barmode: "group", margin: { t: 26 }, hovermode: "x", xaxis: { title: { text: "lag (days)", font: { size: 10 } } },
            shapes: [g.acf.band, -g.acf.band].map((b: number) => ({ type: "line", xref: "paper", x0: 0, x1: 1, y0: b, y1: b, line: { color: "#e53935", dash: "dot", width: 1 } })) })} />
        </div>
      </Panel>
      <Panel title="News-impact curve: σ²ₜ₊₁ as a function of today's shock ε">
        <div className="ql-chartbox" style={{ height: 220 }}>
          <Plot data={[
            { type: "scatter", mode: "lines", x: g.news_impact.eps, y: g.news_impact.sigma2, line: { color: "#8e7cc3", width: 2 }, name: "σ²ₜ₊₁" },
            { type: "scatter", mode: "markers", x: [L.eps_t], y: [L.sigma2_next], marker: { size: 10, color: "#e53935" }, name: "today" },
          ]} layout={baseLayout({ showlegend: true, margin: { t: 26 }, hovermode: "closest", xaxis: { title: { text: "ε (%)", font: { size: 10 } } }, yaxis: { title: { text: "%²", font: { size: 10 } } }, uirevision: "nic" })} />
        </div>
      </Panel>
      <Panel title="Forecast term structure — mean reversion to long-run vol">
        <div className="ql-chartbox" style={{ height: 220 }}>
          <Plot data={[{ type: "scatter", mode: "lines", x: g.forecast.h, y: g.forecast.sigma_ann, line: { color: C.strategy, width: 2 }, name: "σ forecast (ann.)" }]}
            layout={baseLayout({ margin: { t: 10 }, xaxis: { title: { text: "days ahead", font: { size: 10 } } }, yaxis: { ticksuffix: "%" }, uirevision: "fc",
              shapes: [{ type: "line", xref: "paper", x0: 0, x1: 1, y0: g.long_run_vol_ann, y1: g.long_run_vol_ann, line: { color: "#999", dash: "dash" } }],
              annotations: [{ xref: "paper", x: 1, y: g.long_run_vol_ann, text: "long-run", showarrow: false, xanchor: "right", yanchor: "bottom", font: { size: 9, color: "#888" } }] })} />
        </div>
      </Panel>
      <Panel title="Standardised residuals z = ε/σ — histogram vs normal bell curve">
        <div className="ql-chartbox" style={{ height: 220 }}>
          <Plot data={[
            { type: "bar", x: g.resid_hist.x, y: g.resid_hist.density, name: "z histogram", marker: { color: "rgba(61,123,224,0.45)" } },
            { type: "scatter", mode: "lines", x: g.resid_hist.x, y: g.resid_hist.normal, name: "N(0,1)", line: { color: "#e53935", width: 2 } },
          ]} layout={baseLayout({ showlegend: true, margin: { t: 26 }, bargap: 0.02, hovermode: "x" })} />
        </div>
      </Panel>
      <Panel title="Q–Q plot vs normal (tails)">
        <div className="ql-chartbox" style={{ height: 220 }}>
          <Plot data={[
            { type: "scatter", mode: "lines", x: [-3, 3], y: [-3, 3], line: { color: "#bbb", dash: "dot" }, name: "normal" },
            { type: "scatter", mode: "markers", x: g.qq.theoretical, y: g.qq.sample, marker: { size: 4, color: C.strategy }, name: "z" },
          ]} layout={baseLayout({ showlegend: false, margin: { t: 10 }, hovermode: "closest", xaxis: { title: { text: "normal quantile", font: { size: 10 } } } })} />
        </div>
      </Panel>
    </div>
  );
}

/* ====================================================================== REGIMES */
function Regimes() {
  const { data: r } = useResource<any>("es/regimes", 3000);
  if (!r) return <Spinner label="Running Baum–Welch…" />;
  const s = r.series;
  const segs = [0, 1, 2].map((k) => ({
    type: "scatter", mode: "lines", x: s.dates, y: s.close.map((c: number, i: number) => (s.state[i] === k || s.state[i + 1] === k ? c : null)),
    name: r.states[k].name, line: { color: STATE_COLORS[k], width: 1.8 }, connectgaps: false,
  }));
  return (
    <div className="ql-esgrid ql-esgrid--reg">
      <Panel title="ES coloured by most likely regime (Viterbi path, 3-state Gaussian HMM)" className="span-2">
        <div className="ql-chartbox" style={{ height: 270 }}>
          <Plot data={segs} layout={baseLayout({ showlegend: true, margin: { t: 26 }, yaxis: { tickformat: ",.0f" }, uirevision: "rg" })} />
        </div>
        <div className="ql-chartbox" style={{ height: 130 }}>
          <Plot data={[0, 1, 2].map((k) => ({ type: "scatter", mode: "lines", x: s.dates, y: s.probs[k], stackgroup: "p", name: r.states[k].name, line: { width: 0 }, fillcolor: STATE_COLORS[k] }))}
            layout={baseLayout({ margin: { t: 4, b: 24 }, yaxis: { range: [0, 1], tickformat: ".0%" }, uirevision: "rp" })} />
        </div>
      </Panel>
      <div className="ql-sheet">
        <Panel title="Now">
          <div className="ql-regnow">
            {r.states.map((st: any, k: number) => (
              <div key={k} className={k === r.current.state ? "is-on" : ""}>
                <i style={{ background: STATE_COLORS[k] }} /><b>{st.name}</b>
                <span>today {pct(r.current.probs[k], 0)}</span><span>tomorrow {pct(r.current.next[k], 0)}</span>
              </div>
            ))}
          </div>
          <div className="ql-formsec">Live intraday (simulator)</div>
          <div className="ql-fact"><span>True live regime</span><b>{r.live.regime}</b></div>
          {r.live.features && <>
            <div className="ql-fact"><span>30-min realised vol (ann.)</span><b>{pct(r.live.features.realized_vol_ann, 1)}</b></div>
            <div className="ql-fact"><span>Efficiency ratio (trend strength)</span><b>{num(r.live.features.efficiency_ratio, 2)}</b></div>
            <div className="ql-fact"><span>Rule-based classification</span><b>{r.live.features.classified}</b></div>
          </>}
        </Panel>
        <Panel title="Transition matrix P(next | today)">
          <div className="ql-chartbox" style={{ height: 180 }}>
            <Plot data={[{ type: "heatmap", z: r.transition, x: r.states.map((x: any) => x.name), y: r.states.map((x: any) => x.name), colorscale: "Blues", reversescale: true, zmin: 0, zmax: 1, showscale: false,
              text: r.transition.map((row: number[]) => row.map((v) => (v * 100).toFixed(1) + "%")), texttemplate: "%{text}", textfont: { size: 11 } }]}
              layout={baseLayout({ margin: { l: 70, t: 6, b: 30 }, hovermode: "closest", yaxis: { autorange: "reversed", gridcolor: "rgba(0,0,0,0)" } })} />
          </div>
        </Panel>
      </div>
      <Panel title="Regime statistics">
        <Table dense rows={r.states} cols={[
          { key: "name", label: "Regime", render: (x: any) => <><i className="ql-dot" style={{ background: STATE_COLORS[x.state] }} /> {x.name}</> },
          { key: "mean_ann", label: "Ann. return", align: "right", render: (x: any) => <span className={x.mean_ann >= 0 ? "pos" : "neg"}>{pct(x.mean_ann, 1)}</span> },
          { key: "vol_ann", label: "Ann. vol", align: "right", render: (x: any) => pct(x.vol_ann, 1) },
          { key: "freq", label: "Time in regime", align: "right", render: (x: any) => pct(x.freq, 0) },
          { key: "duration", label: "Avg duration", align: "right", render: (x: any) => `${num(x.duration, 1)} d` },
        ]} />
        {r.confusion && <>
          <div className="ql-formsec">Recovered vs true simulator regimes (accuracy {pct(r.accuracy_vs_truth, 0)})</div>
          <table className="ql-conf">
            <thead><tr><th>true ↓ / HMM →</th>{r.states.map((x: any) => <th key={x.name}>{x.name}</th>)}</tr></thead>
            <tbody>{r.confusion.map((row: number[], i: number) => <tr key={i}><td>{r.true_names[i]}</td>{row.map((v, j) => <td key={j} className={i === j ? "diag" : ""}>{v}</td>)}</tr>)}</tbody>
          </table>
        </>}
      </Panel>
      <Panel title="Return distribution = mixture of regime bell curves">
        <div className="ql-chartbox" style={{ height: 260 }}>
          <Plot data={[
            { type: "bar", x: r.dist.hist_x, y: r.dist.hist, name: "daily returns", marker: { color: "rgba(150,150,150,0.35)" } },
            ...r.states.map((st: any, k: number) => ({ type: "scatter", mode: "lines", x: r.dist.x, y: r.dist.pdfs[k], name: `${st.name} N(${num(st.mu, 2)}, ${num(st.sd, 2)}²)`, line: { color: STATE_COLORS[k], width: 2 } })),
            { type: "scatter", mode: "lines", x: r.dist.x, y: r.dist.x.map((_: any, i: number) => r.dist.pdfs[0][i] + r.dist.pdfs[1][i] + r.dist.pdfs[2][i]), name: "mixture", line: { color: "#222", width: 1.2, dash: "dot" } },
          ]} layout={baseLayout({ showlegend: true, margin: { t: 40 }, bargap: 0, xaxis: { range: [-4, 4], ticksuffix: "%" }, hovermode: "x" })} />
        </div>
      </Panel>
    </div>
  );
}

/* ====================================================================== ARBITRAGE */
function Arb() {
  const { data: a } = useResource<any>("es/arb", 1000);
  if (!a) return <Spinner label="Loading venues…" />;
  const L = a.live, P = a.pairs, B = a.basis;
  const lv = L.lag_view;
  const nb = L.nbbo;
  return (
    <div className="ql-esgrid ql-esgrid--arb">
      <Panel title="Exchange arbitrage — SPY quoted on 4 venues with different quote latency" tools={L.crossed ? <Badge kind="bad">CROSSED MARKET</Badge> : <Badge kind="good">NBBO normal</Badge>}>
        <Table dense rows={L.venues} rowKey={(v: any) => v.venue} cols={[
          { key: "venue", label: "Venue" }, { key: "lag_ms", label: "Quote latency", align: "right", render: (v: any) => `${v.lag_ms} ms` },
          { key: "bid_size", label: "Bid size", align: "right" },
          { key: "bid", label: "Bid", align: "right", render: (v: any) => <b className={nb.bid?.venue === v.venue ? "pos" : ""}>{v.bid.toFixed(2)}</b> },
          { key: "ask", label: "Ask", align: "right", render: (v: any) => <b className={nb.ask?.venue === v.venue ? "neg" : ""}>{v.ask.toFixed(2)}</b> },
          { key: "ask_size", label: "Ask size", align: "right" },
        ]} />
        <div className="ql-chartbox" style={{ height: 200 }}>
          <Plot data={[
            { type: "scatter", mode: "lines", x: lv.t, y: lv.fair, name: "fair (ES/10)", line: { color: "#222", width: 2 } },
            ...lv.venues.slice(1).map((v: any, i: number) => ({ type: "scatter", mode: "lines", x: lv.t, y: v.seen, name: `${v.venue} (−${v.lag} ms)`, line: { width: 1, color: ["#f0a030", "#8e7cc3", "#e53935"][i] } })),
          ]} layout={baseLayout({ showlegend: true, margin: { t: 26 }, xaxis: { title: { text: "seconds (sim)", font: { size: 10 } } }, yaxis: { tickformat: ".2f" }, uirevision: "lag" })} />
        </div>
        <div className="ql-doc">Venues update quotes with different latencies. When ES jumps, a slow venue's stale bid can briefly sit above a fast venue's fresh ask; buying on one and selling on the other locks the edge — only counted if it beats 0.3¢/share taker fees on both legs. Crosses are rare and short-lived; most of the time the NBBO is normal.</div>
      </Panel>
      <Panel title={`Detected opportunities · cumulative net ${money(L.pnl)}`} body="ql-nopad">
        <Table dense maxHeight={420} rows={L.events} cols={[
          { key: "time", label: "Time" }, { key: "kind", label: "Type" },
          { key: "buy", label: "Buy @", render: (e: any) => `${e.buy} ${e.buy_px.toFixed(2)}` },
          { key: "sell", label: "Sell @", render: (e: any) => `${e.sell} ${e.sell_px.toFixed(2)}` },
          { key: "edge_c", label: "Edge ¢", align: "right" }, { key: "shares", label: "Qty", align: "right" },
          { key: "net", label: "Net $", align: "right", render: (e: any) => <span className={e.net > 0 ? "pos" : "neg"}>{e.net.toFixed(2)}</span> },
        ]} />
      </Panel>

      <Panel title="Statistical arbitrage — ES / NQ cointegration pairs trade (Engle–Granger)" className="span-2">
        <div className="ql-statrow">
          <div><span>Hedge ratio β (log NQ on log ES)</span><b>{num(P.beta, 3)}</b></div>
          <div><span>ADF t-stat on spread</span><b className={P.cointegrated ? "pos" : "neg"}>{num(P.adf_t, 2)} {P.cointegrated ? "< −3.37 ✓ cointegrated" : "not cointegrated"}</b></div>
          <div><span>Mean-reversion half-life</span><b>{num(P.half_life, 1)} days</b></div>
          <div><span>Out-of-sample Sharpe (after {P.formation_end})</span><b>{num(P.sharpe_oos, 2)}</b></div>
          <div><span>Total P&L on $1M gross</span><b className={P.total_pnl >= 0 ? "pos" : "neg"}>{money(P.total_pnl)}</b></div>
          <div><span>Round trips</span><b>{P.trades}</b></div>
        </div>
        <div className="ql-sheet__row">
          <div className="ql-chartbox" style={{ height: 230, flex: 2 }}>
            <Plot data={[
              { type: "scatter", mode: "lines", x: P.dates, y: P.z, name: "spread z-score", line: { color: C.strategy, width: 1.3 } },
              { type: "scatter", mode: "markers", x: P.markers.map((m: any) => m.date), y: P.markers.map((m: any) => m.z), text: P.markers.map((m: any) => m.kind),
                marker: { size: 8, color: P.markers.map((m: any) => (m.kind === "exit" ? "#999" : m.kind === "stop" ? "#000" : m.kind.startsWith("long") ? ES_GREEN : ES_RED)), symbol: P.markers.map((m: any) => (m.kind === "exit" ? "circle-open" : "diamond")) },
                name: "entries / exits", hovertemplate: "%{x}: %{text} (z %{y:.2f})<extra></extra>" },
            ]} layout={baseLayout({ showlegend: true, margin: { t: 26 }, uirevision: "z",
              shapes: [2, -2, 0.5, -0.5].map((v) => ({ type: "line", xref: "paper", x0: 0, x1: 1, y0: v, y1: v, line: { color: Math.abs(v) === 2 ? "#e53935" : "#bbb", dash: "dot", width: 1 } })) })} />
          </div>
          <div className="ql-chartbox" style={{ height: 230, flex: 1 }}>
            <Plot data={[
              { type: "scatter", mode: "markers", x: P.scatter.x, y: P.scatter.y, marker: { size: 3, color: "rgba(61,123,224,0.5)" }, name: "daily" },
              { type: "scatter", mode: "lines", x: [Math.min(...P.scatter.x), Math.max(...P.scatter.x)], y: [Math.min(...P.scatter.x), Math.max(...P.scatter.x)].map((x) => P.alpha + P.beta * x), line: { color: "#e53935" }, name: `β = ${num(P.beta, 2)}` },
            ]} layout={baseLayout({ showlegend: true, margin: { t: 26 }, hovermode: "closest", xaxis: { title: { text: "log ES", font: { size: 10 } } }, yaxis: { title: { text: "log NQ", font: { size: 10 } } } })} />
          </div>
        </div>
        <div className="ql-sheet__row">
          <div className="ql-chartbox" style={{ height: 190, flex: 1 }}>
            <Plot data={[
              { type: "scatter", mode: "lines", x: P.dates, y: P.es_norm, name: "ES (rebased)", line: { color: "#222", width: 1.2 } },
              { type: "scatter", mode: "lines", x: P.dates, y: P.nq_norm, name: "NQ (rebased)", line: { color: "#8e7cc3", width: 1.2 } },
            ]} layout={baseLayout({ showlegend: true, margin: { t: 26 } })} />
          </div>
          <div className="ql-chartbox" style={{ height: 190, flex: 1 }}>
            <Plot data={[{ type: "scatter", mode: "lines", x: P.dates, y: P.equity, fill: "tozeroy", line: { color: C.green, width: 1.5 }, fillcolor: "rgba(76,175,80,0.1)", name: "pairs P&L" }]}
              layout={baseLayout({ margin: { t: 10 }, yaxis: { tickprefix: "$", tickformat: "~s" } })} />
          </div>
        </div>
      </Panel>
      <Panel title="Cash–futures basis: SPY vs fair value from ES (carry-adjusted)" className="span-2">
        <div className="ql-chartbox" style={{ height: 200 }}>
          <Plot data={[{ type: "bar", x: B.dates, y: B.mispricing_c, marker: { color: B.z.map((z: number) => (Math.abs(z) > 2 ? "#e53935" : "rgba(61,123,224,0.5)")) }, name: "SPY − fair (¢)" }]}
            layout={baseLayout({ margin: { t: 10 }, bargap: 0, yaxis: { ticksuffix: "¢" },
              shapes: [2, -2].map((k) => ({ type: "line", xref: "paper", x0: 0, x1: 1, y0: B.mean_c + k * B.sd_c, y1: B.mean_c + k * B.sd_c, line: { color: "#e53935", dash: "dot", width: 1 } })) })} />
        </div>
        <div className="ql-doc">Fair SPY = ES/10 · e<sup>−(r−q)·τ</sup>; red bars are &gt;2σ dislocations where index arbitrageurs would buy the cheap leg and sell the rich one.</div>
      </Panel>
    </div>
  );
}

/* ====================================================================== VWAP STRATEGIES */
function Vwap() {
  const { data: v } = useResource<any>("es/vwap");
  const [si, setSi] = useState<number | null>(null);
  const idx = si ?? (v ? v.sessions.length - 1 : 0);
  const { data: sess } = useResource<any>(v ? `es/session/${idx}` : null);
  if (!v) return <Spinner label="Backtesting intraday strategies over 60 sessions…" />;
  const SC = ["#3d7be0", "#f0a030", "#4caf50", "#8e7cc3"];
  const dayTrades = v.trades.filter((t: any) => sess && t.date === sess.date);
  return (
    <div className="ql-esgrid ql-esgrid--vwap">
      <Panel title="Strategy results — 60 RTH sessions, 1 ES contract, $4.50 RT + 0.25 pt slippage per side" className="span-2">
        <Table dense rows={v.strategies} rowKey={(s: any) => s.name} cols={[
          { key: "name", label: "Strategy", render: (s: any) => <b>{s.name}</b> },
          { key: "trades", label: "Trades", align: "right" },
          { key: "win_rate", label: "Win rate", align: "right", render: (s: any) => pct(s.win_rate, 0) },
          { key: "avg_points", label: "Avg pts", align: "right", render: (s: any) => num(s.avg_points, 2) },
          { key: "profit_factor", label: "Profit factor", align: "right", render: (s: any) => num(s.profit_factor, 2) },
          { key: "sharpe", label: "Sharpe", align: "right", render: (s: any) => num(s.sharpe, 2) },
          { key: "max_dd", label: "Max DD", align: "right", render: (s: any) => money(s.max_dd) },
          { key: "total_pnl", label: "Net P&L", align: "right", render: (s: any) => <b className={s.total_pnl >= 0 ? "pos" : "neg"}>{money(s.total_pnl)}</b> },
        ]} />
      </Panel>
      <Panel title="Equity by strategy (trade sequence)">
        <div className="ql-chartbox" style={{ height: 250 }}>
          <Plot data={v.strategies.map((s: any, i: number) => ({ type: "scatter", mode: "lines", y: s.equity, name: s.name, line: { color: SC[i % 4], width: 1.6 } }))}
            layout={baseLayout({ showlegend: true, margin: { t: 40 }, yaxis: { tickprefix: "$", tickformat: "~s" }, xaxis: { title: { text: "trade #", font: { size: 10 } } } })} />
        </div>
      </Panel>
      <Panel title="Trade P&L distribution">
        <div className="ql-chartbox" style={{ height: 250 }}>
          <Plot data={v.strategies.map((s: any, i: number) => ({ type: "box", y: s.pnl_hist, name: s.name.split(" ").slice(0, 2).join(" "), marker: { color: SC[i % 4] }, boxmean: true }))}
            layout={baseLayout({ margin: { t: 10 }, hovermode: "closest", yaxis: { tickprefix: "$" } })} />
        </div>
      </Panel>
      <Panel title={sess ? `Session ${sess.date} (${sess.kind} day) — VWAP ±1/2σ, prior value area, initial balance, trades` : "Session"} className="span-2" tools={
        <select className="ql-sel" value={idx} onChange={(e) => setSi(Number(e.target.value))}>
          {v.sessions.map((s: any, i: number) => <option key={s.date} value={i}>{s.date} · {s.kind}</option>)}
        </select>} body="ql-nopad">
        {!sess ? <Spinner /> : (
          <div className="ql-chartbox" style={{ height: 440 }}>
            <Plot data={[
              { type: "candlestick", x: sess.time, open: sess.open, high: sess.high, low: sess.low, close: sess.close, name: "ES", increasing: { line: { color: ES_GREEN, width: 1 } }, decreasing: { line: { color: ES_RED, width: 1 } } },
              { type: "scatter", mode: "lines", x: sess.time, y: sess.vwap, name: "VWAP", line: { color: "#f0a030", width: 1.8 } },
              ...[1, -1, 2, -2].map((k) => ({ type: "scatter", mode: "lines", x: sess.time, y: sess.vwap.map((w: number, i: number) => w + k * sess.sd[i]), showlegend: k === 1 || k === 2,
                name: `±${Math.abs(k)}σ`, line: { color: `rgba(240,160,48,${Math.abs(k) === 1 ? 0.6 : 0.35})`, width: 1, dash: Math.abs(k) === 1 ? "dot" : "dash" } })),
              ...dayTrades.flatMap((t: any) => {
                const i = v.strategies.findIndex((s: any) => s.name === t.strategy);
                return [{ type: "scatter", mode: "lines+markers", x: [t.entry_time, t.exit_time], y: [t.entry, t.exit], showlegend: false,
                  line: { color: SC[i % 4], width: 1.5, dash: "dot" }, marker: { size: 9, symbol: [t.side === "long" ? "triangle-up" : "triangle-down", "x"], color: SC[i % 4] },
                  hovertemplate: `${t.strategy}<br>${t.side} ${t.entry}→${t.exit}<br>${t.reason}<br>$${t.pnl.toFixed(0)}<extra></extra>` }];
              }),
              { type: "bar", orientation: "h", y: sess.profile.prices, x: sess.profile.volume, xaxis: "x2", yaxis: "y2", name: "Volume @ price", marker: { color: "rgba(61,123,224,0.45)" } },
            ]} layout={baseLayout({ showlegend: true, margin: { t: 26, l: 50 }, hovermode: "closest",
              xaxis: { domain: [0, 0.82], type: "category", nticks: 10, rangeslider: { visible: false } }, xaxis2: { domain: [0.84, 1], showticklabels: false, showgrid: false },
              yaxis: { tickformat: ".2f" }, yaxis2: { matches: "y", anchor: "x2", showticklabels: false },
              shapes: [
                ...(sess.prior_va ? [["poc", "#e53935"], ["vah", "#3d7be0"], ["val", "#3d7be0"]].map(([k, c]) => ({ type: "line", xref: "paper", x0: 0, x1: 0.82, y0: sess.prior_va[k], y1: sess.prior_va[k], line: { color: c, dash: "dash", width: 1 } })) : []),
                ...sess.ib.map((y: number) => ({ type: "line", x0: sess.time[0], x1: sess.time[59], y0: y, y1: y, line: { color: "#8e7cc3", width: 2 } })),
              ],
              annotations: sess.prior_va ? [["prior POC", "poc"], ["prior VAH", "vah"], ["prior VAL", "val"]].map(([t, k]) => ({ xref: "paper", x: 0.005, y: sess.prior_va[k], text: t, showarrow: false, xanchor: "left", yanchor: "bottom", font: { size: 9, color: "#666" } })) : [],
            })} />
          </div>
        )}
      </Panel>
      <Panel title="Execution algos — 400-lot buy: cost vs session VWAP (bps, lower is better)">
        <div className="ql-chartbox" style={{ height: 230 }}>
          <Plot data={v.execution.map((e: any, i: number) => ({ type: "box", y: e.values, name: e.algo, marker: { color: ["#3d7be0", "#4caf50", "#e53935"][i] }, boxmean: true }))}
            layout={baseLayout({ margin: { t: 10 }, hovermode: "closest", yaxis: { ticksuffix: " bp" } })} />
        </div>
        <Table dense rows={v.execution} cols={[
          { key: "algo", label: "Algo" },
          { key: "mean_vs_vwap_bps", label: "vs VWAP (bp)", align: "right", render: (e: any) => num(e.mean_vs_vwap_bps, 2) },
          { key: "mean_vs_arrival_bps", label: "vs arrival (bp)", align: "right", render: (e: any) => num(e.mean_vs_arrival_bps, 2) },
          { key: "sd_vs_arrival_bps", label: "σ vs arrival", align: "right", render: (e: any) => num(e.sd_vs_arrival_bps, 1) },
        ]} />
      </Panel>
      <Panel title="Strategy rules">
        <div className="ql-legend">
          <div><b style={{ color: SC[0] }}>VWAP 2σ reversion</b> — after 10:00, fade a rejection of the ±2σ band; target VWAP, stop at 3σ.</div>
          <div><b style={{ color: SC[1] }}>VWAP trend pullback</b> — after 10:30 with VWAP sloping, buy/sell the first pullback to VWAP; exit on a close beyond 1σ the other side.</div>
          <div><b style={{ color: SC[2] }}>Initial-balance breakout</b> — break of the first-hour range; target 1× IB extension, stop at IB midpoint.</div>
          <div><b style={{ color: SC[3] }}>Value-area 80% rule</b> — open outside yesterday's value area, two closes back inside → target the opposite side of the VA.</div>
          <div><b>VWAP execution</b> slices the parent order along the average intraday volume curve (U-shape), cutting impact vs trading it all at the open.</div>
        </div>
      </Panel>
    </div>
  );
}
