// @vitest-environment node
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { BacktestResult } from "../types";
import type { EquitySplit } from "./api/insights";
import { equityMeters, formatFilingMetric, growthFromResult } from "./portfolioDetails";

const weightArb = fc.double({ min: 0, max: 100, noNaN: true });

describe("08d9901: missing insight values stay empty and never become zero", () => {
  it("formats absent and incomplete filing metrics without substituting zero", () => {
    fc.assert(
      fc.property(
        fc.option(fc.double({ min: -100, max: 100, noNaN: true }), { nil: null }),
        fc.boolean(),
        (value, incomplete) => {
          const actual = formatFilingMetric(value, incomplete);
          if (value === null) {
            expect(actual).toBe("not in filing");
            expect(actual).not.toContain("0.00");
          } else {
            const text = value.toFixed(2);
            expect(actual).toBe(incomplete ? `${text} incomplete` : text);
          }
        },
      ),
      { numRuns: 50 },
    );
  });

  it("equity meters enumerate exactly the positive buckets in canonical order", () => {
    fc.assert(
      fc.property(
        fc.record({
          large: weightArb,
          mid: weightArb,
          small: weightArb,
          unclassified: weightArb,
        }),
        (split: EquitySplit) => {
          const meters = equityMeters(split);
          const expectedKeys = (["large", "mid", "small", "unclassified"] as const).filter(
            (key) => split[key] > 0,
          );
          if (!expectedKeys.length) {
            expect(meters).toBeNull();
            return;
          }
          expect(meters?.map((meter) => meter.key)).toEqual(expectedKeys);
          for (const meter of meters ?? []) {
            expect(meter.weight).toBe(split[meter.key as keyof EquitySplit]);
            expect(meter.weight).toBeGreaterThan(0);
          }
        },
      ),
      { numRuns: 50 },
    );
  });

  it("growth is absent for no-nav and non-positive inputs instead of a fabricated zero", () => {
    fc.assert(
      fc.property(
        fc.record({
          initial: fc.double({ min: -100, max: 10_000, noNaN: true }),
          final: fc.double({ min: -100, max: 10_000, noNaN: true }),
          failed: fc.boolean(),
        }),
        fc.constantFrom("lumpsum", "sip") as fc.Arbitrary<"lumpsum" | "sip">,
        ({ initial, final, failed }, mode) => {
          const result: BacktestResult = {
            basketId: "b",
            series: [{ x: "2023-01-01", y: final, drawdown: 0 }],
            stats: { initial, final, abs: 0, cagr: 0, mdd: 0 },
            error: failed ? "no-nav" : undefined,
          };
          const growth = growthFromResult(result, mode);
          if (failed || initial <= 0) {
            expect(growth).toBeNull();
          } else {
            expect(growth?.invested).toBe(initial);
            expect(growth?.current).toBe(final);
          }
        },
      ),
      { numRuns: 50 },
    );
  });
});
