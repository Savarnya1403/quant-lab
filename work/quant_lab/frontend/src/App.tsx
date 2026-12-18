import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import Rail from "./components/Rail";
import { api } from "./lib/api";
import { AppProvider, useApp } from "./lib/store";
import OptimizationView from "./views/OptimizationView";
import { Spinner } from "./components/ui";
import ErrorBoundary from "./components/ErrorBoundary";

const OverviewView = lazy(() => import("./views/OverviewView"));
const BacktestView = lazy(() => import("./views/BacktestView"));
const WalkForwardView = lazy(() => import("./views/WalkForwardView"));
const StrategiesView = lazy(() => import("./views/StrategiesView"));
const DataView = lazy(() => import("./views/DataView"));
const PortfolioView = lazy(() => import("./views/PortfolioView"));
const PaperView = lazy(() => import("./views/PaperView"));
const ExperimentsView = lazy(() => import("./views/ExperimentsView"));
const ResearchView = lazy(() => import("./views/ResearchView"));
const EsLiveView = lazy(() => import("./views/es/EsLiveView"));
const EsOptionsView = lazy(() => import("./views/es/EsOptionsView"));
const EsQuantView = lazy(() => import("./views/es/EsQuantView"));

interface Toast { id: number; msg: string; kind: "ok" | "err" }

export default function App() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const notify = useCallback((msg: string, kind: "ok" | "err" = "ok") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-3), { id, msg, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "err" ? 7000 : 4000);
  }, []);
  return (
    <AppProvider notify={notify}>
      <Shell />
      <div className="ql-toasts">
        {toasts.map((t) => <div key={t.id} className={`ql-toast ql-toast--${t.kind}`}>{t.msg}</div>)}
      </div>
    </AppProvider>
  );
}

function Shell() {
  const { state, error, view, notify, go } = useApp();
  const [dragging, setDragging] = useState(false);

  // Drag-and-drop CSV/Parquet anywhere in the app
  useEffect(() => {
    let depth = 0;
    const isFile = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    const enter = (e: DragEvent) => { if (isFile(e)) { depth++; setDragging(true); e.preventDefault(); } };
    const over = (e: DragEvent) => { if (isFile(e)) e.preventDefault(); };
    const leave = (e: DragEvent) => { if (isFile(e) && --depth <= 0) { depth = 0; setDragging(false); } };
    const drop = async (e: DragEvent) => {
      if (!isFile(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      for (const f of Array.from(e.dataTransfer!.files)) {
        try {
          const r = await api.upload(f);
          notify(`${r.filename}: ${r.rows.toLocaleString()} rows · ${r.symbols.length} symbols · ${r.start} → ${r.end}. Set as data source.`);
          window.dispatchEvent(new CustomEvent("ql:data-changed"));
        } catch (err: any) {
          notify(`${f.name}: ${err.message}`, "err");
        }
      }
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [notify]);

  // keyboard: g then o/b/w/s/d/p/t/h/r
  useEffect(() => {
    let armed = false;
    const map: Record<string, any> = { l: "eslive", x: "esoptions", q: "esquant", o: "overview", z: "optimize", b: "backtest", w: "walkforward", s: "strategies", d: "data", p: "portfolio", t: "paper", h: "experiments", r: "research" };
    const key = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (armed && map[e.key]) { go(map[e.key]); armed = false; return; }
      armed = e.key === "g";
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [go]);

  if (!state) {
    return <div className="ql-loading">{error ? <>Cannot reach the Quant Lab API — {error}</> : <>Loading PRISMS Quant Lab…</>}</div>;
  }

  return (
    <div className="ql-app">
      <Rail />
      <main className="ql-stage">
        <ErrorBoundary resetKey={view}>
        {view === "optimize" ? (
          <OptimizationView />
        ) : (
          <Suspense fallback={<div className="ql-view"><Spinner label="Loading module…" /></div>}>
            {view === "overview" && <OverviewView />}
            {view === "backtest" && <BacktestView />}
            {view === "walkforward" && <WalkForwardView />}
            {view === "strategies" && <StrategiesView />}
            {view === "data" && <DataView />}
            {view === "portfolio" && <PortfolioView />}
            {view === "paper" && <PaperView />}
            {view === "experiments" && <ExperimentsView />}
            {view === "research" && <ResearchView />}
            {view === "eslive" && <EsLiveView />}
            {view === "esoptions" && <EsOptionsView />}
            {view === "esquant" && <EsQuantView />}
          </Suspense>
        )}
        </ErrorBoundary>
      </main>
      {error && <div className="ql-offline">Connection lost — retrying… ({error})</div>}
      {dragging && (
        <div className="ql-drop">
          <div>Drop CSV / Parquet to import<br /><small>columns: timestamp, symbol, open, high, low, close, volume</small></div>
        </div>
      )}
    </div>
  );
}
