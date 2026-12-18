import { useMemo, useState } from "react";
import Plot from "../../components/Plot";
import { Badge, Panel, Spinner, Table } from "../../components/ui";
import { baseLayout, C } from "../../lib/chart";
import { num, pct } from "../../lib/fmt";
import { useResource } from "../../lib/hooks";
import { ES_GREEN, ES_RED, EsHeader, Formula, SubTabs, useTab } from "./common";

const TABS = [
  { id: "surface", label: "Volatility Surface (3D)", hint: "Live implied vol across strikes and 6 expirations" },
  { id: "density", label: "Implied Probability (Breeden–Litzenberger)", hint: "Risk-neutral density from call prices" },
] as const;
type Tab = (typeof TABS)[number]["id"];
const EXP_COLORS = ["#e53935", "#f0a030", "#4caf50", "#26a69a", "#3d7be0", "#8e7cc3"];

export default function EsOptionsView() {
  const [tab, setTab] = useTab<Tab>("surface", TABS.map((t) => t.id));
  return (
    <div className="ql-view ql-view--tabs">
      <EsHeader title="ES Options" sub="Options on ES futures (Black-76) — simulated live surface" />
      <SubTabs tabs={TABS as any} value={tab} onChange={setTab} />
      <div className="ql-esbody">{tab === "surface" ? <Surface /> : <Density />}</div>
    </div>
  );
}

