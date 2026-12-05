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
import { useMemo } from "react";
import { fetchNav } from "../lib/api/nav";
import {
  postOptimize,
  type OptimizeStrategyKey,
  type OptimizeStrategyResult,
} from "../lib/api/optimize";
import {
  isNavCacheFresh,
  mergeNavPoints,
  readNavCacheEntry,
  writeNavCache,
  type NavCacheEntry,
} from "../lib/navCache";
import {
  firstIso,
  lastIso,
  navSeriesCoversRange,
  navSeriesOverlapsRange,
} from "../lib/series";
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

function sliceRange(points: NavPoint[], startIso: string, endIso: string): NavPoint[] {
  return points.filter((p) => p.date >= startIso && p.date <= endIso);
}

function candidateCacheUsable(
  entry: NavCacheEntry,
  since: string,
  to: string,
): boolean {
  if (!navSeriesCoversRange(entry.points, since, to)) return false;
  const min = firstIso(entry.points);
  const max = lastIso(entry.points);
  const freshSince = since < min ? min : since;
  const freshTo = to > max ? max : to;
  return isNavCacheFresh(entry.points, freshSince, freshTo, entry.writtenAt);
}

function hashNavPoints(points: NavPoint[]): string {
  let h = 0x811c9dc5;
  for (const p of points) {
    for (let i = 0; i < p.date.length; i++) {
      h ^= p.date.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    const navStr = String(p.nav);
    for (let i = 0; i < navStr.length; i++) {
      h ^= navStr.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
  }
  return (h >>> 0).toString(36);
}

function truncateText(text: string, maxLen: number): string {
  return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
}

function baseSchemeName(name: string): string {
  return name.split(" - ")[0]?.trim() || name.trim();
}

function buildFundLabels(funds: Basket["funds"]): Map<string, string> {
  const baseCounts = new Map<string, number>();
  const fullCounts = new Map<string, number>();
  for (const f of funds) {
    const base = baseSchemeName(f.schemeName);
    baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1);
    const full = f.schemeName.trim();
    fullCounts.set(full, (fullCounts.get(full) ?? 0) + 1);
  }
  const labels = new Map<string, string>();
  for (const f of funds) {
    const base = baseSchemeName(f.schemeName);
    const full = f.schemeName.trim();
    let label: string;
    if ((baseCounts.get(base) ?? 0) > 1) {
      const parts = full.split(" - ").map((s) => s.trim()).filter(Boolean);
      const suffix = parts.slice(1).join(" · ");
      label = suffix
        ? `${truncateText(base, 20)} · ${truncateText(suffix, 20)}`
        : truncateText(full, 40);
    } else {
      label = truncateText(base, 26);
    }
    if ((fullCounts.get(full) ?? 0) > 1) {
      label = `${label} (${f.schemeCode})`;
    }
    labels.set(f.schemeCode, label);
  }
  return labels;
}

function weightsMatchBasket(
  funds: Basket["funds"],
  weights: Record<string, number>,
): boolean {
  return funds.every(
    (f) => Math.abs((weights[f.schemeCode] ?? 0) - f.weight) < 0.01,
  );
}

function WeightChips({
  funds,
  labelsByCode,
  weights,
  riskContributions,
}: {
  funds: Basket["funds"];
  labelsByCode: Map<string, string>;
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
              {labelsByCode.get(fund.schemeCode) ?? fund.schemeCode}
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
  const funds = basket.funds;
  const labelsByCode = useMemo(() => buildFundLabels(funds), [funds]);
  const hasLockedFunds = funds.some((f) => f.locked);

  const propSliced = useMemo(() => {
    const out: Record<string, NavPoint[]> = {};
    for (const fund of funds) {
      out[fund.schemeCode] = sliceRange(
        navByCode[fund.schemeCode] ?? [],
        startIso,
        endIso,
      );
    }
    return out;
  }, [funds, navByCode, startIso, endIso]);

  const weightedFunds = useMemo(
    () => funds.filter((f) => f.weight > 0),
    [funds],
  );
  const hasEnoughFunds = funds.length >= 2;
  const hasBaseNav =
    hasEnoughFunds &&
    (weightedFunds.length > 0
      ? weightedFunds.every((f) => (propSliced[f.schemeCode]?.length ?? 0) >= 2)
      : funds.some((f) => (propSliced[f.schemeCode]?.length ?? 0) >= 2));

  const missingCandidateCodes = useMemo(
    () =>
      hasBaseNav
        ? funds
            .filter((f) => (propSliced[f.schemeCode]?.length ?? 0) < 2)
            .map((f) => f.schemeCode)
        : [],
    [hasBaseNav, funds, propSliced],
  );

  const candidateNavQuery = useQuery({
    queryKey: ["optimize-candidate-nav", missingCandidateCodes, startIso, endIso],
    queryFn: async () => {
      const resolved: Record<string, NavPoint[]> = {};
      const entries = new Map<string, NavCacheEntry | null>();
      const toFetch: string[] = [];
      await Promise.all(
        missingCandidateCodes.map(async (code) => {
          const entry = await readNavCacheEntry(code).catch(() => null);
          entries.set(code, entry);
          if (entry && candidateCacheUsable(entry, startIso, endIso)) {
            const sliced = sliceRange(entry.points, startIso, endIso);
            if (sliced.length >= 2) {
              resolved[code] = sliced;
              return;
            }
          }
          toFetch.push(code);
        }),
      );
      if (toFetch.length > 0) {
        const fetched = await fetchNav(toFetch, startIso, endIso);
        await Promise.all(
          toFetch.map(async (code) => {
            const points = fetched[code] ?? [];
            const prev = entries.get(code);
            if (points.length > 0) {
              const merged = mergeNavPoints(prev?.points ?? [], points);
              await writeNavCache(code, merged).catch(() => {});
              resolved[code] = sliceRange(merged, startIso, endIso);
            } else if (prev && navSeriesOverlapsRange(prev.points, startIso, endIso)) {
              resolved[code] = sliceRange(prev.points, startIso, endIso);
            } else {
              resolved[code] = [];
            }
          }),
        );
      }
      return resolved;
    },
    enabled: hasBaseNav && missingCandidateCodes.length > 0,
    retry: 1,
    staleTime: 60_000,
  });

  const slicedSeries = useMemo(() => {
    const out: Record<string, NavPoint[]> = {};
    const extra = candidateNavQuery.data;
    for (const fund of funds) {
      const fromProp = propSliced[fund.schemeCode] ?? [];
      out[fund.schemeCode] =
        fromProp.length >= 2 ? fromProp : (extra?.[fund.schemeCode] ?? fromProp);
    }
    return out;
  }, [funds, propSliced, candidateNavQuery.data]);

  const hasAllNav =
    hasBaseNav &&
    funds.every((f) => (slicedSeries[f.schemeCode]?.length ?? 0) >= 2);

  const requestSignature = useMemo(
    () =>
      funds
        .map((f) => {
          const pts = slicedSeries[f.schemeCode] ?? [];
          return `${f.schemeCode}:${f.weight}:${pts.length}:${hashNavPoints(pts)}`;
        })
        .join("|"),
    [funds, slicedSeries],
  );

  const currentWeights = useMemo(
    () =>
      Object.fromEntries(funds.map((f) => [f.schemeCode, f.weight])),
    [funds],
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

  if (!hasBaseNav) {
    return (
      <p className="insight-empty">
        Run Compare to load NAV before optimizing weights.
      </p>
    );
  }

  if (missingCandidateCodes.length > 0 && candidateNavQuery.isLoading) {
    return (
      <p className="insight-empty" role="status">
        Loading fund NAV…
      </p>
    );
  }

  if (missingCandidateCodes.length > 0 && candidateNavQuery.isError) {
    return (
      <p className="insight-empty" role="status">
        Could not load candidate fund NAV.
      </p>
    );
  }

  if (!hasAllNav) {
    return (
      <p className="insight-empty">
        Not enough NAV history for all basket funds in this window.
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
        {hasLockedFunds && onApplyWeights
          ? " · Applying a mix unlocks pinned weights"
          : ""}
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
                    funds={funds}
                    labelsByCode={labelsByCode}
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
              const isApplied = weightsMatchBasket(funds, row.weights);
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
                      funds={funds}
                      labelsByCode={labelsByCode}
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
                          title={
                            hasLockedFunds
                              ? "Replaces all fund weights and unlocks pinned funds"
                              : undefined
                          }
                          onClick={() => onApplyWeights(row.weights)}
                        >
                          {isApplied ? "Applied" : "Apply weights"}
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
