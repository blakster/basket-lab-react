import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { BacktestResult } from "../types";
import { yearlyRanking } from "./ranking";

const emptyStats = { initial: 0, final: 0, abs: 0, cagr: 0, mdd: 0 };

function isoDay(offset: number): string {
  return new Date(Date.UTC(2023, 0, 1 + offset)).toISOString().slice(0, 10);
}

describe("yearly ranking invariants", () => {
  it("TESTED-ONLY: years ascend and every year's order descends by return", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            basketId: fc.string({ minLength: 1, maxLength: 4 }),
            values: fc.array(fc.double({ min: 1, max: 10_000, noNaN: true }), {
              minLength: 2,
              maxLength: 20,
            }),
          }),
          { minLength: 1, maxLength: 5 },
        ),
        (rows) => {
          const results: BacktestResult[] = rows.map((row, index) => ({
            basketId: `${row.basketId}-${index}`,
            series: row.values.map((y, index) => ({
              x: isoDay(index),
              y,
              drawdown: 0,
            })),
            stats: { ...emptyStats },
          }));
          const ranking = yearlyRanking(results);
          expect(ranking.map((row) => row.year)).toEqual(
            [...ranking.map((row) => row.year)].sort((a, b) => a - b),
          );
          for (const year of ranking) {
            for (let index = 1; index < year.order.length; index++) {
              expect(year.order[index - 1]!.ret).toBeGreaterThanOrEqual(year.order[index]!.ret);
            }
            expect(new Set(year.order.map((entry) => entry.basketId)).size).toBe(
              year.order.length,
            );
          }
        },
      ),
      { numRuns: 250 },
    );
  });

  it("PROVEN-exhaustive: year-kind boundaries on 4 edge-date combinations", () => {
    const cases: [string, string, string][] = [
      ["2024-01-05", "2024-12-27", "full"],
      ["2024-01-06", "2024-12-27", "partial"],
      ["2024-01-05", "2024-12-26", "ytd"],
      ["2024-01-06", "2024-12-26", "ytd"],
    ];
    let casesChecked = 0;
    for (const [start, end, kind] of cases) {
      const ranking = yearlyRanking([
        {
          basketId: "A",
          series: [
            { x: start, y: 100, drawdown: 0 },
            { x: end, y: 101, drawdown: 0 },
          ],
          stats: { ...emptyStats },
        },
      ]);
      expect(ranking[0]?.kind).toBe(kind);
      casesChecked += 1;
    }
    expect(casesChecked).toBe(4);
  });

  it("TESTED-ONLY: no-nav rows never appear in the ranking", () => {
    fc.assert(
      fc.property(
        fc.array(fc.string({ minLength: 1, maxLength: 4 }), { minLength: 1, maxLength: 5 }),
        (ids) => {
          const results: BacktestResult[] = ids.map((basketId) => ({
            basketId,
            series: [{ x: "2024-01-01", y: 100, drawdown: 0 }],
            stats: { ...emptyStats },
            error: "no-nav",
          }));
          expect(yearlyRanking(results)).toEqual([]);
        },
      ),
      { numRuns: 100 },
    );
  });
});
