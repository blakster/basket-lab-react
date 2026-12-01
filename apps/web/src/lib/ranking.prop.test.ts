// @vitest-environment node
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { BacktestResult, TimePoint } from "../types";
import { yearlyRanking } from "./ranking";

function isoDay(year: number, offset: number): string {
  return new Date(Date.UTC(year, 0, 1 + offset)).toISOString().slice(0, 10);
}

function seriesFrom(dates: string[], values: number[]): TimePoint[] {
  return dates.map((x, index) => ({
    x,
    y: values[index % values.length]!,
    drawdown: 0,
  }));
}

function result(id: string, series: TimePoint[], failed = false): BacktestResult {
  return {
    basketId: id,
    series,
    stats: { initial: 0, final: 0, abs: 0, cagr: 0, mdd: 0 },
    error: failed ? "no-nav" : undefined,
  };
}

describe("3cd2989: boundary years are labeled by coverage, not month only", () => {
  it("classifies arbitrary run boundaries using coverage thresholds", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2020, max: 2026 }),
        fc.integer({ min: 0, max: 300 }),
        fc.integer({ min: 2, max: 500 }),
        fc.double({ min: 10, max: 100, noNaN: true }),
        fc.double({ min: 10, max: 100, noNaN: true }),
        (year, startOffset, width, firstValue, lastValue) => {
          const startIso = isoDay(year, startOffset);
          const endIso = isoDay(year, startOffset + width);
          const midIso = isoDay(year, startOffset + Math.floor(width / 2));
          const dates = [...new Set([startIso, midIso, endIso])].sort();
          if (dates.length < 2) return;
          const series = seriesFrom(dates, [firstValue, (firstValue + lastValue) / 2, lastValue]);
          const rows = yearlyRanking([result("A", series)]);
          expect(rows.length).toBeGreaterThan(0);
          for (const row of rows) {
            const endInYear = Number(endIso.slice(0, 4)) === row.year;
            const startInYear = Number(startIso.slice(0, 4)) === row.year;
            const expected =
              endInYear && endIso.slice(5, 10) < "12-27"
                ? "ytd"
                : startInYear && startIso.slice(5, 10) > "01-05"
                  ? "partial"
                  : "full";
            expect(row.kind).toBe(expected);
          }
        },
      ),
      { numRuns: 60 },
    );

    const kindFor = (start: string, end: string) =>
      yearlyRanking([result("edge", seriesFrom([start, end], [10, 11]))])[0]?.kind;
    expect(kindFor("2024-01-05", "2024-12-28")).toBe("full");
    expect(kindFor("2024-01-05", "2024-12-26")).toBe("ytd");
    expect(kindFor("2024-01-06", "2024-12-28")).toBe("partial");
    expect(kindFor("2024-01-06", "2024-12-26")).toBe("ytd");
  });

  it("years are ascending, rows only cover evidenced years, and each ranking is descending", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.string({ minLength: 1, maxLength: 8 }),
            start: fc.integer({ min: 0, max: 300 }),
            width: fc.integer({ min: 1, max: 500 }),
            value: fc.double({ min: 10, max: 500, noNaN: true }),
            failed: fc.boolean(),
          }),
          { minLength: 1, maxLength: 5 },
        ),
        (rows) => {
          const results = rows.map((row, index) => {
            const dates = [
              isoDay(2024, row.start),
              isoDay(2024, row.start + row.width),
            ];
            const series = seriesFrom(dates, [row.value, row.value * (1 + index / 20)]);
            return result(`${row.id}-${index}`, series, row.failed);
          });
          const ranking = yearlyRanking(results);
          const years = ranking.map((row) => row.year);
          expect(years).toEqual([...years].sort((a, b) => a - b));
          expect(new Set(years).size).toBe(years.length);
          for (const row of ranking) {
            for (let index = 1; index < row.order.length; index++) {
              expect(row.order[index - 1]!.ret).toBeGreaterThanOrEqual(row.order[index]!.ret);
            }
            for (const entry of row.order) {
              const source = results.find((r) => r.basketId === entry.basketId)!;
              expect(source.error).not.toBe("no-nav");
              expect(source.series.some((point) => point.x.startsWith(String(row.year)))).toBe(true);
            }
          }
        },
      ),
      { numRuns: 50 },
    );
  });
});
