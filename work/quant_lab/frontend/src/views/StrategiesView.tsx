import { useEffect, useState } from "react";
import { Badge, Btn, Empty, ErrorBox, Field, Panel, Spinner, ViewHeader } from "../components/ui";
import { del, get, post } from "../lib/api";
import { num, pct } from "../lib/fmt";
import { useApp } from "../lib/store";
import { useStrategies } from "./BacktestView";

export default function StrategiesView() {
  const { go, notify } = useApp();
  const list = useStrategies();
  const [sel, setSel] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [file, setFile] = useState("");
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const items = list.data?.strategies || [];
  const cur = items.find((s: any) => s.key === sel);

  useEffect(() => {
    if (!sel && items.length) setSel(items[0].key);
  }, [items, sel]);
  useEffect(() => {
    if (cur) {
      setCode(cur.source);
      setFile(cur.builtin ? "" : cur.key.replace(/^user:/, "").split(".")[0]);
      setEditing(false);
      setVal(null);
      setErr(null);
    }
  }, [cur?.key]);

  const newStrategy = async () => {
    const t = await get("strategies/template");
    setSel(null);
    setCode(t.code);
    setFile("breakout");
    setEditing(true);
    setVal(null);
  };
  const validate = async () => {
    setBusy(true); setErr(null);
    try { const v = await post("strategies/validate", { code }); setVal(v); if (v.errors) setErr(v.errors); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await post("strategies", { code, file });
      notify(`Saved ${r.key}`);
      await list.reload();
      setSel(r.key);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const lines = code.split("\n").length;
  return (
    <div className="ql-view">
      <ViewHeader title="Strategy Library" sub="Built-in strategies and your own — edit, validate, then backtest, optimize or deploy" cells={[
        { label: "Built-in", value: items.filter((s: any) => s.builtin).length, tone: "dark" },
        { label: "User", value: items.filter((s: any) => !s.builtin).length, tone: "green" },
        { label: "Import errors", value: Object.keys(list.data?.errors || {}).length, tone: Object.keys(list.data?.errors || {}).length ? "red" : "muted" },
      ]} actions={<Btn onClick={newStrategy}>+ New strategy</Btn>} />
      <div className="ql-workbench ql-workbench--lib">
        <aside className="ql-form">
          <Panel title="Strategies" body="ql-nopad">
            {!items.length && <Spinner />}
            <div className="ql-list">
              {items.map((s: any) => (
                <button key={s.key} className={`ql-list__item ${s.key === sel ? "is-sel" : ""}`} onClick={() => setSel(s.key)}>
                  <div><b>{s.name}</b> {!s.builtin && <Badge kind="info">user</Badge>}</div>
                  <span>{s.key} · {Object.keys(s.parameters).join(", ")}</span>
                </button>
              ))}
            </div>
            {Object.entries(list.data?.errors || {}).map(([k, v]: any) => <ErrorBox key={k} error={`${k}.py: ${v}`} />)}
          </Panel>
        </aside>
        <div className="ql-results">
          {!cur && !editing ? <Empty>Select a strategy or create a new one.</Empty> : (
            <div className="ql-sheet">
              {cur && !editing && (
                <Panel title={cur.name} tools={<>
                  <Btn small kind="ghost" onClick={() => go("backtest", { strategy_key: cur.key, params: cur.parameters, autorun: true })}>Backtest</Btn>
                  <Btn small kind="ghost" onClick={async () => { await post("config", { strategy_key: cur.key }); notify(`Optimization set to ${cur.name}`); go("optimize"); }}>Optimize</Btn>
                  <Btn small kind="ghost" onClick={() => go("walkforward", { strategy_key: cur.key })}>Walk-forward</Btn>
                  <Btn small kind="ghost" onClick={() => go("paper", { strategy_key: cur.key, params: cur.parameters })}>Paper trade</Btn>
                  <Btn small onClick={() => { setEditing(true); if (cur.builtin) { setFile(`my_${cur.key}`); } }}>{cur.builtin ? "Fork & edit" : "Edit"}</Btn>
                  {!cur.builtin && <Btn small kind="danger" onClick={async () => { await del(`strategies/${cur.key.replace(/^user:/, "").split(".")[0]}`); notify("Deleted"); setSel(null); list.reload(); }}>Delete</Btn>}
                </>}>
                  <div className="ql-doc ql-doc--lg">{cur.doc || "No docstring."}</div>
                  <div className="ql-kv">
                    <div><span>Key</span><code>{cur.key}</code></div>
                    <div><span>Class</span><code>{cur.class}</code></div>
                    <div><span>Defaults</span><code>{JSON.stringify(cur.parameters)}</code></div>
                    <div><span>Grid</span><code>{Object.entries(cur.param_space).map(([k, v]: any) => `${k}: ${v[0]}…${v[1]} / ${v[2]}`).join("   ")}</code></div>
                  </div>
                </Panel>
              )}
              <Panel title={editing ? "Editor" : "Source"} tools={editing ? <>
                <Field label="file"><input className="ql-num" style={{ width: 140 }} value={file} onChange={(e) => setFile(e.target.value)} /></Field>
                <Btn small kind="ghost" onClick={validate} disabled={busy}>Validate</Btn>
                <Btn small onClick={save} disabled={busy || !file}>Save</Btn>
                <Btn small kind="ghost" onClick={() => { setEditing(false); if (cur) setCode(cur.source); }}>Cancel</Btn>
              </> : undefined} body="ql-nopad">
                <div className="ql-editor">
                  <pre className="ql-editor__gutter">{Array.from({ length: lines }, (_, i) => i + 1).join("\n")}</pre>
                  <textarea spellCheck={false} readOnly={!editing} value={code} onChange={(e) => setCode(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Tab") {
                        e.preventDefault();
                        const t = e.currentTarget, a = t.selectionStart;
                        setCode(code.slice(0, a) + "    " + code.slice(t.selectionEnd));
                        requestAnimationFrame(() => { t.selectionStart = t.selectionEnd = a + 4; });
                      }
                      if ((e.metaKey || e.ctrlKey) && e.key === "s") { e.preventDefault(); if (editing && file) save(); }
                    }} />
                </div>
              </Panel>
              {(val || err) && (
                <Panel title="Validation">
                  <ErrorBox error={err} />
                  {val?.classes?.length > 0 && <div className="ql-doc">Found: {val.classes.map((c: any) => `${c.class} ${JSON.stringify(c.parameters)}`).join(" · ")}</div>}
                  {val?.smoke && (
                    <div className="ql-kv">
                      <div><span>Smoke backtest</span><code>Sharpe {num(val.smoke.stats.sharpe)} · CAGR {pct(val.smoke.stats.car)} · DD {pct(val.smoke.stats.drawdown)} · {val.smoke.runtime_ms} ms</code></div>
                      <div><span>Look-ahead check</span><code>{val.smoke.lookahead.ok ? `pass (${val.smoke.lookahead.checked} truncation points)` : `FAILED at ${val.smoke.lookahead.mismatches.join(", ")}`}</code></div>
                    </div>
                  )}
                  {val?.ok && <Badge kind="good">ready to save</Badge>}
                </Panel>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
