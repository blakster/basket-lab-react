import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useMemo, useState } from "react";
import {
  postOptimize,
  type OptimizeStrategyKey,
  type OptimizeStrategyResult,
} from "../lib/api/optimize";
import {
  formatMetricPct as formatPct,
  formatMetricRatio as formatFixed,
} from "../lib/backtest/metrics";
import type { Basket, NavPoint } from "../types";

const STRATEGY_ORDER: Array<{ key: OptimizeStrategyKey; shortLabel: string }> = [
  { key: "min_volatility", shortLabel: "Min Vol" },
  { key: "max_sharpe", shortLabel: "Max Sharpe" },
  { key: "hrp", shortLabel: "HRP" },
];

function shortFundName(name: string): string {
  const trimmed = name.split(" - ")[0]?.trim() || name.trim();
  return trimmed.length > 26 ? `${trimmed.slice(0, 25)}…` : trimmed;
}

function WeightChips({
  funds,
  weights,
  riskContributions,
}: {
  funds: Basket["funds"];
  weights: Record<string, number>;
  riskContributions: Record<string, number> | null;
}) {
  return (
    <ul className="optimize-weights">
      {funds.map((fund) => {
        const w = weights[fund.schemeCode] ?? 0;
        const rc = riskContributions?.[fund.schemeCode];
        return (
          <li key={fund.schemeCode} className="optimize-weight-chip">
            <span className="optimize-fund-label" title={fund.schemeName}>
              {shortFundName(fund.schemeName)}
            </span>
            <span className="optimize-fund-pct">{w.toFixed(1)}%</span>
            {rc != null && (
              <span className="optimize-fund-risk" title="Share of portfolio variance">
                ({rc.toFixed(0)}% risk)
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function OptimizePanel({
  basket,
  navByCode,
  startIso,
  endIso,
  rfAnnual,
  onApplyWeights,
  onCompareStrategy,
}: {
  basket: Basket;
  navByCode: Record<string, NavPoint[]>;
  startIso: string;
  endIso: string;
  rfAnnual: number;
  onApplyWeights?: (weights: Record<string, number>) => void;
  onCompareStrategy?: (
    shortLabel: string,
    strategyKey: OptimizeStrategyKey,
    weights: Record<string, number>,
  ) => void;
}) {
  const [appliedKey, setAppliedKey] = useState<OptimizeStrategyKey | null>(null);

  const weightedFunds = useMemo(
    () => basket.funds.filter((f) => f.weight > 0),
    [basket.funds],
  );

  const slicedSeries = useMemo(() => {
    const out: Record<string, NavPoint[]> = {};
    for (const fund of weightedFunds) {
      const raw = navByCode[fund.schemeCode] ?? [];
      out[fund.schemeCode] = raw.filter(
        (p) => p.date >= startIso && p.date <= endIso,
      );
    }
    return out;
  }, [weightedFunds, navByCode, startIso, endIso]);

  const hasEnoughFunds = weightedFunds.length >= 2;
  const hasAllNav =
    hasEnoughFunds &&
    weightedFunds.every((f) => (slicedSeries[f.schemeCode]?.length ?? 0) >= 2);

  const requestSignature = useMemo(
    () =>
      weightedFunds
        .map((f) => {
          const pts = slicedSeries[f.schemeCode] ?? [];
          const first = pts[0]?.date ?? "";
          const last = pts.at(-1)?.date ?? "";
          return `${f.schemeCode}:${f.weight}:${pts.length}:${first}:${last}`;
        })
        .join("|"),
    [weightedFunds, slicedSeries],
  );

  const currentWeights = useMemo(
    () =>
      Object.fromEntries(
        weightedFunds.map((f) => [f.schemeCode, f.weight]),
      ),
    [weightedFunds],
  );

  const query = useQuery({
    queryKey: [
      "optimize",
      basket.id,
      requestSignature,
      startIso,
      endIso,
      rfAnnual,
    ],
    queryFn: () =>
      postOptimize({
        series: slicedSeries,
        rfAnnual,
        currentWeights,
      }),
    enabled: hasAllNav,
    retry: false,
    staleTime: 60_000,
  });

  if (!hasEnoughFunds) {
    return (
      <p className="insight-empty">Add at least 2 funds to optimize weights.</p>
    );
  }

  if (!hasAllNav) {
    return (
      <p className="insight-empty">
        Run Compare to load NAV before optimizing weights.
      </p>
    );
  }

  if (query.isLoading) {
    return (
      <p className="insight-empty" role="status">
        Computing optimal mixes…
      </p>
    );
  }

  if (query.isError) {
    return (
      <p className="insight-empty" role="status">
        {query.error instanceof Error && query.error.message
          ? query.error.message
          : "Optimization unavailable."}
      </p>
    );
  }

  const data = query.data;
  if (!data) return null;

  return (
    <div className="optimize-desk">
      <p className="optimize-meta insight-empty">
        {data.alignedDays} overlapping days ({data.startDate} to {data.endDate}) ·
        rf = {(data.rfAnnual * 100).toFixed(1)}% · Ledoit-Wolf shrinkage
      </p>
      <div className="table-scroll surface-raised">
        <Table className="insight-table optimize-table">
          <TableHeader>
            <TableRow>
              <TableHead>Mix</TableHead>
              <TableHead className="text-right">Return</TableHead>
              <TableHead className="text-right">Vol</TableHead>
              <TableHead className="text-right">Sharpe</TableHead>
              <TableHead>Weights &amp; risk share</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.current && (
              <TableRow>
                <TableCell>{data.current.label}</TableCell>
                <TableCell className="text-right">
                  {formatPct(data.current.expectedReturnPct)}
                </TableCell>
                <TableCell className="text-right">
                  {formatPct(data.current.volatilityPct)}
                </TableCell>
                <TableCell className="text-right">
                  {data.current.sharpe != null
                    ? formatFixed(data.current.sharpe)
                    : "—"}
                </TableCell>
                <TableCell>
                  <WeightChips
                    funds={weightedFunds}
                    weights={data.current.weights}
                    riskContributions={data.current.riskContributions}
                  />
                </TableCell>
                <TableCell className="text-right num-empty">Current</TableCell>
              </TableRow>
            )}
            {STRATEGY_ORDER.map(({ key, shortLabel }) => {
              const row: OptimizeStrategyResult | undefined =
                data.strategies[key];
              if (!row) return null;
              if (!row.available) {
                return (
                  <TableRow key={key}>
                    <TableCell>{row.label}</TableCell>
                    <TableCell colSpan={5} className="num-empty">
                      {row.reason}
                    </TableCell>
                  </TableRow>
                );
              }
              return (
                <TableRow key={key}>
                  <TableCell>{row.label}</TableCell>
                  <TableCell className="text-right">
                    {formatPct(row.expectedReturnPct)}
                  </TableCell>
                  <TableCell className="text-right">
                    {formatPct(row.volatilityPct)}
                  </TableCell>
                  <TableCell className="text-right">
                    {row.sharpe != null ? formatFixed(row.sharpe) : "—"}
                  </TableCell>
                  <TableCell>
                    <WeightChips
                      funds={weightedFunds}
                      weights={row.weights}
                      riskContributions={row.riskContributions}
                    />
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="optimize-actions">
                      {onApplyWeights && (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => {
                            onApplyWeights(row.weights);
                            setAppliedKey(key);
                          }}
                        >
                          {appliedKey === key ? "Applied" : "Apply weights"}
                        </Button>
                      )}
                      {onCompareStrategy && (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() =>
                            onCompareStrategy(shortLabel, key, row.weights)
                          }
                        >
                          Compare
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
