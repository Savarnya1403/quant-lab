import { useEffect, useRef, useState } from "react";
import Plot from "../components/Plot";
import { Badge, Btn, Empty, Panel, Spinner, Table, Tabs, ViewHeader } from "../components/ui";
import { api, del } from "../lib/api";
import { baseLayout, CORR_SCALE } from "../lib/chart";
import { num, pct } from "../lib/fmt";
import { useResource } from "../lib/hooks";
import { useApp } from "../lib/store";

export default function DataView() {
  const { notify, go } = useApp();
  const sources = useResource<any>("data/sources");
  const [src, setSrc] = useState("mock");
  const q = useResource<any>(`data/quality?source=${encodeURIComponent(src)}`);
  const [sym, setSym] = useState<string | null>(null);
  const candles = useResource<any>(sym ? `data/ohlcv?symbol=${encodeURIComponent(sym)}&source=${encodeURIComponent(src)}` : null);
  const preview = useResource<any>(`data/preview?source=${encodeURIComponent(src)}&rows=100`);
  const [tab, setTab] = useState<"symbols" | "issues" | "corr" | "raw">("symbols");
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const h = () => sources.reload();
    window.addEventListener("ql:data-changed", h);
    return () => window.removeEventListener("ql:data-changed", h);
  }, [sources]);
  useEffect(() => {
    if (q.data?.symbols?.length && (!sym || !q.data.symbols.some((s: any) => s.symbol === sym))) setSym(q.data.symbols[0].symbol);
  }, [q.data]);

  const upload = async (files: FileList | null) => {
    for (const f of Array.from(files || [])) {
      try {
        const r = await api.upload(f);
        notify(`${r.filename}: ${r.rows.toLocaleString()} rows, ${r.symbols.length} symbols`);
        await sources.reload();
        setSrc(r.data_source);
      } catch (e: any) { notify(e.message, "err"); }
    }
  };

  const qd = q.data;
  const c = candles.data;
  return (
    <div className="ql-view">
      <ViewHeader title="Data" sub="PRISMS database · uploads · synthetic universe" cells={qd ? [
        { label: "Quality Score", value: qd.score, tone: qd.score >= 90 ? "green" : qd.score >= 70 ? "amber" : "red" },
        { label: "Symbols", value: qd.universe.symbols, tone: "dark" },
        { label: "Bars", value: qd.universe.bars.toLocaleString(), tone: "dark" },
        { label: "Range", value: `${qd.universe.start.slice(0, 4)}–${qd.universe.end.slice(0, 4)}`, tone: "dark" },
        { label: "Issues", value: qd.issues.length, tone: qd.issues.length ? "amber" : "green" },
        { label: "PRISMS", value: (sources.data?.prisms?.mode || "").toUpperCase(), tone: sources.data?.prisms?.mode === "mock" ? "amber" : "green" },
      ] : []} actions={<>
        <input ref={fileRef} type="file" accept=".csv,.parquet,.pq,.tsv" multiple hidden onChange={(e) => upload(e.target.files)} />
        <Btn onClick={() => fileRef.current?.click()}>⇪ Upload CSV / Parquet</Btn>
      </>} />
      <div className="ql-workbench">
        <aside className="ql-form">
          <Panel title="Sources" body="ql-nopad">
            <div className="ql-list">
              {sources.data?.sources?.map((s: any) => (
                <div key={s.id} className={`ql-list__item ${s.id === src ? "is-sel" : ""}`} onClick={() => setSrc(s.id)} role="button">
                  <div><b>{s.label}</b> <Badge kind={s.kind === "upload" ? "info" : s.kind === "prisms" ? (s.mode === "mock" ? "warn" : "good") : "neutral"}>{s.kind}</Badge></div>
                  <span>{s.kind === "upload" ? `${(s.bytes / 1024).toFixed(0)} KB` : s.kind === "prisms" ? `mode: ${s.mode}` : "deterministic, seed 130"}</span>
                  {s.kind === "upload" && (
                    <button className="ql-list__del" title="Delete file" onClick={async (e) => { e.stopPropagation(); await del(`data/files/${s.id.slice(7)}`); if (src === s.id) setSrc("mock"); sources.reload(); }}>×</button>
                  )}
                </div>
              ))}
            </div>
            <div className="ql-doc" style={{ padding: 8 }}>
              Connect PRISMS with <code>PRISMS_DB_URL</code> (Postgres/Timescale) or <code>PRISMS_API_URL</code> + <code>PRISMS_API_KEY</code>.
              Drop files anywhere in the app to upload. Stored in <code>{sources.data?.data_dir}</code>.
            </div>
          </Panel>
          <div className="ql-formbtns" style={{ padding: "0 2px" }}>
            <Btn small kind="ghost" onClick={() => go("backtest", { data_source: src })}>Backtest on this data →</Btn>
          </div>
        </aside>
        <div className="ql-results">
          {q.loading && !qd && <Spinner label="Profiling dataset…" />}
          {q.error && <Empty>{q.error}</Empty>}
          {qd && (
            <div className="ql-sheet">
              <Panel title={sym ? `${sym} — daily candles` : "Candles"} tools={
                <select className="ql-sel" value={sym || ""} onChange={(e) => setSym(e.target.value)}>
                  {qd.symbols.map((s: any) => <option key={s.symbol}>{s.symbol}</option>)}
                </select>}>
                <div className="ql-chartbox" style={{ height: 320 }}>
                  {c ? (
                    <Plot data={[
                      { type: "candlestick", x: c.dates, open: c.open, high: c.high, low: c.low, close: c.close, name: c.symbol,
                        increasing: { line: { color: "#26a69a", width: 1 } }, decreasing: { line: { color: "#ef5350", width: 1 } } },
                      { type: "scatter", mode: "lines", x: c.dates, y: c.sma50, name: "SMA 50", line: { color: "#f0a030", width: 1 } },
                      { type: "scatter", mode: "lines", x: c.dates, y: c.sma200, name: "SMA 200", line: { color: "#8e7cc3", width: 1 } },
                      { type: "bar", x: c.dates, y: c.volume, name: "Volume", yaxis: "y2", marker: { color: "rgba(120,144,156,0.35)" } },
                    ]} layout={baseLayout({ showlegend: true, margin: { t: 24, r: 50 }, hovermode: "x",
                      xaxis: { rangeslider: { visible: false }, range: [c.dates[Math.max(0, c.dates.length - 260)], c.dates[c.dates.length - 1]] },
                      yaxis: { domain: [0.25, 1] }, yaxis2: { domain: [0, 0.2], showgrid: false, tickformat: "~s" } })} />
                  ) : <Spinner />}
                </div>
              </Panel>
              <Panel title={<Tabs value={tab} onChange={setTab} tabs={[
                { id: "symbols", label: `Symbols (${qd.symbols.length})` }, { id: "issues", label: `Quality issues (${qd.issues.length})` },
                { id: "corr", label: "Return correlation" }, { id: "raw", label: "Raw rows" }]} />}>
                {tab === "symbols" && (
                  <Table dense rows={qd.symbols} rowKey={(r: any) => r.symbol} selected={sym} onRow={(r: any) => setSym(r.symbol)} cols={[
                    { key: "symbol", label: "Symbol" }, { key: "bars", label: "Bars", align: "right" },
                    { key: "first", label: "First" }, { key: "last", label: "Last" },
                    { key: "last_close", label: "Last close", align: "right", render: (r: any) => num(r.last_close) },
                    { key: "ann_return", label: "Ann. return", align: "right", render: (r: any) => <span className={r.ann_return >= 0 ? "pos" : "neg"}>{pct(r.ann_return)}</span> },
                    { key: "ann_vol", label: "Ann. vol", align: "right", render: (r: any) => pct(r.ann_vol) },
                    { key: "missing_pct", label: "Missing", align: "right", render: (r: any) => pct(r.missing_pct, 2) },
                    { key: "max_gap_days", label: "Max gap", align: "right" },
                    { key: "outliers", label: "Outliers", align: "right" },
                    { key: "ohlc_violations", label: "OHLC err", align: "right" },
                  ]} />
                )}
                {tab === "issues" && (
                  <Table dense rows={qd.issues} cols={[
                    { key: "severity", label: "Severity", render: (r: any) => <Badge kind={r.severity === "error" ? "bad" : "warn"}>{r.severity}</Badge> },
                    { key: "symbol", label: "Symbol" }, { key: "issue", label: "Issue" },
                  ]} />
                )}
                {tab === "corr" && (
                  <div className="ql-chartbox" style={{ height: 380 }}>
                    <Plot data={[{ type: "heatmap", x: qd.correlation.labels, y: qd.correlation.labels, z: qd.correlation.values, zmin: -1, zmax: 1, colorscale: CORR_SCALE,
                      text: qd.correlation.values.map((r: number[]) => r.map((v) => v.toFixed(2))), texttemplate: "%{text}", textfont: { size: 10 }, xgap: 1, ygap: 1,
                      hovertemplate: "%{x} / %{y}: %{z:.2f}<extra></extra>" }]}
                      layout={baseLayout({ margin: { l: 50, b: 40, t: 6 }, hovermode: "closest", yaxis: { autorange: "reversed", gridcolor: "rgba(0,0,0,0)" } })} />
                  </div>
                )}
                {tab === "raw" && preview.data && (
                  <Table dense maxHeight={380} rows={preview.data.rows.map((r: any[]) => Object.fromEntries(preview.data.columns.map((c: string, i: number) => [c, r[i]])))}
                    cols={preview.data.columns.map((c: string) => ({ key: c, label: c, align: c === "timestamp" || c === "symbol" ? "left" : "right",
                      render: (r: any) => (typeof r[c] === "number" ? (c === "volume" ? r[c].toLocaleString() : r[c].toFixed(4)) : String(r[c]).slice(0, 10)) }))} />
                )}
              </Panel>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
