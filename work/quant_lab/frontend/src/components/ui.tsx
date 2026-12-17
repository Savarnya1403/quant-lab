import { useMemo, useState, type ReactNode } from "react";

export function Panel({ title, tools, children, className = "", body = "", style }: {
  title?: ReactNode; tools?: ReactNode; children: ReactNode; className?: string; body?: string; style?: React.CSSProperties;
}) {
  return (
    <section className={`ql-panel ql-card ${className}`} style={style}>
      {title !== undefined && (
        <div className="ql-panel__head">
          <span className="ql-panel__title ql-ellipsis">{title}</span>
          {tools && <div className="ql-panel__tools">{tools}</div>}
        </div>
      )}
      <div className={`ql-card__body ${body}`}>{children}</div>
    </section>
  );
}

export interface StatCell { label: string; value: ReactNode; tone?: "green" | "red" | "muted" | "blue" | "amber" | "dark"; title?: string }

/** The KPI-bar look (mono 22px number over a mono label) reused as every view's header. */
export function ViewHeader({ title, sub, cells, actions }: { title: string; sub?: ReactNode; cells?: StatCell[]; actions?: ReactNode }) {
  return (
    <header className="ql-vhead">
      <div className="ql-vhead__title">
        <div className="ql-vhead__name">{title}</div>
        {sub && <div className="ql-vhead__sub">{sub}</div>}
      </div>
      <div className="ql-vhead__cells">
        {(cells || []).map((c) => (
          <div className="ql-kpi__cell" key={c.label} title={c.title}>
            <div className={`ql-kpi__value ql-kpi__value--sm ql-tone-${c.tone || "dark"}`}>{c.value}</div>
            <div className="ql-kpi__label">{c.label}</div>
          </div>
        ))}
      </div>
      {actions && <div className="ql-vhead__actions">{actions}</div>}
    </header>
  );
}

export function Btn({ children, onClick, kind = "primary", disabled, title, small }: {
  children: ReactNode; onClick?: () => void; kind?: "primary" | "ghost" | "danger"; disabled?: boolean; title?: string; small?: boolean;
}) {
  return (
    <button className={`ql-b ql-b--${kind} ${small ? "ql-b--sm" : ""}`} onClick={onClick} disabled={disabled} title={title}>
      {children}
    </button>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="ql-field" title={hint}>
      <span>{label}</span>
      {children}
    </label>
  );
}

export function Spinner({ label }: { label?: string }) {
  return <div className="ql-busy"><span className="ql-spin" /> {label || "Working…"}</div>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="ql-emptybox">{children}</div>;
}

export function ErrorBox({ error }: { error?: string | null }) {
  return error ? <div className="ql-errbox">{error}</div> : null;
}

export interface Col<T> { key: string; label: string; render?: (r: T) => ReactNode; sort?: (r: T) => any; align?: "right" | "left"; width?: number }

export function Table<T extends Record<string, any>>({ cols, rows, onRow, selected, rowKey, maxHeight, dense }: {
  cols: Col<T>[]; rows: T[]; onRow?: (r: T) => void; selected?: any; rowKey?: (r: T) => any; maxHeight?: number | string; dense?: boolean;
}) {
  const [sort, setSort] = useState<{ k: string; dir: 1 | -1 } | null>(null);
  const sorted = useMemo(() => {
    if (!sort) return rows;
    const c = cols.find((x) => x.key === sort.k);
    const f = c?.sort || ((r: T) => r[sort.k]);
    return [...rows].sort((a, b) => {
      const va = f(a), vb = f(b);
      if (va == null) return 1;
      if (vb == null) return -1;
      return (va > vb ? 1 : va < vb ? -1 : 0) * sort.dir;
    });
  }, [rows, sort, cols]);
  return (
    <div className="ql-tablewrap" style={{ maxHeight }}>
      <table className={`ql-table ${dense ? "is-dense" : ""}`}>
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c.key} style={{ textAlign: c.align || "left", width: c.width }}
                onClick={() => setSort((s) => (s?.k === c.key ? { k: c.key, dir: (s.dir * -1) as 1 | -1 } : { k: c.key, dir: -1 }))}>
                {c.label}{sort?.k === c.key ? (sort.dir === 1 ? " ▲" : " ▼") : ""}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r, i) => {
            const k = rowKey ? rowKey(r) : i;
            return (
              <tr key={k} onClick={onRow ? () => onRow(r) : undefined} className={`${onRow ? "is-click" : ""} ${selected !== undefined && selected === k ? "is-sel" : ""}`}>
                {cols.map((c) => (
                  <td key={c.key} style={{ textAlign: c.align || "left" }}>{c.render ? c.render(r) : String(r[c.key] ?? "–")}</td>
                ))}
              </tr>
            );
          })}
          {!sorted.length && <tr><td colSpan={cols.length} className="ql-muted" style={{ padding: 12 }}>No rows</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string }[]; value: T; onChange: (t: T) => void }) {
  return (
    <div className="ql-tabs">
      {tabs.map((t) => (
        <button key={t.id} className={`ql-tab ${t.id === value ? "is-active" : ""}`} onClick={() => onChange(t.id)}>{t.label}</button>
      ))}
    </div>
  );
}

export function Badge({ children, kind = "neutral", title }: { children: ReactNode; kind?: "good" | "bad" | "warn" | "neutral" | "info"; title?: string }) {
  return <span className={`ql-badge ql-badge--${kind}`} title={title}>{children}</span>;
}

/** Number inputs for a strategy's parameters (bool → checkbox). */
export function ParamInputs({ params, onChange }: { params: Record<string, any>; onChange: (p: Record<string, any>) => void }) {
  return (
    <div className="ql-params">
      {Object.entries(params).map(([k, v]) => (
        <Field key={k} label={k}>
          {typeof v === "boolean" ? (
            <input type="checkbox" checked={v} onChange={(e) => onChange({ ...params, [k]: e.target.checked })} />
          ) : (
            <input value={String(v)} onChange={(e) => {
              const n = Number(e.target.value);
              onChange({ ...params, [k]: e.target.value === "" || Number.isNaN(n) ? e.target.value : n });
            }} />
          )}
        </Field>
      ))}
    </div>
  );
}
