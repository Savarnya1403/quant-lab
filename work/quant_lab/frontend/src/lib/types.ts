export type MetricKey = "sharpe" | "drawdown" | "car";

export interface Kpi {
  completed: number;
  failed: number;
  running: number;
  in_queue: number;
  total: number;
  average_length: string;
  total_runtime: string;
  qcc_consumed: number;
}

export interface ParamCfg {
  name: string;
  key: string;
  min: number;
  max: number;
  step: number;
  values?: number[];
}

export interface Constraint {
  metric: string;
  op: string;
  value: number;
}

export interface Config {
  strategy: string;
  objective: string;
  direction: "max" | "min";
  strategy_name: string;
  strategy_key: string;
  data_source: string;
  parameters: ParamCfg[];
  constraints: Constraint[];
}

export interface Run {
  id: number;
  params: Record<string, number>;
  status: "completed" | "failed";
  metrics: Record<string, number | null>;
  constraints_ok: boolean;
  runtime_s: number;
  equity: number[];
  error?: string;
}

export interface Axis {
  key: string;
  name: string;
  values: number[];
}

export interface Heatmaps {
  x: Axis;
  y: Axis;
  run_ids: (number | null)[][];
  sharpe: (number | null)[][];
  drawdown: (number | null)[][];
  car: (number | null)[][];
}

export interface QuantState {
  version: number;
  status: "Completed" | "Running" | "Failed" | "Idle";
  kpi: Kpi;
  config: Config;
  dates: string[];
  runs: Run[];
  heatmaps: Heatmaps;
  best: { id: number; params: Record<string, number>; value: number; metric: string } | null;
  result_strategy_key?: string;
  result_data_source?: string;
  benchmark?: { name: string; equity: number[] };
  oos_start?: string | null;
  diagnostics?: Diagnostics;
  lookahead?: { ok: boolean | null; checked?: number; mismatches?: string[] };
  provenance?: Record<string, any>;
  busy?: boolean;
  error?: string;
  seeded?: boolean;
}

export type PanelId = "equity" | "sharpe" | "drawdown" | "car";

export const METRIC_LABEL: Record<string, string> = {
  sharpe: "Sharpe Ratio",
  drawdown: "Drawdown",
  car: "Compounding Annual Return",
  sortino: "Sortino Ratio",
  volatility: "Annual Volatility",
  calmar: "Calmar Ratio",
  total_return: "Total Return",
};

export interface Diagnostics {
  n_trials?: number;
  deflated_sharpe?: number | null;
  expected_max_sharpe?: number | null;
  pbo?: number | null;
  pbo_combinations?: number;
  best_psr?: number | null;
  best_sharpe_ci?: (number | null)[];
  best_breakeven_bps?: number | null;
  best_turnover?: number | null;
  oos_start?: string;
  is_best?: { id: number; params: Record<string, number>; is_sharpe: number; oos_sharpe: number; oos_rank: number; of: number };
  is_oos_rank_corr?: number | null;
  plateau_best?: { id: number; params: Record<string, number>; neighbourhood_mean: number; value: number } | null;
  benchmark?: { name: string; sharpe?: number; drawdown?: number; car?: number; final_equity?: number };
  verdict?: string;
  error?: string;
}
