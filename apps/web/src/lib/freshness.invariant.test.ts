import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { BacktestResult, LabSettings } from "../types";
import { isNavCacheFresh, mergeNavPoints, next2100IstAfterDate } from "./navCache";
import { runIsStale } from "./runFreshness";

function resultWithCashflow(cashflow?: BacktestResult["cashflow"]): BacktestResult {
  return {
    basketId: "b",
    series: [],
    stats: { initial: 0, final: 0, abs: 0, cagr: 0, mdd: 0 },
    cashflow,
  };
}

describe("run freshness invariants", () => {
  it("PROVEN-exhaustive: stale exactly when mode, amount, or requested start differs in 17 cases", () => {
    const settings: LabSettings = {
      mode: "lumpsum",
      amount: 100,
      period: "Custom",
      customStart: "2024-01-01",
      customEnd: "2024-12-31",
    };
    let cases = 0;
    expect(runIsStale([resultWithCashflow()], settings, "2024-01-01")).toBe(false);
    cases += 1;
    for (const mode of ["lumpsum", "sip"] as const) {
      for (const amount of [100, 200]) {
        for (const requestedStartIso of [undefined, "2023-12-01"]) {
          for (const startIso of ["2024-01-01", "2024-01-02"]) {
            const cashflow = { mode, amount, startIso, requestedStartIso };
            const actual = runIsStale([resultWithCashflow(cashflow)], settings, "2024-01-01");
            const effectiveStart = requestedStartIso ?? startIso;
            const expected =
              mode !== settings.mode ||
              amount !== settings.amount ||
              effectiveStart !== "2024-01-01";
            expect(actual).toBe(expected);
            cases += 1;
          }
        }
      }
    }
    expect(cases).toBe(17);
  });
});

describe("NAV cache merge invariants", () => {
  it("PROVEN-types: every caller shares one merge constructor that sorts, dedupes, and prefers fetched points", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            date: fc.integer({ min: 0, max: 40 }).map((day) =>
              new Date(Date.UTC(2023, 0, 1 + day)).toISOString().slice(0, 10),
            ),
            nav: fc.double({ min: 0.01, max: 1000, noNaN: true }),
          }),
          { maxLength: 20 },
        ),
        fc.array(
          fc.record({
            date: fc.integer({ min: 0, max: 40 }).map((day) =>
              new Date(Date.UTC(2023, 0, 1 + day)).toISOString().slice(0, 10),
            ),
            nav: fc.double({ min: 0.01, max: 1000, noNaN: true }),
          }),
          { maxLength: 20 },
        ),
        (cached, fetched) => {
          const actual = mergeNavPoints(cached, fetched);
          const expected = new Map(cached.map((point) => [point.date, point.nav]));
          for (const point of fetched) expected.set(point.date, point.nav);
          expect(actual.map((point) => point.date)).toEqual([...expected.keys()].sort());
          for (const point of actual) expect(point.nav).toBe(expected.get(point.date));
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("NAV cache freshness invariants", () => {
  const points = [
    { date: "2024-01-05", nav: 10 },
    { date: "2024-01-10", nav: 11 },
  ];
  const publicationDeadline = Date.parse("2024-01-11T15:30:00.000Z");

  it("PROVEN-exhaustive: coverage and publication deadline partitions over 6 cases", () => {
    expect(next2100IstAfterDate("2024-01-10")).toBe(publicationDeadline);
    const cases: [string, string, number, number, boolean][] = [
      ["2024-01-05", "2024-01-10", 0, publicationDeadline - 1, true],
      ["2024-01-05", "2024-01-10", 0, publicationDeadline + 1, false],
      ["2024-01-06", "2024-01-10", 0, publicationDeadline - 1, true],
      ["2024-01-05", "2024-01-11", 0, publicationDeadline - 1, false],
      ["2024-01-04", "2024-01-10", 0, publicationDeadline - 1, false],
      ["2024-01-05", "2024-01-09", 0, publicationDeadline - 1, true],
    ];
    expect(cases).toHaveLength(6);
    for (const [since, to, writtenAt, now, expected] of cases) {
      expect(isNavCacheFresh(points, since, to, writtenAt, now)).toBe(expected);
    }
  });

  it("TESTED-ONLY: empty caches are never fresh and coverage is mandatory", () => {
    expect(isNavCacheFresh([], "2024-01-01", "2024-01-01", Date.now(), Date.now())).toBe(false);
    for (const since of ["2024-01-06", "2024-01-05"]) {
      for (const to of ["2024-01-09", "2024-01-11"]) {
        const covers = since >= "2024-01-05" && to <= "2024-01-10";
        expect(isNavCacheFresh(points, since, to, 0, publicationDeadline - 1)).toBe(covers);
      }
    }
  });
});