/* ====================================================================== SURFACE */
function Surface() {
  const { data: d } = useResource<any>("es/surface", 1500);
  const [exp, setExp] = useState(2);
  const chain = useResource<any>(`es/chain?expiry=${exp}`, 2500).data;
  if (!d) return <Spinner label="Building surface…" />;
  return (
    <div className="ql-esgrid ql-esgrid--surface">
      <Panel title={`Implied volatility surface — ${d.expiries.length} expirations, live (spot ${d.spot.toFixed(2)})`} body="ql-nopad">
        <div className="ql-chartbox" style={{ height: 520 }}>
          <Plot data={[{
            type: "surface", x: d.moneyness, y: d.dte, z: d.iv,
            colorscale: [[0, "#30123b"], [0.1, "#4145ab"], [0.2, "#4675ed"], [0.3, "#39a2fc"], [0.4, "#1bcfd4"], [0.5, "#24eca6"], [0.6, "#61fc6c"], [0.7, "#a4fc3b"], [0.8, "#d1e834"], [0.9, "#f3c63a"], [1, "#fe9b2d"]], showscale: true, colorbar: { title: { text: "IV %", side: "right" }, thickness: 10, len: 0.7 },
            contours: { z: { show: true, usecolormap: true, project: { z: true }, width: 1 }, x: { show: true, color: "rgba(255,255,255,0.35)" } },
            hovertemplate: "moneyness %{x:.1f}%<br>%{y}D<br>IV %{z:.2f}%<extra></extra>", lighting: { ambient: 0.75, diffuse: 0.6, specular: 0.15 },
          }]} layout={baseLayout({
            margin: { l: 0, r: 0, t: 0, b: 0 }, hovermode: "closest", uirevision: "surface-cam",
            scene: { xaxis: { title: { text: "Strike / spot %" } }, yaxis: { title: { text: "Days to expiry" } }, zaxis: { title: { text: "IV %" } },
              camera: { eye: { x: -1.55, y: -1.6, z: 0.75 } }, aspectratio: { x: 1.3, y: 1.1, z: 0.7 } },
          })} />
        </div>
      </Panel>
      <div className="ql-sheet">
        <Panel title="Smile by expiry (compare all expirations)">
          <div className="ql-chartbox" style={{ height: 250 }}>
            <Plot data={d.smiles.map((s: any, i: number) => ({ type: "scatter", mode: "lines", x: s.moneyness, y: s.iv, name: `${s.dte}D ${s.expiry}`, line: { color: EXP_COLORS[i], width: 1.8 } }))}
              layout={baseLayout({ showlegend: true, margin: { t: 40 }, hovermode: "x", xaxis: { title: { text: "Strike / spot %", font: { size: 10 } } }, yaxis: { ticksuffix: "%" }, uirevision: "smile",
                shapes: [{ type: "line", x0: 100, x1: 100, yref: "paper", y0: 0, y1: 1, line: { color: "#bbb", dash: "dot" } }] })} />
          </div>
        </Panel>
        <Panel title="Term structure — ATM, 25Δ put & call">
          <div className="ql-chartbox" style={{ height: 200 }}>
            <Plot data={[
              { type: "scatter", mode: "lines+markers", x: d.term.map((t: any) => t.dte), y: d.term.map((t: any) => t.put25 * 100), name: "25Δ put", line: { color: ES_RED } },
              { type: "scatter", mode: "lines+markers", x: d.term.map((t: any) => t.dte), y: d.term.map((t: any) => t.atm * 100), name: "ATM", line: { color: "#222" } },
              { type: "scatter", mode: "lines+markers", x: d.term.map((t: any) => t.dte), y: d.term.map((t: any) => t.call25 * 100), name: "25Δ call", line: { color: ES_GREEN } },
            ]} layout={baseLayout({ showlegend: true, margin: { t: 26 }, xaxis: { title: { text: "DTE", font: { size: 10 } } }, yaxis: { ticksuffix: "%" }, uirevision: "term" })} />
          </div>
        </Panel>
      </div>
      <Panel title="Skew & expected move by expiry" className="span-2">
        <Table dense rows={d.term} cols={[
          { key: "expiry", label: "Expiry" }, { key: "dte", label: "DTE", align: "right" },
          { key: "atm", label: "ATM IV", align: "right", render: (r: any) => pct(r.atm, 2) },
          { key: "put25", label: "25Δ put", align: "right", render: (r: any) => pct(r.put25, 2) },
          { key: "call25", label: "25Δ call", align: "right", render: (r: any) => pct(r.call25, 2) },
          { key: "rr25", label: "25Δ risk reversal", align: "right", render: (r: any) => <span className="neg">{(r.rr25 * 100).toFixed(2)}</span> },
          { key: "bf25", label: "25Δ butterfly", align: "right", render: (r: any) => (r.bf25 * 100).toFixed(2) },
          { key: "straddle", label: "ATM straddle", align: "right", render: (r: any) => num(r.straddle, 2) },
          { key: "expected_move", label: "±1σ move (pts)", align: "right", render: (r: any) => `±${num(r.expected_move, 1)}` },
        ]} />
      </Panel>
      <Panel title="Option chain" tools={<ExpiryPicker expiries={d.term} value={exp} onChange={setExp} />}>
        {!chain ? <Spinner /> : (
          <Table dense maxHeight={300} rows={chain.rows} rowKey={(r: any) => r.strike} selected={chain.rows.reduce((a: any, r: any) => (Math.abs(r.strike - chain.spot) < Math.abs(a - chain.spot) ? r.strike : a), chain.rows[0]?.strike)} cols={[
            { key: "call_delta", label: "C Δ", align: "right", render: (r: any) => num(r.call_delta, 2) },
            { key: "call", label: "Call", align: "right", render: (r: any) => num(r.call, 2) },
            { key: "strike", label: "Strike", align: "right", render: (r: any) => <b>{r.strike.toFixed(0)}</b> },
            { key: "put", label: "Put", align: "right", render: (r: any) => num(r.put, 2) },
            { key: "put_delta", label: "P Δ", align: "right", render: (r: any) => num(r.put_delta, 2) },
            { key: "iv", label: "IV", align: "right", render: (r: any) => pct(r.iv, 2) },
            { key: "gamma", label: "Γ", align: "right", render: (r: any) => r.gamma.toFixed(5) },
            { key: "vega", label: "Vega", align: "right", render: (r: any) => num(r.vega, 2) },
            { key: "call_theta", label: "Θ call/day", align: "right", render: (r: any) => num(r.call_theta, 2) },
          ]} />
        )}
      </Panel>
    </div>
  );
}

function ExpiryPicker({ expiries, value, onChange }: { expiries: any[]; value: number; onChange: (i: number) => void }) {
  return (
    <div className="ql-exp">
      {expiries.map((e: any, i: number) => (
        <button key={e.expiry} className={`ql-range ${i === value ? "is-active" : ""}`} onClick={() => onChange(i)} title={e.expiry}>
          <i style={{ background: EXP_COLORS[i] }} />{e.dte}D
        </button>
      ))}
    </div>
  );
}

