import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { TimePoint } from "../types";
import { addMonthsClamped } from "./series";
import {
  alphaBeta,
  correlation,
  dailyTwrs,
  rollingCagr,
  sharpeFromTwrs,
  sortinoFromTwrs,
  tailRisk,
  ulcerIndex,
  volatilityFromTwrs,
  type DatedReturn,
} from "./risk";

function isoDay(offset: number): string {
  return new Date(Date.UTC(2023, 0, 1 + offset)).toISOString().slice(0, 10);
}

function point(date: string, y: number): TimePoint {
  return { x: date, y, drawdown: 0 };
}

const returnArb = fc.double({ min: -0.2, max: 0.2, noNaN: true });

function datedReturns(count: number): fc.Arbitrary<DatedReturn[]> {
  return fc.array(returnArb, { minLength: count, maxLength: count }).map((rs) =>
    rs.map((r, index) => ({ date: isoDay(index + 1), r })),
  );
}

describe("daily time-weighted return invariants", () => {
  it("TESTED-ONLY: output dates are input order, finite, and at most n-1", () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ min: 0.01, max: 10_000, noNaN: true }), {
          minLength: 0,
          maxLength: 40,
        }),
        (values) => {
          const series = values.map((y, index) => point(isoDay(index), y));
          const actual = dailyTwrs(series);
          expect(actual.length).toBeLessThanOrEqual(Math.max(0, series.length - 1));
          expect(actual.map((row) => row.date)).toEqual(
            [...actual.map((row) => row.date)].sort(),
          );
          for (const row of actual) {
            expect(series.some((p) => p.x === row.date)).toBe(true);
            expect(Number.isFinite(row.r)).toBe(true);
          }
        },
      ),
      { numRuns: 250 },
    );
  });

  it("TESTED-ONLY: lumpsum TWR equals value-to-value returns", () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ min: 0.01, max: 10_000, noNaN: true }), {
          minLength: 2,
          maxLength: 30,
        }),
        (values) => {
          const series = values.map((y, index) => point(isoDay(index), y));
          const actual = dailyTwrs(series);
          expect(actual).toHaveLength(series.length - 1);
          actual.forEach((row, index) => {
            expect(row.date).toBe(series[index + 1]!.x);
            expect(row.r).toBeCloseTo(values[index + 1]! / values[index]! - 1, 10);
          });
        },
      ),
      { numRuns: 250 },
    );
  });

  it("TESTED-ONLY: same-day SIP cash earns no return even with annual step-up", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 30 }),
        fc.double({ min: 100, max: 100_000, noNaN: true }),
        fc.double({ min: 0, max: 0.3, noNaN: true }),
        (months, amount, stepUp) => {
          const start = new Date("2023-01-31T00:00:00");
          let value = 0;
          const dates: string[] = [];
          const values: number[] = [];
          for (let index = 0; index < months; index++) {
            const date = addMonthsClamped(start, index);
            const y = date.getFullYear();
            const m = String(date.getMonth() + 1).padStart(2, "0");
            const d = String(date.getDate()).padStart(2, "0");
            dates.push(`${y}-${m}-${d}`);
            value += amount * Math.pow(1 + stepUp, Math.floor(index / 12));
            values.push(value);
          }
          const actual = dailyTwrs(
            dates.map((date, index) => point(date, values[index]!)),
            { mode: "sip", amount, startIso: dates[0]!, stepUp },
          );
          expect(actual).toHaveLength(months - 1);
          for (const row of actual) expect(row.r).toBeCloseTo(0, 10);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("risk metric invariants", () => {
  it("PROVEN-exhaustive: 13 degenerate inputs follow their null contracts", () => {
    const values = [-0.01, 0, 0.01];
    const inputs: number[][] = [[]];
    for (const a of values) inputs.push([a]);
    for (const a of values) for (const b of values) inputs.push([a, b]);
    expect(inputs).toHaveLength(13);
    for (const input of inputs) {
      if (input.length < 2) {
        expect(volatilityFromTwrs(input)).toBeNull();
        expect(sharpeFromTwrs(input)).toBeNull();
        expect(sortinoFromTwrs(input)).toBeNull();
        continue;
      }
      if (new Set(input).size === 1) {
        expect(volatilityFromTwrs(input)).toBeNull();
        expect(sharpeFromTwrs(input)).toBeNull();
      }
      if (!input.some((r) => r < 0)) {
        expect(sortinoFromTwrs(input)).toBeNull();
      }
      for (const metric of [
        volatilityFromTwrs(input),
        sharpeFromTwrs(input),
        sortinoFromTwrs(input),
      ]) {
        if (metric !== null) expect(Number.isFinite(metric)).toBe(true);
      }
    }
  });

  it("TESTED-ONLY: volatility is nonnegative and ratio metrics stay finite", () => {
    fc.assert(
      fc.property(fc.array(returnArb, { minLength: 2, maxLength: 80 }), (rs) => {
        const vol = volatilityFromTwrs(rs);
        if (vol !== null) expect(vol).toBeGreaterThanOrEqual(0);
        for (const metric of [sharpeFromTwrs(rs, 0.04), sortinoFromTwrs(rs, 0.04)]) {
          if (metric !== null) expect(Number.isFinite(metric)).toBe(true);
        }
      }),
      { numRuns: 250 },
    );
  });

  it("TESTED-ONLY: rolling CAGR windows are ordered min <= median <= max", () => {
    fc.assert(
      fc.property(
        fc.array(returnArb, { minLength: 5, maxLength: 80 }),
        fc.integer({ min: 1, max: 10 }),
        (rs, windowDays) => {
          const series = rs.map((_, index) => point(isoDay(index), 100));
          let wealth = 100;
          for (let index = 0; index < rs.length; index++) {
            if (index > 0) wealth *= 1 + rs[index]!;
            series[index]!.y = wealth;
          }
          const twrs = rs.slice(1).map((r, index) => ({ date: isoDay(index + 1), r }));
          const actual = rollingCagr(series, twrs, windowDays);
          if (actual) {
            expect(actual.min).toBeLessThanOrEqual(actual.median);
            expect(actual.median).toBeLessThanOrEqual(actual.max);
          }
        },
      ),
      { numRuns: 250 },
    );
  });

  it("COUNTEREXAMPLE-fixed: identical two-point series cannot exceed correlation 1", () => {
    const a: DatedReturn[] = [
      { date: "2024-01-02", r: 0.2 },
      { date: "2024-01-03", r: 1.3 },
    ];
    expect(correlation(a, a)).toBe(1);
  });

  it("TESTED-ONLY: correlation is bounded and symmetric on aligned dates", () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 30 }).chain((count) =>
        fc.tuple(datedReturns(count), datedReturns(count)),
      ), ([a, b]) => {
        const ab = correlation(a, b);
        const ba = correlation(b, a);
        if (ab !== null) {
          expect(ab).toBeGreaterThanOrEqual(-1);
          expect(ab).toBeLessThanOrEqual(1);
        }
        if (ab !== null && ba !== null) expect(ab).toBeCloseTo(ba, 12);
      }),
      { numRuns: 250 },
    );
  });

  it("TESTED-ONLY: alpha and beta are finite when enough aligned dates exist", () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 30 }).chain((count) =>
        fc.tuple(datedReturns(count), datedReturns(count)),
      ), ([a, b]) => {
        const actual = alphaBeta(a, b);
        if (actual) {
          expect(Number.isFinite(actual.alpha)).toBe(true);
          expect(Number.isFinite(actual.beta)).toBe(true);
        }
      }),
      { numRuns: 250 },
    );
  });

  it("TESTED-ONLY: tailRisk satisfies worstDay <= cvar95 <= var95 <= bestDay", () => {
    fc.assert(
      fc.property(
        fc.array(returnArb, { minLength: 20, maxLength: 100 }),
        (rs) => {
          const actual = tailRisk(rs);
          expect(actual).not.toBeNull();
          expect(actual!.worstDay).toBeLessThanOrEqual(actual!.cvar95 + 1e-10);
          expect(actual!.cvar95).toBeLessThanOrEqual(actual!.var95 + 1e-10);
          expect(actual!.var95).toBeLessThanOrEqual(actual!.bestDay + 1e-10);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("TESTED-ONLY: ulcerIndex is bounded in [0, |mdd|]", () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ min: 1, max: 10_000, noNaN: true }), {
          minLength: 2,
          maxLength: 60,
        }),
        (values) => {
          const series = values.map((y, idx) => point(isoDay(idx), y));
          const u = ulcerIndex(series);
          expect(u).not.toBeNull();
          let peak = -Infinity;
          let maxDd = 0;
          for (const v of values) {
            if (v > peak) peak = v;
            maxDd = Math.max(maxDd, ((peak - v) / peak) * 100);
          }
          expect(u!).toBeGreaterThanOrEqual(0);
          expect(u!).toBeLessThanOrEqual(maxDd + 1e-9);
        },
      ),
      { numRuns: 200 },
    );
  });
});
