import type { NavPoint } from "../../types";

export type OptimizeStrategyKey = "min_volatility" | "max_sharpe" | "hrp";

export type OptimizeStrategySuccess = {
  available: true;
  label: string;
  weights: Record<string, number>;
  expectedReturnPct: number;
  volatilityPct: number;
  sharpe: number | null;
  riskContributions: Record<string, number> | null;
};

export type OptimizeStrategyUnavailable = {
  available: false;
  label: string;
  reason: string;
};

export type OptimizeStrategyResult =
  | OptimizeStrategySuccess
  | OptimizeStrategyUnavailable;

export type OptimizeCurrentResult = {
  label: string;
  weights: Record<string, number>;
  expectedReturnPct: number;
  volatilityPct: number;
  sharpe: number | null;
  riskContributions: Record<string, number> | null;
};

export type OptimizeResponse = {
  alignedDays: number;
  startDate: string;
  endDate: string;
  rfAnnual: number;
  current: OptimizeCurrentResult | null;
  strategies: Record<OptimizeStrategyKey, OptimizeStrategyResult>;
};

export type OptimizeRequest = {
  series: Record<string, NavPoint[]>;
  rfAnnual: number;
  currentWeights?: Record<string, number>;
  bounds?: { minWeight: number; maxWeight: number };
};

export async function postOptimize(
  request: OptimizeRequest,
): Promise<OptimizeResponse> {
  const res = await fetch("/api/optimize", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg =
      (typeof json.detail === "string" && json.detail) ||
      (typeof json.message === "string" && json.message) ||
      "Optimization failed.";
    throw new Error(msg);
  }
  return json as OptimizeResponse;
}
