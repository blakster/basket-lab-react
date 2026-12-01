import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Basket, BacktestResult } from "../types";
import { backtestPlan } from "./backtest/performance";
import {
  assetMeters,
  benchmarkForResult,
  concentrationFromHoldings,
  equityMeters,
  growthFromResult,
  overlapForBasket,
  redFlags,
  topSectorMeters,
  OVERLAP_FLAG,
  SECTOR_FLAG,
  SMALL_FLAG,
} from "./portfolioDetails";

function localIso(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function dailyNav(startIso: string, days: number) {
  const date = new Date(`${startIso}T00:00:00`);
  return Array.from({ length: days }, () => {
    const iso = localIso(date);
    date.setDate(date.getDate() + 1);
    return { date: iso, nav: 10 };
  });
}

function basketOf(code: string): Basket {
  return {
    id: "b",
    name: "B",
    color: "#000",
    active: true,
    funds: [{ schemeCode: code, schemeName: code, isin: null, weight: 100, locked: false }],
  };
}

describe("insight derivation invariants", () => {
  it("TESTED-ONLY: concentration counts all holdings and top10 dominates top5", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            isin: fc.constant(null),
            name: fc.string({ maxLength: 8 }),
            weight: fc.double({ min: 0, max: 100, noNaN: true }),
          }),
          { minLength: 1, maxLength: 30 },
        ),
        (holdings) => {
          const actual = concentrationFromHoldings(holdings)!;
          const sorted = [...holdings].sort((a, b) => b.weight - a.weight);
          expect(actual.count).toBe(holdings.length);
          expect(actual.top10).toBeGreaterThanOrEqual(actual.top5);
          expect(actual.top5).toBeCloseTo(
            sorted.slice(0, 5).reduce((sum, holding) => sum + holding.weight, 0),
            8,
          );
        },
      ),
      { numRuns: 250 },
    );
  });

  it("TESTED-ONLY: mix meters omit nonpositive weights and sort descending with label ties", () => {
    fc.assert(
      fc.property(
        fc.dictionary(fc.string({ minLength: 1, maxLength: 8 }), fc.double({ min: -5, max: 100, noNaN: true })),
        (map) => {
          const actual = assetMeters(map);
          if (!actual) {
            expect(Object.values(map).every((weight) => weight <= 0)).toBe(true);
            return;
          }
          for (const meter of actual) expect(meter.weight).toBeGreaterThan(0);
          for (let index = 1; index < actual.length; index++) {
            const left = actual[index - 1]!;
            const right = actual[index]!;
            expect(
              left.weight > right.weight ||
                (left.weight === right.weight && left.label.localeCompare(right.label) <= 0),
            ).toBe(true);
          }
        },
      ),
      { numRuns: 250 },
    );
  });

  it("TESTED-ONLY: equity meters keep canonical order rather than weight order", () => {
    const actual = equityMeters({ large: 10, mid: 40, small: 30, unclassified: 20 })!;
    expect(actual.map((meter) => meter.key)).toEqual(["large", "mid", "small", "unclassified"]);
    expect(topSectorMeters({ z: 10, a: 10 }, 1)).toEqual([
      { key: "a", label: "A", weight: 10 },
    ]);
  });

  it("TESTED-ONLY: overlap rows involve the focus and descend by percentage", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("a", "b", "c"),
        fc.dictionary(fc.string({ minLength: 1, maxLength: 8 }), fc.double({ min: 0, max: 100, noNaN: true })),
        (focus, overlap) => {
          const rows = overlapForBasket(focus, overlap, null, []);
          for (const row of rows) {
            const [left, right] = row.key.split("|");
            expect(left === focus || right === focus).toBe(true);
            expect(row.otherId).not.toBe(focus);
          }
          for (let index = 1; index < rows.length; index++) {
            expect(rows[index - 1]!.pct).toBeGreaterThanOrEqual(rows[index]!.pct);
          }
        },
      ),
      { numRuns: 250 },
    );
  });

  it("PROVEN-exhaustive: red flags trigger exactly at the three public thresholds", () => {
    const noFlags = redFlags({ overlap: [], sectors: null, equity: null });
    expect(noFlags).toEqual([]);
    for (const [value, flagged] of [
      [OVERLAP_FLAG - 0.01, false],
      [OVERLAP_FLAG, true],
    ] as const) {
      const flags = redFlags({
        overlap: [{ key: "a|b", otherId: "b", otherName: "B", pct: value, names: [] }],
        sectors: null,
        equity: null,
      });
      expect(flags.some((flag) => flag.kind === "overlap")).toBe(flagged);
    }
    for (const [value, flagged] of [
      [SECTOR_FLAG - 0.01, false],
      [SECTOR_FLAG, true],
    ] as const) {
      const flags = redFlags({
        overlap: [],
        sectors: [{ key: "bank", label: "Bank", weight: value }],
        equity: null,
      });
      expect(flags.some((flag) => flag.kind === "sector")).toBe(flagged);
    }
    for (const [value, flagged] of [
      [SMALL_FLAG - 0.01, false],
      [SMALL_FLAG, true],
    ] as const) {
      const flags = redFlags({
        overlap: [],
        sectors: null,
        equity: [{ key: "small", label: "Small", weight: value }],
      });
      expect(flags.some((flag) => flag.kind === "small-cap")).toBe(flagged);
    }
  });
});

describe("benchmark and growth invariants", () => {
  it("COUNTEREXAMPLE-fixed: benchmark SIPs reuse step-up and invested cash", () => {
    const start = "2023-01-01";
    const nav = dailyNav(start, 500);
    const end = nav.at(-1)!.date;
    const basket = basketOf("F");
    const settings = {
      mode: "sip" as const,
      amount: 1000,
      period: "Custom" as const,
      customStart: start,
      customEnd: end,
    };
    const result = backtestPlan(basket, { F: nav }, settings, {
      kind: "sip",
      stepUp: 0.1,
    });
    const bench = benchmarkForResult(result, nav, {
      mode: "sip",
      amount: 1000,
      startIso: start,
      endIso: end,
    });
    expect(bench).not.toBeNull();
    expect(bench!.stats.initial).toBeCloseTo(result.stats.initial, 6);
    expect(bench!.cashflow).toMatchObject({ mode: "sip", amount: 1000, startIso: start });
  });

  it("TESTED-ONLY: benchmark is absent outside the seven-day start slack", () => {
    const start = "2023-01-01";
    const basketNav = dailyNav(start, 40);
    const benchmarkLate = dailyNav("2023-01-10", 30);
    const end = "2023-02-09";
    const basket = basketOf("F");
    const settings = {
      mode: "lumpsum" as const,
      amount: 1000,
      period: "Custom" as const,
      customStart: start,
      customEnd: end,
    };
    const result = backtestPlan(basket, { F: basketNav }, settings, { kind: "lumpsum" });
    expect(
      benchmarkForResult(result, benchmarkLate, {
        mode: "lumpsum",
        amount: 1000,
        startIso: start,
        endIso: end,
      }),
    ).toBeNull();
  });

  it("TESTED-ONLY: missing or degenerate growth inputs stay empty rather than zero", () => {
    expect(growthFromResult(undefined, "lumpsum")).toBeNull();
    const stats = { initial: 0, final: 100, abs: 0, cagr: 0, mdd: 0 };
    const result: BacktestResult = { basketId: "b", series: [], stats };
    expect(growthFromResult(result, "lumpsum")).toBeNull();
  });
});
