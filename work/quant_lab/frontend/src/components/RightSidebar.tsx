import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { useResource } from "../lib/hooks";
import { fmtParam, truncate } from "../lib/format";
import type { Config, Constraint, Heatmaps, PanelId, QuantState } from "../lib/types";
import { METRIC_LABEL } from "../lib/types";
import { heatmapTitle } from "./Heatmap";

/* ---------------------------------------------------------------- icons (inline SVG, 1px strokes) */
const IconPlay = () => (
  <svg width="14" height="14" viewBox="0 0 14 14"><path d="M3 1.8 L12 7 L3 12.2 Z" fill="none" stroke="#333" strokeWidth="1.1" /></svg>
);
const IconStop = () => (
  <svg width="14" height="14" viewBox="0 0 14 14"><rect x="3" y="3" width="8" height="8" fill="none" stroke="#2196f3" strokeWidth="1.3" /></svg>
);
const IconStrategy = () => (
  <svg width="22" height="20" viewBox="0 0 22 20"><path d="M2 2 V10 H14" fill="none" stroke="#333" strokeWidth="1.3" /><path d="M11 6.5 L15 10 L11 13.5" fill="none" stroke="#333" strokeWidth="1.3" /><path d="M14 10 L18 16" stroke="#333" strokeWidth="1.3" /></svg>
);
const IconSliders = () => (
  <svg width="22" height="20" viewBox="0 0 22 20">
    {[3, 9, 15, 21].map((x, i) => (
      <g key={x}><line x1={x - 1} y1="2" x2={x - 1} y2="18" stroke="#333" strokeWidth="1.1" /><line x1={x - 3.5} y1={[6, 13, 8, 12][i]} x2={x + 1.5} y2={[6, 13, 8, 12][i]} stroke="#333" strokeWidth="1.3" /></g>
    ))}
  </svg>
);
const IconBracket = () => (
  <svg width="22" height="20" viewBox="0 0 22 20"><path d="M7 2 H3 V18 H7 M15 2 H19 V18 H15" fill="none" stroke="#333" strokeWidth="1.3" /></svg>
);
const IconServer = () => (
  <svg width="34" height="34" viewBox="0 0 34 34"><rect x="3" y="4" width="28" height="11" rx="2" fill="#f2f2f2" stroke="#9a9a9a" /><rect x="3" y="19" width="28" height="11" rx="2" fill="#f2f2f2" stroke="#9a9a9a" /><line x1="8" y1="9.5" x2="20" y2="9.5" stroke="#9a9a9a" strokeWidth="1.4" /><line x1="8" y1="24.5" x2="20" y2="24.5" stroke="#9a9a9a" strokeWidth="1.4" /></svg>
);
const Chevron = ({ open }: { open: boolean }) => (
  <svg width="10" height="10" viewBox="0 0 10 10" style={{ transform: open ? "rotate(180deg)" : "none", transition: "transform .15s" }}><path d="M1.5 3.5 L5 7 L8.5 3.5" fill="none" stroke="#666" strokeWidth="1.2" /></svg>
);

const METRIC_OPTIONS = ["sharpe", "drawdown", "car", "sortino", "calmar", "volatility", "total_return"];
const OPS = [">", ">=", "<", "<="];

interface Props {
  state: QuantState;
  visible: Record<PanelId, boolean>;
  onToggle: (id: PanelId) => void;
  onShowAll: () => void;
  onHover: (id: PanelId | null) => void;
  notify: (msg: string, kind?: "ok" | "err") => void;
  selectedId?: number | null;
}

export default function RightSidebar({ state, visible, onToggle, onShowAll, onHover, notify }: Props) {
  const cfg = state.config;
  const running = state.status === "Running" || !!state.busy;
  const k = state.kpi;
  return (
    <aside className="ql-side">
      <StatusSection running={running} status={state.status} done={k.completed + k.failed} total={k.total} notify={notify} error={state.error} />
      <ConfigSection cfg={cfg} running={running} notify={notify} />
      <ParamChartSection h={state.heatmaps} visible={visible} onToggle={onToggle} onShowAll={onShowAll} onHover={onHover} notify={notify} running={running} />
      <DiagnosticsSection state={state} />
      <ServerStats />
    </aside>
  );
}

