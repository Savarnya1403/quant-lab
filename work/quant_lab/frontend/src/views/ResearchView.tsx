import { useMemo, useState } from "react";
import { Badge, Btn, ErrorBox, Field, Panel, Table, ViewHeader } from "../components/ui";
import { post } from "../lib/api";
import { ago } from "../lib/fmt";
import { useResource } from "../lib/hooks";
import { useApp } from "../lib/store";

/** JupyterLab lives under the same Jupyter server: the app is at /quant-lab/, Lab at /lab. */
function labUrl(path?: string) {
  const root = window.location.pathname.replace(/\/quant-lab\/.*$/, "/");
  const inJupyter = /\/quant-lab\//.test(window.location.pathname);
  if (!inJupyter) return null;
  return `${root}lab${path ? `/tree/${path}` : ""}`;
}

const SNIPPETS = `from prisms_quant import *
from prisms_quant.analytics import tearsheet, walk_forward, build_portfolio, quality_report

data = load("prisms")                                   # or load("mock") / load("file.csv")
bt   = Backtester(data, cost_bps=5)
res  = bt.run(MomentumBandStrategy(months=12, std_period=2))
bt.check_lookahead(MomentumBandStrategy())              # truncation leakage test

opt = GridSearchOptimizer("momentum", data)             # streams to the dashboard
result = opt.run(); result.diagnostics                  # DSR, PBO, IS→OOS, plateau

wf = walk_forward(MomentumBandStrategy, data, {"months": [6, 12, 24], "std_period": [1, 2, 3]})`;

export default function ResearchView() {
  const { notify } = useApp();
  const nbs = useResource<any>("notebooks");
  const [open, setOpen] = useState<string | null>(null);
  const [name, setName] = useState("my_research");
  const [tpl, setTpl] = useState("starter_momentum.ipynb");
  const [err, setErr] = useState<string | null>(null);
  const framed = window.self !== window.top;
  const lab = labUrl(open || undefined);
  const list = nbs.data?.notebooks || [];
  const templates = useMemo(() => list.filter((n: any) => n.template), [list]);

  const create = async () => {
    setErr(null);
    try {
      const r = await post("notebooks", { template: tpl, name });
      notify(`Created ${r.path}`);
      await nbs.reload();
      setOpen(r.path);
    } catch (e: any) { setErr(e.message); }
  };

  return (
    <div className="ql-view">
      <ViewHeader title="Research" sub="JupyterLab notebooks wired to the same engine — every optimizer.run() streams into this app" cells={[
        { label: "Notebooks", value: list.length, tone: "dark" },
        { label: "Templates", value: templates.length, tone: "dark" },
      ]} actions={lab ? <a className="ql-b ql-b--ghost" href={labUrl() || "#"} target="_blank" rel="noreferrer">Open full JupyterLab ↗</a> : undefined} />
      <div className="ql-workbench">
        <aside className="ql-form">
          <Panel title="Notebooks" body="ql-nopad">
            <Table dense rows={list} rowKey={(r: any) => r.path} selected={open} onRow={(r: any) => setOpen(r.path)} cols={[
              { key: "name", label: "Name", render: (r: any) => <>{r.name} {r.template && <Badge>template</Badge>}</> },
              { key: "modified", label: "Modified", render: (r: any) => ago(r.modified) },
            ]} />
          </Panel>
          <Panel title="New from template">
            <Field label="Template">
              <select value={tpl} onChange={(e) => setTpl(e.target.value)}>{templates.map((t: any) => <option key={t.name}>{t.name}</option>)}</select>
            </Field>
            <Field label="Name"><input value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <div className="ql-formbtns"><Btn onClick={create}>+ Create</Btn></div>
            <ErrorBox error={err} />
          </Panel>
          <Panel title="API cheatsheet">
            <pre className="ql-code">{SNIPPETS}</pre>
          </Panel>
        </aside>
        <div className="ql-results ql-results--flush">
          {!lab ? (
            <div className="ql-emptybox">
              JupyterLab embedding is available when the app is served through Jupyter (<code>http://localhost:8888/quant-lab/</code>).<br />
              Start everything with <code>./start.sh</code>.
            </div>
          ) : framed ? (
            <div className="ql-emptybox">
              You're viewing Quant Lab inside a JupyterLab tab already — open {open ? <a href={lab} target="_top">{open}</a> : "a notebook"} in the
              surrounding Lab and drag it beside this tab for split-screen.
            </div>
          ) : (
            <Panel title={open || "JupyterLab"} body="ql-nopad ql-fill" className="ql-fillpanel"
              tools={<a className="ql-range" href={lab} target="_blank" rel="noreferrer">pop out ↗</a>}>
              <iframe className="ql-lab" src={lab} title="JupyterLab" />
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}