/* ====================================================================== BREEDEN–LITZENBERGER */
function Density() {
  const [exp, setExp] = useState(2);
  const { data: d, loading } = useResource<any>(`es/density?expiry=${exp}`, 4000);
  const heatLayout = useMemo(() => {
    if (!d) return null;
    const last = d.candles.dates[d.candles.dates.length - 1];
    return baseLayout({
      margin: { l: 58, r: 10, t: 10, b: 30 }, paper_bgcolor: "#090b14", plot_bgcolor: "#090b14", font: { color: "#c9c9d6", size: 10 },
      hovermode: "closest", showlegend: false,
      xaxis: { type: "date", showgrid: false, color: "#9aa", rangeslider: { visible: false } },
      yaxis: { gridcolor: "rgba(255,255,255,0.05)", color: "#9aa", tickformat: ",.0f", range: [d.spot - 4.2 * d.atm * Math.sqrt(d.T) * d.spot, d.spot + 3.2 * d.atm * Math.sqrt(d.T) * d.spot] },
      shapes: [
        { type: "line", x0: last, x1: last, yref: "paper", y0: 0, y1: 1, line: { color: "rgba(255,255,255,0.4)", dash: "dot", width: 1 } },
        { type: "line", x0: d.expiry, x1: d.expiry, yref: "paper", y0: 0, y1: 1, line: { color: "#ffd54f", dash: "dash", width: 1 } },
        { type: "line", xref: "paper", x0: 0, x1: 1, y0: d.spot, y1: d.spot, line: { color: "rgba(255,255,255,0.25)", width: 1 } },
      ],
      annotations: [
        { x: d.expiry, y: 1, yref: "paper", text: `expiry ${d.expiry}`, showarrow: false, xanchor: "right", yanchor: "top", font: { color: "#ffd54f", size: 10 } },
        { x: last, y: 1, yref: "paper", text: "today → forward cone", showarrow: false, xanchor: "left", yanchor: "top", font: { color: "#ccc", size: 10 } },
      ],
      uirevision: `heat-${exp}`,
    });
  }, [d, exp]);
  if (!d) return <Spinner label="Fitting smiles and differentiating call prices…" />;
  const st = d.stats, ls = d.lognormal_stats, f = d.fit;
  const heat = d.heatmap;
  const zmax = Math.max(...heat.z.flat(), ...heat.cone_z.flat()) * 0.8;
  const cs = [[0, "#090b14"], [0.05, "#1a1040"], [0.2, "#4b1a7a"], [0.4, "#a3307d"], [0.6, "#e8574f"], [0.8, "#fca636"], [1, "#fcffa4"]];
  return (
    <div className="ql-esgrid ql-esgrid--bl">
      <Panel className="span-2" title={`ES probability density by price band (10 pts) — ${d.dte}-day expiry, ${d.expiry}`} tools={<>
        {loading && <span className="ql-spin" />}
        <ExpiryPicker expiries={d.expiries} value={exp} onChange={setExp} />
      </>} body="ql-nopad">
        <div className="ql-chartbox" style={{ height: 470 }}>
          <Plot data={[
            { type: "heatmap", x: heat.dates, y: heat.mids, z: heat.z, colorscale: cs, zmin: 0, zmax, showscale: false,
              hovertemplate: "%{x}<br>%{y:,.0f} ± 5: %{z:.2%} probability<extra>implied (that day)</extra>" },
            ...(heat.cone_dates.length ? [{ type: "heatmap", x: heat.cone_dates, y: heat.mids, z: heat.cone_z, colorscale: cs, zmin: 0, zmax, showscale: false,
              hovertemplate: "%{x}<br>%{y:,.0f} ± 5: %{z:.2%}<extra>forward cone</extra>" }] : []),
            { type: "candlestick", x: d.candles.dates, open: d.candles.open, high: d.candles.high, low: d.candles.low, close: d.candles.close,
              increasing: { line: { color: "#4ee0c4", width: 1 }, fillcolor: "#4ee0c4" }, decreasing: { line: { color: "#ff6b81", width: 1 }, fillcolor: "#ff6b81" }, name: "ES" },
            { type: "scatter", mode: "markers", x: [d.expiry, d.expiry, d.expiry], y: [st.q05, st.q50, st.q95], marker: { color: "#ffd54f", size: 7, symbol: "line-ew-open", line: { width: 2, color: "#ffd54f" } },
              text: ["5th pct", "median", "95th pct"], hovertemplate: "%{text}: %{y:,.0f}<extra></extra>" },
          ]} layout={heatLayout} />
        </div>
        <div className="ql-heatnote">
          Brighter = more probability that ES sits inside that 10-point band. Columns behind the candles show, for each past day, the density implied that day for a constant {d.dte}-day horizon;
          right of today is the forward cone to the selected expiry. Switch expiry to redraw the whole map.
        </div>
      </Panel>

      <Panel title="Step 1 — call prices across strikes (market quotes vs fitted SVI curve)">
        <div className="ql-chartbox" style={{ height: 240 }}>
          <Plot data={[
            { type: "scatter", mode: "markers", x: d.quotes.strikes, y: d.quotes.call, name: "Market mid (noisy)", marker: { size: 4, color: "#999" } },
            { type: "scatter", mode: "lines", x: f.strikes, y: f.call, name: "Fitted call C(K)", line: { color: C.strategy, width: 2 } },
          ]} layout={baseLayout({ showlegend: true, margin: { t: 26 }, xaxis: { range: [st.q01, st.q99] }, uirevision: `c${exp}`,
            shapes: [{ type: "line", x0: d.spot, x1: d.spot, yref: "paper", y0: 0, y1: 1, line: { color: "#bbb", dash: "dot" } }] })} />
        </div>
      </Panel>
      <Panel title="Step 2 — slope ∂C/∂K (→ CDF = 1 + e^{rT}·∂C/∂K)">
        <div className="ql-chartbox" style={{ height: 240 }}>
          <Plot data={[
            { type: "scatter", mode: "markers", x: d.quotes.strikes, y: d.quotes.raw_slope, name: "Finite diff. of quotes", marker: { size: 3, color: "#bbb" } },
            { type: "scatter", mode: "lines", x: f.strikes, y: f.slope, name: "∂C/∂K (fitted)", line: { color: "#f0a030", width: 2 } },
            { type: "scatter", mode: "lines", x: f.strikes, y: f.cdf, name: "P(F_T ≤ K)", yaxis: "y2", line: { color: "#8e7cc3", width: 1.5, dash: "dot" } },
          ]} layout={baseLayout({ showlegend: true, margin: { t: 26, r: 40 }, xaxis: { range: [st.q01, st.q99] }, yaxis: { range: [-1.02, 0.02] },
            yaxis2: { overlaying: "y", side: "right", range: [0, 1], showgrid: false, tickformat: ".0%" }, uirevision: `s${exp}` })} />
        </div>
      </Panel>
      <Panel title="Step 3 — density f(K) = e^{rT}·∂²C/∂K²  vs lognormal (Black) bell curve">
        <div className="ql-chartbox" style={{ height: 260 }}>
          <Plot data={[
            { type: "scatter", mode: "markers", x: d.quotes.strikes, y: d.quotes.raw_pdf, name: "Raw 2nd difference (unfitted)", marker: { size: 3, color: "#ccc" } },
            { type: "scatter", mode: "lines", x: f.strikes, y: f.lognormal, name: `Lognormal @ ATM ${pct(d.atm, 1)}`, line: { color: "#888", width: 1.4, dash: "dash" } },
            { type: "scatter", mode: "lines", x: f.strikes, y: f.pdf, name: "Breeden–Litzenberger density", fill: "tozeroy", fillcolor: "rgba(61,123,224,0.15)", line: { color: C.strategy, width: 2 } },
          ]} layout={baseLayout({ showlegend: true, margin: { t: 26 }, xaxis: { range: [st.q01, st.q99] }, yaxis: { range: [0, Math.max(...f.pdf, ...f.lognormal) * 1.15] }, uirevision: `p${exp}`,
            shapes: [st.q05, st.q50, st.q95].map((q: number, i: number) => ({ type: "line", x0: q, x1: q, yref: "paper", y0: 0, y1: 1, line: { color: i === 1 ? "#e53935" : "#bbb", dash: "dot", width: 1 } })),
            annotations: [["5%", st.q05], ["median", st.q50], ["95%", st.q95]].map(([t, x]) => ({ x, y: 1, yref: "paper", text: t, showarrow: false, yanchor: "bottom", font: { size: 9, color: "#888" } })) })} />
        </div>
      </Panel>
      <Panel title="All expirations — implied densities (bell curves)">
        <div className="ql-chartbox" style={{ height: 260 }}>
          <Plot data={d.all.curves.map((c: any, i: number) => ({ type: "scatter", mode: "lines", x: d.all.strikes, y: c.pdf, name: `${c.dte}D`,
            line: { color: EXP_COLORS[i], width: i === exp ? 2.6 : 1.3 }, fill: i === exp ? "tozeroy" : undefined, fillcolor: "rgba(0,0,0,0.04)" }))}
            layout={baseLayout({ showlegend: true, margin: { t: 26 }, hovermode: "x", uirevision: "all",
              shapes: [{ type: "line", x0: d.spot, x1: d.spot, yref: "paper", y0: 0, y1: 1, line: { color: "#999", dash: "dot" } }] })} />
        </div>
      </Panel>

      <Panel title="Implied distribution vs lognormal">
        <table className="ql-stattable">
          <thead><tr><th /><th>Implied (BL)</th><th>Lognormal</th></tr></thead>
          <tbody>
            {[["Mean (≈ forward)", num(st.mean, 1), num(ls.mean, 1)], ["Std. deviation (pts)", num(st.sd, 1), num(ls.sd, 1)],
              ["Skewness", num(st.skew, 2), num(ls.skew, 2)], ["Kurtosis", num(st.kurtosis, 2), num(ls.kurtosis, 2)],
              ["1st percentile", num(st.q01, 0), num(ls.q01, 0)], ["5th percentile", num(st.q05, 0), num(ls.q05, 0)],
              ["Median", num(st.q50, 0), num(ls.q50, 0)], ["95th percentile", num(st.q95, 0), num(ls.q95, 0)], ["99th percentile", num(st.q99, 0), num(ls.q99, 0)],
              ["Total probability mass", pct(st.mass, 2), pct(ls.mass, 2)]].map(([k, a, b]) => <tr key={k}><td>{k}</td><td>{a}</td><td className="ql-muted">{b}</td></tr>)}
          </tbody>
        </table>
        <div className="ql-formsec">Market-implied probabilities at expiry</div>
        <Table dense rows={d.probabilities} cols={[
          { key: "move", label: "Move", render: (r: any) => `${r.move > 0 ? "ES >" : "ES <"} ${r.level.toFixed(0)} (${r.move > 0 ? "+" : ""}${(r.move * 100).toFixed(0)}%)` },
          { key: "prob", label: "Implied", align: "right", render: (r: any) => <b>{pct(r.prob, 1)}</b> },
          { key: "lognormal", label: "Lognormal", align: "right", render: (r: any) => <span className="ql-muted">{pct(r.lognormal, 1)}</span> },
        ]} />
      </Panel>
      <Panel title="The method">
        <Formula>
          <div>C(K) = e<sup>−rT</sup>·E[(F<sub>T</sub> − K)<sup>+</sup>]</div>
          <div>∂C/∂K = −e<sup>−rT</sup>·P(F<sub>T</sub> &gt; K)</div>
          <div>∂²C/∂K² = e<sup>−rT</sup>·f(K) &nbsp;⇒&nbsp; <b>f(K) = e<sup>rT</sup>·∂²C/∂K²</b></div>
        </Formula>
        <div className="ql-legend">
          <div>1. Take call prices for one expiry across strikes. Raw quotes are noisy, so differentiating them twice explodes (grey dots in step 3).</div>
          <div>2. Fit a smooth, arbitrage-aware smile (SVI, fit error {num(f.rmse_vol * 100, 2)} vol pts) and reprice calls on a 1-point grid.</div>
          <div>3. The slope of C(K) gives the CDF; its curvature, scaled by e<sup>rT</sup> = {num(1 / d.discount, 5)} (r = {pct(d.rate, 2)}, T = {num(d.T, 4)}y), is the risk-neutral density.</div>
          <div>4. vs the lognormal: a fatter left tail (skew {num(st.skew, 2)}) and fatter tails overall (kurtosis {num(st.kurtosis, 1)}) — the crash premium the put skew prices in.</div>
          <div><Badge kind={f.negative_mass > 1e-4 ? "bad" : "good"}>{f.negative_mass > 1e-4 ? "butterfly arbitrage detected" : "no butterfly arbitrage (density ≥ 0)"}</Badge></div>
        </div>
      </Panel>
    </div>
  );
}