/* ---------------------------------------------------------------- Status */
function StatusSection({ running, status, done, total, notify, error }: { running: boolean; status: string; done: number; total: number; notify: Props["notify"]; error?: string }) {
  const [pending, setPending] = useState(false);
  const start = async () => {
    if (running || pending) return;
    setPending(true);
    try {
      const r = await api.optimize({});
      notify(`Optimization started — ${r.combinations} backtests queued`);
    } catch (e: any) {
      notify(e.message, "err");
    } finally {
      setPending(false);
    }
  };
  const label = running ? `Running  ${done}/${total}` : status === "Failed" ? "Failed" : status;
  return (
    <section className="ql-sec">
      <div className="ql-sec__head">Status</div>
      <div className="ql-sec__body ql-status">
        <button className="ql-iconbtn" onClick={start} disabled={running || pending} title={running ? "Optimization running" : "Run grid search with the current configuration"}>
          {running ? <IconStop /> : <IconPlay />}
        </button>
        <span className={`ql-status__text ${running ? "is-running" : ""} ${status === "Failed" ? "is-failed" : ""}`} title={error || undefined}>
          {running && <span className="ql-spin" />}
          {label}
        </span>
      </div>
      {running && (
        <div className="ql-progress"><div style={{ width: `${total ? (done / total) * 100 : 0}%` }} /></div>
      )}
    </section>
  );
}

