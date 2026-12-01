import { bench, describe, vi } from "vitest";
import { backtestBasket } from "../src/lib/backtest/performance";
import {
  buildPositions,
  growthSeries,
  portfolioTotals,
  unitsByInstrument,
  xirrPercent,
} from "../src/lib/portfolio/returns";
import {
  buildPortfolioBasket,
  loadCachedPortfolioNav,
  navPointOnOrBefore,
} from "../src/lib/portfolio/portfolioNav";
import {
  assetMeters,
  benchmarkForResult,
  concentrationFromHoldings,
  equityMeters,
  overlapForBasket,
  redFlags,
  topSectorMeters,
} from "../src/lib/portfolioDetails";
import { summarizeCommission, valuesForCommission } from "../src/lib/portfolio/commission";
import type { InsightHolding, OverlapName } from "../src/lib/api/insights";
import {
  BENCH_FAST,
  BENCH_HEAVY,
  REALISTIC,
  basketNavs,
  consume,
  makeCommissionRows,
  makePortfolioFixture,
  makeUniverse,
} from "./fixtures";

const { fetchNavMock, cacheMemory } = vi.hoisted(() => ({
  fetchNavMock: vi.fn(),
  cacheMemory: new Map<string, unknown>(),
}));

vi.mock("../src/lib/api/nav", () => ({
  fetchNav: (...args: unknown[]) => fetchNavMock(...args),
}));

vi.mock("idb-keyval", () => ({
  get: async (key: string) => cacheMemory.get(key) ?? undefined,
  set: async (key: string, value: unknown) => {
    cacheMemory.set(key, value);
  },
}));

const realistic = makePortfolioFixture({ instrumentCount: 10, years: 15 });
const stress = makePortfolioFixture({ instrumentCount: 100, years: 15 });
const realisticPositions = buildPositions(realistic.transactions);
const stressPositions = buildPositions(stress.transactions);

describe("portfolio returns and XIRR", () => {
  bench(
    "buildPositions+units realistic: 10 funds x 15y monthly tx",
    () => {
      consume(buildPositions(realistic.transactions));
      consume(unitsByInstrument(realistic.transactions));
    },
    BENCH_FAST,
  );

  bench(
    "buildPositions+units stress: 100 funds x 15y monthly tx (10x)",
    () => {
      consume(buildPositions(stress.transactions));
      consume(unitsByInstrument(stress.transactions));
    },
    BENCH_FAST,
  );

  bench(
    "xirrPercent realistic: whole 15y portfolio",
    () => {
      consume(
        xirrPercent(
          realistic.transactions,
          [...realistic.values.values()].reduce((a, b) => a + b, 0),
          realistic.asOf,
        ),
      );
    },
    BENCH_FAST,
  );

  bench(
    "xirrPercent stress: whole 15y portfolio, 10x tx",
    () => {
      consume(
        xirrPercent(
          stress.transactions,
          [...stress.values.values()].reduce((a, b) => a + b, 0),
          stress.asOf,
        ),
      );
    },
    BENCH_FAST,
  );

  bench(
    "portfolioTotals realistic",
    () => {
      consume(
        portfolioTotals(
          realistic.transactions,
          realisticPositions,
          realistic.values,
          realistic.asOf,
        ),
      );
    },
    BENCH_FAST,
  );

  bench(
    "portfolioTotals stress (10x)",
    () => {
      consume(
        portfolioTotals(
          stress.transactions,
          stressPositions,
          stress.values,
          stress.asOf,
        ),
      );
    },
    BENCH_FAST,
  );

  bench(
    "growthSeries realistic: 10 funds x 15y NAV",
    () => {
      consume(
        growthSeries(
          realistic.transactions,
          realistic.navByCode,
          realistic.codeByInstrument,
          realistic.snapshotValue,
          realistic.firstTxDateByInstrument,
        ),
      );
    },
    BENCH_FAST,
  );

  bench(
    "growthSeries stress: 100 funds x 15y NAV (10x)",
    () => {
      consume(
        growthSeries(
          stress.transactions,
          stress.navByCode,
          stress.codeByInstrument,
          stress.snapshotValue,
          stress.firstTxDateByInstrument,
        ),
      );
    },
    BENCH_HEAVY,
  );
});

