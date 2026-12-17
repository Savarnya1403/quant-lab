import type { Kpi } from "../lib/types";

interface Cell {
  value: string;
  label: string;
  tone: "green" | "muted" | "red" | "blue" | "amber" | "dark";
}

export default function KpiBar({ kpi }: { kpi: Kpi }) {
  const zeroTone = (n: number, active: Cell["tone"]): Cell["tone"] => (n > 0 ? active : "muted");
  const cells: Cell[] = [
    { value: String(kpi.completed), label: "Completed", tone: "green" },
    { value: String(kpi.failed), label: "Failed", tone: zeroTone(kpi.failed, "red") },
    { value: String(kpi.running), label: "Running", tone: zeroTone(kpi.running, "blue") },
    { value: String(kpi.in_queue), label: "In Queue", tone: zeroTone(kpi.in_queue, "amber") },
    { value: kpi.average_length, label: "Average Length", tone: "green" },
    { value: kpi.total_runtime, label: "Total Runtime", tone: "green" },
    { value: String(kpi.total), label: "Total", tone: "green" },
    { value: `${Number(kpi.qcc_consumed ?? 0).toFixed(2)} QCC`, label: "Consumed", tone: "green" },
  ];
  return (
    <header className="ql-kpi">
      {cells.map((c) => (
        <div className="ql-kpi__cell" key={c.label}>
          <div className={`ql-kpi__value ql-tone-${c.tone}`}>{c.value}</div>
          <div className="ql-kpi__label">{c.label}</div>
        </div>
      ))}
    </header>
  );
}