/* ---------------------------------------------------------------- Configuration / Parameters / Constraints */
function ConfigSection({ cfg, running, notify }: { cfg: Config; running: boolean; notify: Props["notify"] }) {
  const [editObj, setEditObj] = useState(false);
  const strategies = useResource<any>(editObj ? "strategies" : null);
  const sources = useResource<any>(editObj ? "data/sources" : null);
  const [editKey, setEditKey] = useState<string | null>(null);
  const [draft, setDraft] = useState({ min: "", max: "", step: "" });
  const [consOpen, setConsOpen] = useState(false);
  const [newCons, setNewCons] = useState<Constraint>({ metric: "drawdown", op: ">=", value: -0.3 });

  const save = async (patch: object, msg: string) => {
    try {
      await api.config(patch);
      notify(msg);
    } catch (e: any) {
      notify(e.message, "err");
    }
  };

  const objLabel = `${cfg.direction === "min" ? "Min" : "Max"} of ${METRIC_LABEL[cfg.objective] ?? cfg.objective}`;

  const beginEdit = (key: string) => {
    const p = cfg.parameters.find((q) => q.key === key)!;
    setDraft({ min: String(p.min), max: String(p.max), step: String(p.step) });
    setEditKey(key);
  };
  const commitParam = async () => {
    const params = cfg.parameters.map((p) =>
      p.key === editKey ? { key: p.key, name: p.name, min: Number(draft.min), max: Number(draft.max), step: Number(draft.step) } : { key: p.key, name: p.name, min: p.min, max: p.max, step: p.step },
    );
    const p = params.find((q) => q.key === editKey)!;
    if (![p.min, p.max, p.step].every(Number.isFinite) || p.step <= 0 || p.max < p.min) {
      notify("Invalid range: need min ≤ max and step > 0", "err");
      return;
    }
    setEditKey(null);
    await save({ parameters: params }, `${p.name} → ${p.min}…${p.max} step ${p.step}. Press ▷ or run optimizer.run() to apply.`);
  };

  return (
    <section className="ql-sec">
      <div className="ql-sec__head">Configuration</div>
      <div className="ql-sec__body">
        <div className="ql-row ql-row--icon">
          <IconStrategy />
          <span>Optimization Strategy</span>
        </div>
        {!editObj ? (
          <div className="ql-sub ql-editable" onClick={() => !running && setEditObj(true)} title={`Strategy: ${cfg.strategy_name} · Data: ${cfg.data_source} — click to change objective`}>
            {cfg.strategy} : {objLabel}
            <div className="ql-sub2">{cfg.strategy_name} · {cfg.data_source}</div>
          </div>
        ) : (
          <div className="ql-inline">
            <select defaultValue={cfg.strategy_key} id="ql-strat" style={{ width: "100%" }} title="Strategy">
              {(strategies.data?.strategies ?? [{ key: cfg.strategy_key, name: cfg.strategy_name }]).map((s: any) => <option key={s.key} value={s.key}>{s.name}{s.builtin === false ? " (user)" : ""}</option>)}
            </select>
            <select defaultValue={cfg.data_source} id="ql-src" style={{ width: "100%" }} title="Data source">
              {(sources.data?.sources ?? [{ id: cfg.data_source, label: cfg.data_source }]).map((s: any) => <option key={s.id} value={s.id}>{s.label}</option>)}
              {!(sources.data?.sources ?? []).some((s: any) => s.id === cfg.data_source) && <option value={cfg.data_source}>{cfg.data_source}</option>}
            </select>
            <select defaultValue={cfg.direction} id="ql-dir">
              <option value="max">Max</option>
              <option value="min">Min</option>
            </select>
            <span>of</span>
            <select defaultValue={cfg.objective} id="ql-obj">
              {METRIC_OPTIONS.map((m) => <option key={m} value={m}>{METRIC_LABEL[m]}</option>)}
            </select>
            <button className="ql-btn" onClick={async () => {
              const direction = (document.getElementById("ql-dir") as HTMLSelectElement).value;
              const objective = (document.getElementById("ql-obj") as HTMLSelectElement).value;
              const strategy_key = (document.getElementById("ql-strat") as HTMLSelectElement).value;
              const data_source = (document.getElementById("ql-src") as HTMLSelectElement).value;
              setEditObj(false);
              await save({ direction, objective, strategy_key, data_source }, `Config saved — ${strategy_key} on ${data_source}, ${direction} ${METRIC_LABEL[objective]}. Press ▷ to run.`);
            }}>Save</button>
            <button className="ql-btn ql-btn--ghost" onClick={() => setEditObj(false)}>Cancel</button>
          </div>
        )}

        <div className="ql-divider" />
        <div className="ql-row ql-row--icon">
          <IconSliders />
          <span>Parameters</span>
        </div>
        {cfg.parameters.map((p, idx) => (
          <div key={p.key}>
            {idx > 0 && <div className="ql-divider ql-divider--thin" />}
            <div className="ql-param">
              <div className="ql-param__name">{p.name}</div>
              {editKey === p.key ? (
                <div className="ql-inline ql-inline--param">
                  <label>Min<input value={draft.min} onChange={(e) => setDraft({ ...draft, min: e.target.value })} /></label>
                  <label>Max<input value={draft.max} onChange={(e) => setDraft({ ...draft, max: e.target.value })} /></label>
                  <label>Step<input value={draft.step} onChange={(e) => setDraft({ ...draft, step: e.target.value })} /></label>
                  <button className="ql-btn" onClick={commitParam}>Save</button>
                  <button className="ql-btn ql-btn--ghost" onClick={() => setEditKey(null)}>×</button>
                </div>
              ) : (
                <div className="ql-param__range ql-editable" onClick={() => !running && beginEdit(p.key)} title="Click to edit range">
                  <span>Min: {fmtParam(p.min)}</span>
                  <span>Max: {fmtParam(p.max)}</span>
                </div>
              )}
            </div>
          </div>
        ))}

        <div className="ql-divider" />
        <button className="ql-row ql-row--icon ql-row--btn" onClick={() => setConsOpen(!consOpen)} aria-expanded={consOpen}>
          <IconBracket />
          <span>Constraints{cfg.constraints.length ? ` (${cfg.constraints.length})` : ""}</span>
          <span className="ql-grow" />
          <Chevron open={consOpen} />
        </button>
        {consOpen && (
          <div className="ql-cons">
            {cfg.constraints.length === 0 && <div className="ql-muted">No constraints — every run is eligible.</div>}
            {cfg.constraints.map((c, i) => (
              <div className="ql-cons__item" key={i}>
                <span>{METRIC_LABEL[c.metric] ?? c.metric} {c.op} {c.value}</span>
                <button className="ql-btn ql-btn--ghost" aria-label="Remove constraint" onClick={() =>
                  save({ constraints: cfg.constraints.filter((_, j) => j !== i) }, "Constraint removed")}>×</button>
              </div>
            ))}
            <div className="ql-inline">
              <select value={newCons.metric} onChange={(e) => setNewCons({ ...newCons, metric: e.target.value })}>
                {METRIC_OPTIONS.map((m) => <option key={m} value={m}>{truncate(METRIC_LABEL[m], 14)}</option>)}
              </select>
              <select value={newCons.op} onChange={(e) => setNewCons({ ...newCons, op: e.target.value })}>
                {OPS.map((o) => <option key={o}>{o}</option>)}
              </select>
              <input className="ql-num" value={String(newCons.value)} onChange={(e) => setNewCons({ ...newCons, value: e.target.value as any })} />
              <button className="ql-btn" onClick={() => {
                const v = Number(newCons.value);
                if (!Number.isFinite(v)) return notify("Constraint value must be a number", "err");
                save({ constraints: [...cfg.constraints, { ...newCons, value: v }] }, "Constraint added");
              }}>Add</button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- Parameter Chart */
function ParamChartSection({ h, visible, onToggle, onShowAll, onHover, notify, running }: {
  h: Heatmaps; visible: Record<PanelId, boolean>; onToggle: (id: PanelId) => void; onShowAll: () => void;
  onHover: (id: PanelId | null) => void; notify: Props["notify"]; running: boolean;
}) {
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setMenu(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menu]);
  const items: { id: PanelId; label: string }[] = [
    { id: "equity", label: "Strategy Equities" },
    { id: "sharpe", label: heatmapTitle("sharpe", h) },
    { id: "drawdown", label: heatmapTitle("drawdown", h) },
    { id: "car", label: heatmapTitle("car", h) },
  ];
  return (
    <section className="ql-sec">
      <div className="ql-sec__head">
        Parameter Chart
        <div className="ql-menuwrap" ref={ref}>
          <button className="ql-plus" onClick={() => setMenu(!menu)} aria-label="Add chart" title="Charts & actions">+</button>
          {menu && (
            <div className="ql-menu">
              <button onClick={() => { onShowAll(); setMenu(false); }}>Show all charts</button>
              <button disabled={running} onClick={async () => {
                setMenu(false);
                try { await api.reset(); notify("Restored reference snapshot"); } catch (e: any) { notify(e.message, "err"); }
              }}>Reset to reference snapshot</button>
            </div>
          )}
        </div>
      </div>
      <div className="ql-sec__body ql-radios">
        {items.map((it) => (
          <button key={it.id} className="ql-radio" onClick={() => onToggle(it.id)} onMouseEnter={() => onHover(it.id)} onMouseLeave={() => onHover(null)} role="checkbox" aria-checked={visible[it.id]} title={it.label}>
            <span className={`ql-radio__dot ${visible[it.id] ? "is-on" : ""}`} />
            <span className="ql-ellipsis">{it.label}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- Server Statistics */
function ServerStats() {
  const [open, setOpen] = useState(true);
  const [stats, setStats] = useState<any>(null);
  const [host, setHost] = useState(0);
  useEffect(() => {
    let alive = true;
    const tick = () => api.serverStats().then((s) => alive && setStats(s)).catch(() => {});
    tick();
    const t = setInterval(tick, 5000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  const h = stats?.hosts?.[host];
  return (
    <section className="ql-sec ql-sec--footer">
      <button className="ql-sec__head ql-sec__head--btn" onClick={() => setOpen(!open)} aria-expanded={open}>
        Server Statistics
        <Chevron open={open} />
      </button>
      {open && (
        <div className="ql-sec__body ql-host">
          <IconServer />
          <div className="ql-host__info">
            <div className="ql-host__row">
              <span className="ql-host__label">HOST</span>
              <select className="ql-host__select" value={host} onChange={(e) => setHost(Number(e.target.value))}>
                {(stats?.hosts ?? [{ host: "…" }]).map((x: any, i: number) => <option key={i} value={i}>{x.host}</option>)}
              </select>
            </div>
            <div className="ql-meter" title={h ? `CPU ${h.cpu_percent}%` : ""}><div style={{ width: `${h?.cpu_percent ?? 0}%` }} /></div>
            {h && (
              <div className="ql-host__meta">
                CPU {h.cpu_percent?.toFixed?.(0)}% · {h.cpu_count} cores<br />
                MEM {h.memory_percent?.toFixed?.(0)}%{h.memory_total_gb ? ` of ${h.memory_total_gb} GB` : ""}<br />
                Py {h.python} · {h.optimizer_busy ? "optimizer busy" : "idle"}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/* ---------------------------------------------------------------- Robustness diagnostics */
function DiagnosticsSection({ state }: { state: QuantState }) {
  const [open, setOpen] = useState(true);
  const d = state.diagnostics || {};
  const la = state.lookahead;
  const pct = (v?: number | null) => (v == null ? "–" : `${(v * 100).toFixed(0)}%`);
  const num = (v?: number | null, n = 2) => (v == null ? "–" : v.toFixed(n));
  const pars = (p?: Record<string, number>) => (p ? Object.values(p).map(fmtParam).join(" / ") : "–");
  const tone = (good: boolean | null) => (good == null ? "" : good ? "is-good" : "is-bad");
  const running = state.status === "Running";
  const rows: { k: string; v: string; t?: string; cls?: string }[] = [
    { k: "Deflated Sharpe", v: pct(d.deflated_sharpe), cls: tone(d.deflated_sharpe == null ? null : d.deflated_sharpe >= 0.95),
      t: `P(best Sharpe is real after testing ${d.n_trials ?? "N"} configs). Expected max Sharpe of unskilled trials: ${num(d.expected_max_sharpe)}` },
    { k: "Overfit prob. (PBO)", v: pct(d.pbo), cls: tone(d.pbo == null ? null : d.pbo < 0.2),
      t: `CSCV over ${d.pbo_combinations ?? 0} train/test splits: how often the in-sample winner lands below the OOS median` },
    { k: "Best Sharpe 95% CI", v: d.best_sharpe_ci ? `[${num(d.best_sharpe_ci[0])}, ${num(d.best_sharpe_ci[1])}]` : "–",
      cls: tone(d.best_sharpe_ci?.[0] == null ? null : (d.best_sharpe_ci[0] as number) > 0), t: "Mertens (2002) non-normal standard error" },
    { k: "IS-best → OOS", v: d.is_best ? `${num(d.is_best.is_sharpe)} → ${num(d.is_best.oos_sharpe)} (#${d.is_best.oos_rank}/${d.is_best.of})` : "–",
      cls: tone(d.is_best ? d.is_best.oos_sharpe > 0.5 * d.is_best.is_sharpe : null),
      t: d.is_best ? `Picked on data before ${d.oos_start} (${pars(d.is_best.params)}), scored after it` : "" },
    { k: "IS↔OOS rank ρ", v: num(d.is_oos_rank_corr), cls: tone(d.is_oos_rank_corr == null ? null : d.is_oos_rank_corr > 0.3),
      t: "Spearman correlation of in-sample vs out-of-sample Sharpe across the grid" },
    { k: "Plateau best ◆", v: d.plateau_best ? `${pars(d.plateau_best.params)} (${num(d.plateau_best.neighbourhood_mean)})` : "–",
      t: "Best 3×3 neighbourhood mean — prefer plateaus over spikes" },
    { k: "vs " + (d.benchmark?.name ?? "benchmark"), v: d.benchmark ? `Sharpe ${num(d.benchmark.sharpe)}` : "–",
      cls: tone(d.benchmark?.sharpe == null || !state.best ? null : state.best.value > d.benchmark.sharpe!),
      t: "Dotted line on the equity chart" },
    { k: "Breakeven cost", v: d.best_breakeven_bps == null ? "–" : `${d.best_breakeven_bps.toFixed(0)} bps`,
      t: `Cost per unit turnover that wipes out the best run's edge · turnover ${num(d.best_turnover, 1)}×/yr` },
    { k: "Look-ahead check", v: la?.ok == null ? "–" : la.ok ? `pass (${la.checked})` : "FAILED", cls: tone(la?.ok ?? null),
      t: la?.ok === false ? `Signals change when future data is removed: ${la.mismatches?.join(", ")}` : "Signals recomputed on truncated history match the full-history signals" },
  ];
  return (
    <section className="ql-sec">
      <button className="ql-sec__head ql-sec__head--btn" onClick={() => setOpen(!open)} aria-expanded={open}>
        Robustness
        <Chevron open={open} />
      </button>
      {open && (
        <div className="ql-sec__body ql-diag">
          {running || !state.diagnostics ? (
            <div className="ql-muted">{running ? "Computed when the sweep finishes…" : "No diagnostics for this run."}</div>
          ) : (
            <>
              {d.verdict && <div className={`ql-verdict ${/luck|overfit|LOOK/.test(d.verdict) ? "is-warn" : ""}`}>{d.verdict}</div>}
              {rows.map((r) => (
                <div className="ql-diag__row" key={r.k} title={r.t}>
                  <span>{r.k}</span>
                  <b className={r.cls}>{r.v}</b>
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </section>
  );
}