describe("portfolio NAV series", () => {
  const points = realistic.navByCode.get("PF0")!;
  const lookupDates = Array.from({ length: 1000 }, (_, i) =>
    points[Math.floor((i / 1000) * (points.length - 1))]!.date,
  );
  const stressLookupDates = Array.from({ length: 10000 }, (_, i) =>
    points[Math.floor((i / 10000) * (points.length - 1))]!.date,
  );
  const cachedNavs = Object.fromEntries(realistic.navByCode);
  const portfolioCodes = [...realistic.codeByInstrument.values()];
  const coldCodes = portfolioCodes.map((_, i) => `COLD${i}`);
  const coldNavs = Object.fromEntries(
    coldCodes.map((code, i) => [code, cachedNavs[`PF${i}`] ?? []]),
  );
  for (const code of portfolioCodes) {
    cacheMemory.set(`nav:${code}`, {
      points: cachedNavs[code] ?? [],
      writtenAt: Date.now(),
    });
  }
  fetchNavMock.mockImplementation(async (codes: string[]) =>
    Object.fromEntries(
      codes.map((code) => [code, coldNavs[code] ?? cachedNavs[code] ?? []]),
    ),
  );

  bench(
    "navPointOnOrBefore realistic: 1000 lookups x 15y series",
    () => {
      for (const date of lookupDates) consume(navPointOnOrBefore(points, date));
    },
    BENCH_FAST,
  );

  bench(
    "navPointOnOrBefore stress: 10000 lookups x 15y series (10x)",
    () => {
      for (const date of stressLookupDates) consume(navPointOnOrBefore(points, date));
    },
    BENCH_FAST,
  );

  bench(
    "loadCachedPortfolioNav cold realistic: 10 funds x 15y",
    async () => {
      for (const code of coldCodes) cacheMemory.delete(`nav:${code}`);
      consume(
        await loadCachedPortfolioNav(coldCodes, "2010-01-04", realistic.asOf),
      );
    },
    BENCH_HEAVY,
  );

  bench(
    "loadCachedPortfolioNav warm-cache realistic: 10 funds x 15y",
    async () => {
      consume(
        await loadCachedPortfolioNav(portfolioCodes, "2010-01-04", realistic.asOf),
      );
    },
    BENCH_FAST,
  );

  const holdings100 = Array.from({ length: 100 }, (_, i) => ({
    schemeCode: `PF${i % 10}`,
    schemeName: `Fund ${i % 10}`,
    isin: null,
    value: 1000 + i,
  }));
  const holdings1000 = Array.from({ length: 1000 }, (_, i) => ({
    schemeCode: `PF${i % 100}`,
    schemeName: `Fund ${i % 100}`,
    isin: null,
    value: 1000 + i,
  }));

  bench(
    "buildPortfolioBasket realistic: 100 holding rows",
    () => {
      consume(buildPortfolioBasket(holdings100, []));
    },
    BENCH_FAST,
  );

  bench(
    "buildPortfolioBasket stress: 1000 holding rows (10x)",
    () => {
      consume(buildPortfolioBasket(holdings1000, []));
    },
    BENCH_FAST,
  );
});

describe("portfolio details", () => {
  const universe = makeUniverse(REALISTIC);
  const basket = universe.baskets[0]!;
  const result = backtestBasket(
    basket,
    basketNavs(basket, universe.navs),
    universe.settings,
  );
  const benchNav = universe.navs.F19!;
  const run = {
    mode: "lumpsum" as const,
    amount: universe.settings.amount,
    startIso: universe.startIso,
    endIso: universe.endIso,
  };
  const holdings: InsightHolding[] = Array.from({ length: 500 }, (_, i) => ({
    isin: `IN${i}`,
    name: `Holding ${i}`,
    weight: 0.2 + (i % 23) * 0.03,
  }));
  const overlapNames: Record<string, OverlapName[]> = {};
  const overlap: Record<string, number> = {};
  for (let i = 0; i < 100; i++) {
    const key = `focus|other-${i}`;
    overlap[key] = (i * 1.7) % 80;
    overlapNames[key] = holdings.slice(0, 20).map((h) => ({
      isin: h.isin,
      name: h.name,
      weightA: h.weight,
      weightB: h.weight / 2,
      minWeight: h.weight / 2,
    }));
  }
  const basketsMeta = Array.from({ length: 100 }, (_, i) => ({
    id: `other-${i}`,
    name: `Other ${i}`,
    color: "#000",
    active: true,
    funds: [],
  }));
  const equity = { large: 45, mid: 30, small: 20, unclassified: 5 };
  const sector = {
    financials: 31,
    technology: 22,
    energy: 12,
    healthcare: 9,
    industrial: 8,
    other: 18,
  };
  const asset = { equity: 91, debt: 5, cash: 4 };

  bench(
    "benchmarkForResult realistic: 15y benchmark SIP/lumpsum batch 10",
    () => {
      for (let i = 0; i < 10; i++) consume(benchmarkForResult(result, benchNav, run));
    },
    BENCH_HEAVY,
  );

  bench(
    "concentration/meters/overlap/redFlags realistic batch 100",
    () => {
      for (let i = 0; i < 100; i++) {
        const concentration = concentrationFromHoldings(holdings);
        const sectors = topSectorMeters(sector);
        const equityRows = equityMeters(equity);
        consume(assetMeters(asset));
        const rows = overlapForBasket("focus", overlap, overlapNames, [
          { id: "focus", name: "Focus", color: "#000", active: true, funds: [] },
          ...basketsMeta,
        ]);
        consume(redFlags({ overlap: rows, sectors, equity: equityRows }));
        consume(concentration);
      }
    },
    BENCH_FAST,
  );
});

describe("commission check", () => {
  const rows100 = makeCommissionRows(100);
  const rows1000 = makeCommissionRows(1000);
  const values100 = new Map(rows100.map((row, i) => [row.instrumentId, 10000 + i * 37]));
  const values1000 = new Map(rows1000.map((row, i) => [row.instrumentId, 10000 + i * 37]));
  const valuation100 = new Map(rows100.map((row) => [row.instrumentId, row.schemeCode!]));
  const valuation1000 = new Map(rows1000.map((row) => [row.instrumentId, row.schemeCode!]));
  const backed100 = new Set(rows100.map((row) => row.schemeCode!));
  const backed1000 = new Set(rows1000.map((row) => row.schemeCode!));

  bench(
    "commission summarize realistic: 100 rows",
    () => {
      consume(
        summarizeCommission(
          rows100,
          valuesForCommission(rows100, values100, valuation100, backed100),
        ),
      );
    },
    BENCH_FAST,
  );

  bench(
    "commission summarize stress: 1000 rows (10x)",
    () => {
      consume(
        summarizeCommission(
          rows1000,
          valuesForCommission(rows1000, values1000, valuation1000, backed1000),
        ),
      );
    },
    BENCH_FAST,
  );
});
