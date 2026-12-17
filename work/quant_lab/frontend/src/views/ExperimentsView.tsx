import { useState } from "react";
import Plot from "../components/Plot";
import { Badge, Btn, Empty, Panel, Spinner, Table, ViewHeader } from "../components/ui";
import { del, get } from "../lib/api";
import { baseLayout } from "../lib/chart";
import { ago, num, paramStr, pct } from "../lib/fmt";
import { useResource } from "../lib/hooks";
import { HEAT_SCALE } from "../lib/format";

export default function ExperimentsView() {
  const hist = useResource<any>("history", 5000);
  const [picked, setPicked] = useState<string[]>([]);
  const [details, setDetails] = useState<Record<string, any>>({});
  const rows = hist.data?.experiments || [];

  const toggle = async (name: string) => {
    const next = picked.includes(name) ? picked.filter((p) => p !== name) : [...picked, name].slice(-2);
    setPicked(next);
    for (const n of next) if (!details[n]) {
      const d = await get(`history/${encodeURIComponent(n)}`);
      setDetails((x) => ({ ...x, [n]: d }));
    }
  };

  return (
    <div className="ql-view">
      <ViewHeader title="Experiment History" sub="Every grid-search sweep — notebook or dashboard — archived with provenance and robustness diagnostics" cells={[
        { label: "Experiments", value: rows.length, tone: "dark" },
        { label: "Passing DSR ≥ 95%", value: rows.filter((r: any) => (r.deflated_sharpe ?? 0) >= 0.95).length, tone: "green" },
        { label: "PBO < 20%", value: rows.filter((r: any) => r.pbo != null && r.pbo < 0.2).length, tone: "green" },
        { label: "Selected", value: `${picked.length}/2`, tone: "blue" },
      ]} />
      <div className="ql-view__body">
        <Panel title="Sweeps (select up to two to compare)">
          {!hist.data ? <Spinner /> : (
            <Table dense rows={rows} rowKey={(r: any) => r.name} onRow={(r: any) => toggle(r.name)} cols={[
              { key: "sel", label: "", render: (r: any) => <input type="checkbox" readOnly checked={picked.includes(r.name)} /> },
              { key: "finished_at", label: "When", render: (r: any) => ago(r.finished_at), sort: (r: any) => r.finished_at },
              { key: "strategy", label: "Strategy", render: (r: any) => <>{r.strategy} {r.seeded && <Badge>reference</Badge>}</> },
              { key: "data_source", label: "Data" },
              { key: "grid", label: "Grid", render: (r: any) => Object.entries(r.grid || {}).map(([k, v]: any) => `${k}×${v?.length ?? "?"}`).join(" · ") },
              { key: "completed", label: "Runs", align: "right" },
              { key: "best", label: "Best", render: (r: any) => `${num(r.best?.value)} @ ${paramStr(r.best?.params)}`, sort: (r: any) => r.best?.value },
              { key: "median_sharpe", label: "Median SR", align: "right", render: (r: any) => num(r.median_sharpe) },
              { key: "benchmark_sharpe", label: "Bench SR", align: "right", render: (r: any) => num(r.benchmark_sharpe) },
              { key: "deflated_sharpe", label: "DSR", align: "right", render: (r: any) => <span className={(r.deflated_sharpe ?? 0) >= 0.95 ? "pos" : "neg"}>{pct(r.deflated_sharpe, 0)}</span> },
              { key: "pbo", label: "PBO", align: "right", render: (r: any) => <span className={r.pbo != null && r.pbo < 0.2 ? "pos" : "neg"}>{pct(r.pbo, 0)}</span> },
              { key: "data_hash", label: "Data hash", render: (r: any) => <code>{r.data_hash}</code> },
              { key: "x", label: "", render: (r: any) => <span onClick={(e) => e.stopPropagation()}><Btn small kind="danger" onClick={async () => { await del(`history/${encodeURIComponent(r.name)}`); hist.reload(); }}>×</Btn></span> },
            ]} />
          )}
        </Panel>
        {picked.length > 0 && (
          <div className="ql-sheet__row" style={{ marginTop: 8 }}>
            {picked.map((n) => {
              const d = details[n];
              if (!d) return <Panel key={n} title={n}><Spinner /></Panel>;
              const h = d.heatmaps;
              return (
                <Panel key={n} title={`${d.strategy} · ${ago(d.finished_at)} · ${d.data_source}`} className="grow-1">
                  {h && h.sharpe ? (
                    <div className="ql-chartbox" style={{ height: 220 }}>
                      <Plot data={[{ type: "heatmap", x: h.x.values, y: h.y.values, z: h.sharpe, colorscale: HEAT_SCALE, showscale: true, colorbar: { thickness: 8, len: 0.9 },
                        hovertemplate: `${h.x.name} %{x}, ${h.y.name} %{y} → Sharpe %{z:.2f}<extra></extra>` }]}
                        layout={baseLayout({ hovermode: "closest", margin: { l: 50, b: 40, t: 6 }, xaxis: { title: { text: h.x.name, font: { size: 10 } }, tickvals: h.x.values },
                          yaxis: { title: { text: h.y.name, font: { size: 10 } }, tickvals: h.y.values, gridcolor: "rgba(0,0,0,0)" } })} />
                    </div>
                  ) : <Empty>No heatmap.</Empty>}
                  <div className="ql-kv">
                    <div><span>Verdict</span><code>{d.diagnostics?.verdict || "–"}</code></div>
                    <div><span>Best</span><code>{num(d.best?.value)} @ {paramStr(d.best?.params)}</code></div>
                    <div><span>IS→OOS</span><code>{d.diagnostics?.is_best ? `${num(d.diagnostics.is_best.is_sharpe)} → ${num(d.diagnostics.is_best.oos_sharpe)} (ρ ${num(d.diagnostics.is_oos_rank_corr)})` : "–"}</code></div>
                    <div><span>Plateau best</span><code>{paramStr(d.diagnostics?.plateau_best?.params)}</code></div>
                    <div><span>Provenance</span><code>{d.provenance ? `${d.provenance.strategy} · ${d.provenance.window?.join("→")} · cost ${d.provenance.cost_bps}bps · pandas ${d.provenance.pandas}` : "–"}</code></div>
                  </div>
                </Panel>
              );
            })}
          </div>
        )}
        {!rows.length && hist.data && <Empty>No sweeps archived yet. Run one from Optimize or a notebook.</Empty>}
      </div>
    </div>
  );
}
