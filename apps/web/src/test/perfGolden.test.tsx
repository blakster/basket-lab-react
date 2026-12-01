import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  basketNavs,
  makeCommissionRows,
  makePortfolioFixture,
  makeTigzigPayload,
  makeUniverse,
  navSeriesFromDates,
  tradingDates,
} from "../../bench/fixtures";
import { fetchNavWithStatus } from "../lib/api/nav";
import { backtestBasket } from "../lib/backtest/performance";
import {
  isNavCacheFresh,
  next2100IstAfterDate,
  nextCalendarDay2100Ist,
} from "../lib/navCache";
import {
  buildPortfolioBasket,
  loadCachedPortfolioNav,
  navPointOnOrBefore,
} from "../lib/portfolio/portfolioNav";
import {
  buildPositions,
  growthSeries,
  portfolioTotals,
  unitsByInstrument,
  xirrPercent,
} from "../lib/portfolio/returns";
import {
  summarizeCommission,
  valuesForCommission,
} from "../lib/portfolio/commission";
import {
  assetMeters,
  benchmarkForResult,
  concentrationFromHoldings,
  equityMeters,
  overlapForBasket,
  redFlags,
  topSectorMeters,
} from "../lib/portfolioDetails";
import { yearlyRanking } from "../lib/ranking";
import {
  alphaBeta,
  correlation,
  dailyTwrs,
  rollingCagr,
  sharpeFromTwrs,
  sortinoFromTwrs,
  volatilityFromTwrs,
} from "../lib/risk";
import { navDatesInRange } from "../lib/series";
import { LabProvider, useLab } from "../state/LabContext";
import type { InsightHolding, OverlapName } from "../lib/api/insights";

const { fetchNavMock, cacheMemory } = vi.hoisted(() => ({
  fetchNavMock: vi.fn(),
  cacheMemory: new Map<string, unknown>(),
}));

vi.mock("../lib/api/nav", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/api/nav")>();
  return {
    ...actual,
    fetchNav: (...args: unknown[]) => fetchNavMock(...args),
  };
});

vi.mock("idb-keyval", () => ({
  get: async (key: string) => cacheMemory.get(key) ?? undefined,
  set: async (key: string, value: unknown) => {
    cacheMemory.set(key, value);
  },
}));

type LabApi = { current: ReturnType<typeof useLab> | null };

function Consumer({ api }: { api: LabApi }) {
  api.current = useLab();
  return null;
}

function jsonNormalize<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function jsonFetch(body: unknown): typeof fetch {
  return (async () => ({
    ok: true,
    json: async () => body,
  })) as unknown as typeof fetch;
}

async function capturePipeline(
  baskets: ReturnType<typeof makeUniverse>["baskets"],
  startIso: string,
  endIso: string,
) {
  window.localStorage.removeItem("basket-lab-v1");
  const api: LabApi = { current: null };
  const mounted = render(
    <LabProvider>
      <Consumer api={api} />
    </LabProvider>,
  );
  act(() => {
    api.current!.setBaskets(baskets);
    api.current!.setSettings({
      mode: "lumpsum",
      amount: 100000,
      period: "Custom",
      customStart: startIso,
      customEnd: endIso,
    });
  });
  await act(async () => {
    await api.current!.runAnalysis();
  });
  const out = {
    results: api.current!.results,
    navByCode: api.current!.navByCode,
    analyzing: api.current!.analyzing,
    status: api.current!.status,
  };
  mounted.unmount();
  return out;
}

