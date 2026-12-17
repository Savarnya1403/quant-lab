import { useEffect, useMemo, useState } from "react";
import Plot from "../components/Plot";
import { Btn, Empty, ErrorBox, Field, Panel, Spinner, Table, ViewHeader } from "../components/ui";
import { post } from "../lib/api";
import { baseLayout, C, CORR_SCALE } from "../lib/chart";
import { money, num, paramStr, pct } from "../lib/fmt";
import { useApp } from "../lib/store";
import { useStrategies } from "./BacktestView";

const METHODS = [
  { id: "equal", label: "Equal weight" },
  { id: "inverse_vol", label: "Inverse volatility" },
  { id: "risk_parity", label: "Risk parity (ERC)" },
  { id: "min_variance", label: "Minimum variance" },
  { id: "max_sharpe", label: "Max Sharpe (shrunk μ)" },
];
const BAR = ["#3d7be0", "#e67e22", "#4caf50", "#8e7cc3", "#e53935", "#26a69a", "#f2b32a", "#a64d79", "#607d8b", "#9fc5e8"];

interface Item { id: string; kind: "strategy" | "run"; key?: string; params?: any; run_id?: number; label: string }

export default function PortfolioView() {
  const { state } = useApp();
  const strategies = useStrategies();
  const [method, setMethod] = useState("risk_parity");
  const [capital, setCapital] = useState(1_000_000);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [res, setRes] = useState<any>(null);
  const [cmp, setCmp] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const candidates: Item[] = useMemo(() => {
    const s: Item[] = (strategies.data?.strategies || []).map((x: any) => ({ id: `s:${x.key}`, kind: "strategy", key: x.key, params: x.parameters, label: x.name }));
    const runs = (state?.runs || []).filter((r) => r.status === "completed").sort((a, b) => (b.metrics.sharpe ?? 0) - (a.metrics.sharpe ?? 0)).slice(0, 6);
    const r: Item[] = runs.map((x) => ({ id: `r:${x.id}`, kind: "run", run_id: x.id, label: `Opt · ${paramStr(x.params)} (SR ${num(x.metrics.sharpe)})` }));
    return [...s, ...r];
  }, [strategies.data, state?.runs]);

  useEffect(() => {
    if (!Object.keys(picked).length && candidates.length) {
      setPicked(Object.fromEntries(candidates.filter((c) => c.kind === "strategy").map((c) => [c.id, true])));
    }
  }, [candidates]);

  const items = candidates.filter((c) => picked[c.id]);
  const run = async () => {
    setBusy(true); setErr(null);
    const body = { items: items.map((i) => ({ kind: i.kind, key: i.key, params: i.params || {}, run_id: i.run_id, label: i.label })), method, capital };
    try {
      const [a, b] = await Promise.all([post("portfolio", body), post("portfolio/compare", body)]);
      setRes(a); setCmp(b);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  useEffect(() => { if (!res && items.length >= 2) run(); }, [items.length]);

  const s = res?.stats || {};
  return (
    <div className="ql-view">
      <ViewHeader title="Portfolio & Risk" sub="Combine strategies into one book — weighting, risk budget, VaR and stress" cells={res ? [
        { label: "Sharpe", value: num(s.sharpe), tone: "green" },
        { label: "CAGR", value: pct(s.car), tone: "green" },
        { label: "Volatility", value: pct(s.volatility), tone: "dark" },
        { label: "Max Drawdown", value: pct(s.drawdown), tone: "red" },
        { label: "1d VaR 95%", value: money(res.var[0].historical_var * capital), tone: "amber", title: "Historical, on current capital" },
        { label: "1d CVaR 99%", value: money(res.var[1].historical_cvar * capital), tone: "red" },
        { label: "Diversification", value: `${num(s.diversification_ratio)}×`, tone: "dark", title: "Σ wᵢσᵢ / σₚ" },
      ] : []} />
      <div className="ql-workbench">
        <aside className="ql-form">
          <Panel title="Components" body="ql-nopad">
            <div className="ql-checks">
              {candidates.map((c) => (
                <label key={c.id} className="ql-check">
                  <input type="checkbox" checked={!!picked[c.id]} onChange={(e) => setPicked({ ...picked, [c.id]: e.target.checked })} />
                  <span>{c.label}</span>
                </label>
              ))}
            </div>
          </Panel>
          <Panel title="Construction">
            <Field label="Method">
              <select value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</select>
            </Field>
            <Field label="Capital"><input value={capital} onChange={(e) => setCapital(Number(e.target.value))} /></Field>
            <div className="ql-formbtns"><Btn onClick={run} disabled={busy || items.length < 2}>{busy ? "Optimizing…" : "▷ Build portfolio"}</Btn></div>
            <ErrorBox error={err} />
            {items.length < 2 && <div className="ql-muted">Pick at least two components.</div>}
          </Panel>
        </aside>
        <div className="ql-results">
          {!res && (busy ? <Spinner label="Building…" /> : <Empty>Pick components and build.</Empty>)}
          {res && (
            <div className="ql-sheet">
              <div className="ql-sheet__row">
                <Panel title="Portfolio equity" className="grow-2">
                  <div className="ql-chartbox" style={{ height: 250 }}>
                    <Plot data={[
                      ...(res.benchmark ? [{ type: "scatter", mode: "lines", x: res.dates, y: res.benchmark, name: "Benchmark", line: { color: C.benchmark, dash: "dot", width: 1.3 } }] : []),
                      { type: "scatter", mode: "lines", x: res.dates, y: res.equity, name: METHODS.find((m) => m.id === method)?.label, line: { color: C.strategy, width: 2 } },
                    ]} layout={baseLayout({ showlegend: true, margin: { t: 24 }, yaxis: { tickformat: "~s" } })} />
                  </div>
                </Panel>
                <Panel title="Weight vs risk contribution">
                  <div className="ql-chartbox" style={{ height: 250 }}>
                    <Plot data={[
                      { type: "bar", orientation: "h", y: res.labels.map(short), x: res.weights, name: "Capital weight", marker: { color: "#9fc5e8" } },
                      { type: "bar", orientation: "h", y: res.labels.map(short), x: res.risk_contribution, name: "Risk contribution", marker: { color: "#3d7be0" } },
                    ]} layout={baseLayout({ showlegend: true, barmode: "group", hovermode: "closest", margin: { l: 120, t: 24 }, xaxis: { tickformat: ".0%", showgrid: true, gridcolor: "#eee" }, yaxis: { autorange: "reversed", gridcolor: "rgba(0,0,0,0)" } })} />
                  </div>
                </Panel>
              </div>
              {cmp && (
                <Panel title="Weighting schemes compared">
                  <Table dense rows={cmp.methods} rowKey={(r: any) => r.method} selected={method} onRow={(r: any) => { setMethod(r.method); }} cols={[
                    { key: "method", label: "Method", render: (r: any) => METHODS.find((m) => m.id === r.method)?.label },
                    ...cmp.labels.map((l: string, i: number) => ({ key: `w${i}`, label: short(l), align: "right" as const, sort: (r: any) => r.weights[i], render: (r: any) => pct(r.weights[i], 0) })),
                    { key: "sharpe", label: "Sharpe", align: "right", render: (r: any) => <b>{num(r.sharpe)}</b> },
                    { key: "car", label: "CAGR", align: "right", render: (r: any) => pct(r.car) },
                    { key: "volatility", label: "Vol", align: "right", render: (r: any) => pct(r.volatility) },
                    { key: "drawdown", label: "Max DD", align: "right", render: (r: any) => pct(r.drawdown) },
                    { key: "var95", label: "VaR 95", align: "right", render: (r: any) => pct(r.var95, 2) },
                  ]} />
                </Panel>
              )}
              <div className="ql-sheet__row">
                <Panel title="Component correlation">
                  <div className="ql-chartbox" style={{ height: 260 }}>
                    <Plot data={[{ type: "heatmap", x: res.labels.map(short), y: res.labels.map(short), z: res.correlation, zmin: -1, zmax: 1, colorscale: CORR_SCALE,
                      text: res.correlation.map((r: number[]) => r.map((v) => v.toFixed(2))), texttemplate: "%{text}", textfont: { size: 10 }, xgap: 1, ygap: 1, showscale: false }]}
                      layout={baseLayout({ hovermode: "closest", margin: { l: 110, b: 80, t: 6 }, yaxis: { autorange: "reversed", gridcolor: "rgba(0,0,0,0)" } })} />
                  </div>
                </Panel>
                <Panel title="Value at Risk (1-day)">
                  <Table dense rows={res.var} cols={[
                    { key: "level", label: "Confidence", render: (r: any) => pct(r.level, 0) },
                    { key: "historical_var", label: "Historical VaR", align: "right", render: (r: any) => `${pct(r.historical_var, 2)} · ${money(r.historical_var * capital)}` },
                    { key: "historical_cvar", label: "CVaR / ES", align: "right", render: (r: any) => `${pct(r.historical_cvar, 2)} · ${money(r.historical_cvar * capital)}` },
                    { key: "parametric_var", label: "Gaussian", align: "right", render: (r: any) => pct(r.parametric_var, 2) },
                    { key: "cornish_fisher_var", label: "Cornish-Fisher", align: "right", render: (r: any) => pct(r.cornish_fisher_var, 2) },
                  ]} />
                  <div className="ql-formsec" style={{ marginTop: 10 }}>Stress scenarios</div>
                  <Table dense rows={res.stress} cols={[
                    { key: "scenario", label: "Scenario" },
                    { key: "portfolio", label: "Portfolio", align: "right", render: (r: any) => <span className={r.portfolio >= 0 ? "pos" : "neg"}>{pct(r.portfolio)}</span> },
                    { key: "benchmark", label: "Benchmark", align: "right", render: (r: any) => <span className="ql-muted">{pct(r.benchmark)}</span> },
                    { key: "pnl", label: "P&L on capital", align: "right", render: (r: any) => money(r.portfolio * capital) },
                  ]} />
                </Panel>
              </div>
              <Panel title="Allocation">
                <div className="ql-chartbox" style={{ height: 36 }}>
                  <Plot data={res.labels.map((l: string, i: number) => ({ type: "bar", orientation: "h", y: [""], x: [res.weights[i]], name: short(l), marker: { color: BAR[i % BAR.length] },
                    hovertemplate: `${l}: %{x:.1%} · ${money(res.weights[i] * capital)}<extra></extra>` }))}
                    layout={baseLayout({ barmode: "stack", hovermode: "closest", margin: { l: 4, r: 4, t: 0, b: 0 }, xaxis: { visible: false, range: [0, 1] }, yaxis: { visible: false } })} />
                </div>
              </Panel>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const short = (s: string) => (s.length > 22 ? s.slice(0, 21) + "…" : s);
