import { useEffect, useState } from "react";
import KpiBar from "../components/KpiBar";
import EquityChart from "../components/EquityChart";
import HeatmapGrid from "../components/HeatmapGrid";
import RightSidebar from "../components/RightSidebar";
import { useApp } from "../lib/store";
import type { PanelId } from "../lib/types";

const ALL_VISIBLE: Record<PanelId, boolean> = { equity: true, sharpe: true, drawdown: true, car: true };

export default function OptimizationView() {
  const { state, notify } = useApp();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [visible, setVisible] = useState(ALL_VISIBLE);
  const [hover, setHover] = useState<PanelId | null>(null);

  useEffect(() => {
    if (state?.status === "Running") setSelectedId(null);
  }, [state?.status]);

  if (!state) return null;
  const toggle = (id: PanelId) => setVisible((v) => ({ ...v, [id]: !v[id] }));
  const hide = (id: PanelId) => setVisible((v) => ({ ...v, [id]: false }));
  const anyHeat = visible.sharpe || visible.drawdown || visible.car;

  return (
    <div className="ql-opt">
      <KpiBar kpi={state.kpi} />
      <div className="ql-main">
        <div className="ql-left">
          {visible.equity && (
            <div className={`ql-slot ql-slot--equity ${anyHeat ? "" : "is-full"} ${hover === "equity" ? "is-emphasized" : ""}`}>
              <EquityChart benchmark={state.benchmark} oosStart={state.oos_start} dates={state.dates} runs={state.runs}
                heatmaps={state.heatmaps} selectedId={selectedId} onSelect={setSelectedId} onClose={() => hide("equity")} />
            </div>
          )}
          {anyHeat && (
            <div className={`ql-slot ql-slot--heat ${visible.equity ? "" : "is-full"}`}>
              <HeatmapGrid heatmaps={state.heatmaps} visible={visible} selectedId={selectedId} emphasis={hover}
                onSelect={setSelectedId} onClose={hide} runs={state.runs} bestId={state.best?.id ?? null} diagnostics={state.diagnostics} />
            </div>
          )}
          {!visible.equity && !anyHeat && (
            <div className="ql-empty">All charts hidden — re-enable them under <b>Parameter Chart</b>.</div>
          )}
        </div>
        <RightSidebar state={state} visible={visible} onToggle={toggle} onShowAll={() => setVisible(ALL_VISIBLE)}
          onHover={setHover} notify={notify} selectedId={selectedId} />
      </div>
    </div>
  );
}