async function captureGolden() {
  cacheMemory.clear();
  fetchNavMock.mockReset();
  const universe = makeUniverse({
    basketCount: 3,
    fundsPerBasket: 6,
    fundCount: 8,
    years: 5,
    seed: 4242,
  });
  fetchNavMock.mockImplementation(async (codes: string[]) =>
    Object.fromEntries(codes.map((code) => [code, universe.navs[code] ?? []])),
  );

  const lumpsum = universe.baskets.map((basket) =>
    backtestBasket(basket, basketNavs(basket, universe.navs), universe.settings),
  );
  const sipSettings = { ...universe.settings, mode: "sip" as const, amount: 10000 };
  const sip = universe.baskets.map((basket) =>
    backtestBasket(basket, basketNavs(basket, universe.navs), sipSettings),
  );
  const twrs = sip.map((result) => dailyTwrs(result.series, result.cashflow));
  const numericTwrs = twrs.map((rows) => rows.map((row) => row.r));

  const portfolio = makePortfolioFixture({ instrumentCount: 4, years: 8, seed: 731 });
  const positions = buildPositions(portfolio.transactions);
  const totalValue = [...portfolio.values.values()].reduce((a, b) => a + b, 0);

  const lookupDates = portfolio.navByCode
    .get("PF0")!
    .filter((_, i) => i % 173 === 0)
    .map((point) => point.date);

  cacheMemory.clear();
  const coldPortfolioNav = await loadCachedPortfolioNav(
    ["F0", "F1", "F2"],
    universe.startIso,
    universe.endIso,
  );
  const warmPortfolioNav = await loadCachedPortfolioNav(
    ["F0", "F1", "F2"],
    universe.startIso,
    universe.endIso,
  );

  const holdings100 = Array.from({ length: 100 }, (_, i) => ({
    schemeCode: `F${i % 8}`,
    schemeName: `Fund ${i % 8}`,
    isin: null,
    value: 1000 + i * 13,
  }));

  const insightHoldings: InsightHolding[] = Array.from({ length: 120 }, (_, i) => ({
    isin: `IN${i}`,
    name: `Holding ${i}`,
    weight: 0.2 + (i % 19) * 0.04,
  }));
  const overlapNames: Record<string, OverlapName[]> = {};
  const overlap: Record<string, number> = {};
  for (let i = 0; i < 20; i++) {
    const key = `focus|other-${i}`;
    overlap[key] = (i * 3.7) % 75;
    overlapNames[key] = insightHoldings.slice(0, 10).map((holding) => ({
      isin: holding.isin,
      name: holding.name,
      weightA: holding.weight,
      weightB: holding.weight / 2,
      minWeight: holding.weight / 2,
    }));
  }
  const sector = {
    financials: 31,
    technology: 22,
    energy: 12,
    healthcare: 9,
    industrial: 8,
    other: 18,
  };
  const equity = { large: 45, mid: 30, small: 20, unclassified: 5 };
  const overlapRows = overlapForBasket("focus", overlap, overlapNames, [
    { id: "focus", name: "Focus", color: "#000", active: true, funds: [] },
    ...Array.from({ length: 20 }, (_, i) => ({
      id: `other-${i}`,
      name: `Other ${i}`,
      color: "#000",
      active: true,
      funds: [],
    })),
  ]);

  const commissionRows = makeCommissionRows(40);
  const commissionValues = new Map(
    commissionRows.map((row, i) => [row.instrumentId, 10000 + i * 37]),
  );
  const valuation = new Map(
    commissionRows.map((row) => [row.instrumentId, row.schemeCode!]),
  );
  const backed = new Set(commissionRows.map((row) => row.schemeCode!));
  const adjustedValues = valuesForCommission(
    commissionRows,
    commissionValues,
    valuation,
    backed,
  );

  const payload = makeTigzigPayload({ schemeCount: 5, years: 6, seed: 907 });
  const cacheDates = tradingDates("2010-01-04", 15);
  const cachePoints = navSeriesFromDates(77, cacheDates, 0);
  const cacheNow = Date.parse("2026-01-05T12:00:00Z");

  const pipeline = await capturePipeline(
    universe.baskets,
    universe.startIso,
    universe.endIso,
  );

  return jsonNormalize({
    series: {
      navDatesInRange: navDatesInRange(
        universe.baskets[0]!.funds,
        universe.navs,
        universe.startIso,
        universe.endIso,
      ),
    },
    backtest: {
      lumpsum,
      sip,
    },
    risk: {
      dailyTwrs: twrs,
      stats: numericTwrs.map((returns) => ({
        volatility: volatilityFromTwrs(returns),
        sharpe: sharpeFromTwrs(returns, 0.065),
        sortino: sortinoFromTwrs(returns, 0.065),
      })),
      rollingCagr: sip.map((result, i) =>
        rollingCagr(result.series, twrs[i]!, 252),
      ),
      alphaBeta: alphaBeta(twrs[0]!, twrs[1]!),
      correlation: correlation(twrs[0]!, twrs[1]!),
    },
    ranking: yearlyRanking(sip),
    portfolio: {
      positions: [...positions.entries()],
      units: [...unitsByInstrument(portfolio.transactions).entries()],
      xirrPercent: xirrPercent(portfolio.transactions, totalValue, portfolio.asOf),
      totals: portfolioTotals(
        portfolio.transactions,
        positions,
        portfolio.values,
        portfolio.asOf,
      ),
      growthSeries: growthSeries(
        portfolio.transactions,
        portfolio.navByCode,
        portfolio.codeByInstrument,
        portfolio.snapshotValue,
        portfolio.firstTxDateByInstrument,
      ),
    },
    portfolioNav: {
      lookups: lookupDates.map((date) =>
        navPointOnOrBefore(portfolio.navByCode.get("PF0"), date),
      ),
      cold: coldPortfolioNav,
      warm: warmPortfolioNav,
      basket: buildPortfolioBasket(holdings100, []),
    },
    details: {
      benchmark: benchmarkForResult(lumpsum[0], universe.navs.F7, {
        mode: "lumpsum",
        amount: universe.settings.amount,
        startIso: universe.startIso,
        endIso: universe.endIso,
      }),
      concentration: concentrationFromHoldings(insightHoldings),
      asset: assetMeters({ equity: 91, debt: 5, cash: 4 }),
      equity: equityMeters(equity),
      sectors: topSectorMeters(sector),
      overlap: overlapRows,
      redFlags: redFlags({
        overlap: overlapRows,
        sectors: topSectorMeters(sector),
        equity: equityMeters(equity),
      }),
    },
    commission: {
      values: [...adjustedValues.entries()],
      summary: summarizeCommission(commissionRows, adjustedValues),
    },
    navApi: await fetchNavWithStatus(
      Object.keys(payload.schemes),
      "2010-01-04",
      "2024-12-31",
      jsonFetch(payload),
    ),
    navCache: {
      fresh: isNavCacheFresh(
        cachePoints,
        cacheDates[0]!,
        cacheDates.at(-1)!,
        cacheNow,
        cacheNow,
      ),
      deadline: next2100IstAfterDate(cacheDates[100]!),
      calendarDeadline: nextCalendarDay2100Ist(cacheNow),
    },
    pipeline,
  });
}

