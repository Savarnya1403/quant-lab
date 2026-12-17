import Heatmap from "./Heatmap";
import type { Diagnostics, Heatmaps, MetricKey, PanelId, Run } from "../lib/types";

interface Props {
  heatmaps: Heatmaps;
  visible: Record<PanelId, boolean>;
  selectedId: number | null;
  emphasis: PanelId | null;
  onSelect: (id: number | null) => void;
  onClose: (id: PanelId) => void;
  runs: Run[];
  bestId?: number | null;
  diagnostics?: Diagnostics;
}

const METRICS: MetricKey[] = ["sharpe", "drawdown", "car"];

export default function HeatmapGrid({ heatmaps, visible, selectedId, emphasis, onSelect, onClose, runs, bestId, diagnostics }: Props) {
  const shown = METRICS.filter((m) => visible[m]);
  if (!shown.length) return null;
  return (
    <div className="ql-heatgrid" style={{ gridTemplateColumns: `repeat(${shown.length}, minmax(0, 1fr))` }}>
      {shown.map((m) => (
        <Heatmap
          key={m}
          metric={m}
          heatmaps={heatmaps}
          selectedId={selectedId}
          onSelect={onSelect}
          onClose={() => onClose(m)}
          emphasized={emphasis === m}
          runs={runs}
          bestId={bestId}
          diagnostics={diagnostics}
        />
      ))}
    </div>
  );
}