function compareGolden(expected: unknown, actual: unknown, path: string, errors: string[]): void {
  if (errors.length >= 30) return;
  if (typeof expected === "number" && typeof actual === "number") {
    if (Number.isInteger(expected) && Number.isInteger(actual)) {
      if (expected !== actual) errors.push(`${path}: integer ${actual} !== ${expected}`);
      return;
    }
    const tolerance = 1e-9 * Math.max(Math.abs(expected), 1e-12);
    if (Math.abs(actual - expected) > tolerance) {
      errors.push(`${path}: float ${actual} differs from ${expected}`);
    }
    return;
  }
  if (
    expected == null ||
    actual == null ||
    typeof expected !== "object" ||
    typeof actual !== "object"
  ) {
    if (expected !== actual) errors.push(`${path}: ${actual} !== ${expected}`);
    return;
  }
  if (Array.isArray(expected) || Array.isArray(actual)) {
    if (!Array.isArray(expected) || !Array.isArray(actual)) {
      errors.push(`${path}: array shape mismatch`);
      return;
    }
    if (actual.length !== expected.length) {
      errors.push(`${path}: length ${actual.length} !== ${expected.length}`);
      return;
    }
    for (let i = 0; i < expected.length; i++) {
      compareGolden(expected[i], actual[i], `${path}[${i}]`, errors);
    }
    return;
  }
  const expectedRecord = expected as Record<string, unknown>;
  const actualRecord = actual as Record<string, unknown>;
  const expectedKeys = Object.keys(expectedRecord).sort();
  const actualKeys = Object.keys(actualRecord).sort();
  if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)) {
    errors.push(`${path}: keys ${actualKeys} !== ${expectedKeys}`);
    return;
  }
  for (const key of expectedKeys) {
    compareGolden(expectedRecord[key], actualRecord[key], `${path}.${key}`, errors);
  }
}

const goldenPath = join(process.cwd(), "src/test/golden/perf-golden.json.gz");

describe("performance golden outputs", () => {
  it("keeps benchmarked outputs identical within float tolerance", async () => {
    const actual = await captureGolden();
    if (process.env.UPDATE_PERF_GOLDEN === "1") {
      mkdirSync(dirname(goldenPath), { recursive: true });
      writeFileSync(goldenPath, gzipSync(JSON.stringify(actual)));
    }
    if (!existsSync(goldenPath)) {
      throw new Error("missing golden file; run UPDATE_PERF_GOLDEN=1 npm test -- perfGolden");
    }
    const expected = JSON.parse(gunzipSync(readFileSync(goldenPath)).toString("utf8"));
    const errors: string[] = [];
    compareGolden(expected, actual, "$", errors);
    expect(errors).toEqual([]);
  }, 20000);
});
