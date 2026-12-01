// @vitest-environment node
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { FundLine } from "../types";
import {
  applyWeightChange,
  hasWeightOverflow,
  isWeightBalanced,
  readWeightDraft,
  WEIGHT_CENT,
  WEIGHT_TOLERANCE,
} from "./weights";

const fundArb = fc.record({
  schemeCode: fc.string({ minLength: 1, maxLength: 5 }),
  schemeName: fc.string({ minLength: 1, maxLength: 12 }),
  isin: fc.constant(null),
  weight: fc.integer({ min: 0, max: 12_000 }).map((cent) => cent / 100),
  locked: fc.boolean(),
});

function uniqueFundsArb() {
  return fc
    .array(fundArb, { minLength: 1, maxLength: 6 })
    .map((funds) => {
      const seen = new Set<string>();
      return funds.filter((fund) => {
        if (seen.has(fund.schemeCode)) return false;
        seen.add(fund.schemeCode);
        return true;
      });
    })
    .filter((funds) => funds.length > 0);
}

function quantizedToCents(n: number): boolean {
  return Math.abs(n * 100 - Math.round(n * 100)) < 1e-7;
}

describe("7db5b7a: the cent quantum is distinct from basket-valid tolerance", () => {
  it("hasWeightOverflow trips beyond one cent even inside the basket-valid window", () => {
    fc.assert(
      fc.property(
        fc.double({ min: -0.2, max: 0.2, noNaN: true }),
        (overflow) => {
          const basketWindow = WEIGHT_TOLERANCE;
          expect(hasWeightOverflow(overflow)).toBe(Math.abs(overflow) > WEIGHT_CENT);
          if (Math.abs(overflow) > WEIGHT_CENT && Math.abs(overflow) < basketWindow) {
            expect(hasWeightOverflow(overflow)).toBe(true);
            expect(isWeightBalanced(100 + overflow)).toBe(true);
          }
        },
      ),
      { numRuns: 50 },
    );
  });

  it("isWeightBalanced is a strict 100 ± 0.1 window", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 98.5, max: 101.5, noNaN: true }),
        (sum) => {
          expect(isWeightBalanced(sum)).toBe(Math.abs(sum - 100) < WEIGHT_TOLERANCE);
        },
      ),
      { numRuns: 50 },
    );
    expect(isWeightBalanced(99.899999)).toBe(false);
    expect(isWeightBalanced(100.100001)).toBe(false);
    expect(isWeightBalanced(99.91)).toBe(true);
    expect(isWeightBalanced(100.09)).toBe(true);
  });
});

describe("weight allocation rebalancing", () => {
  it("keeps locked funds fixed, clamps the target, and never invents negative or over-rounded weights", () => {
    fc.assert(
      fc.property(
        uniqueFundsArb(),
        fc.nat(),
        fc.double({ min: -100, max: 250, noNaN: true }),
        (funds, targetIndex, next) => {
          const target = funds[targetIndex % funds.length]!;
          const before = funds.map((fund) => ({ ...fund }));
          const actual = applyWeightChange(funds, target.schemeCode, next);
          expect(funds).toEqual(before);
          expect(actual).toHaveLength(funds.length);

          const otherLocked = before
            .filter((fund) => fund.schemeCode !== target.schemeCode && fund.locked)
            .reduce((sum, fund) => sum + fund.weight, 0);
          const maximum = Math.max(0, 100 - otherLocked);
          for (const fund of actual) {
            expect(Number.isFinite(fund.weight)).toBe(true);
            expect(fund.weight).toBeGreaterThanOrEqual(0);
            const original = before.find((row) => row.schemeCode === fund.schemeCode)!;
            if (original.locked) expect(fund.weight).toBe(original.weight);
            if (fund.weight !== original.weight) {
              expect(quantizedToCents(fund.weight)).toBe(true);
            }
          }
          const actualTarget = actual.find((fund) => fund.schemeCode === target.schemeCode)!;
          expect(actualTarget.weight).toBeGreaterThanOrEqual(0);
          if (!target.locked) {
            expect(quantizedToCents(actualTarget.weight)).toBe(true);
            expect(actualTarget.weight).toBeLessThanOrEqual(maximum + 0.000000001);
          }
        },
      ),
      { numRuns: 60 },
    );
  });

  it("uses unlocked capacity to correct every overflow larger than one cent", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.011, max: 40, noNaN: true }),
        fc.double({ min: 0, max: 30, noNaN: true }),
        fc.integer({ min: 1, max: 4 }),
        fc.boolean(),
        (overflow, spare, count, positive) => {
          const direction = positive ? 1 : -1;
          const unlockedWeight = overflow + spare + 1;
          const funds: FundLine[] = [
            {
              schemeCode: "target",
              schemeName: "Target",
              isin: null,
              weight: positive ? 100 + overflow : 100 - overflow,
              locked: false,
            },
            ...Array.from({ length: count }, (_, index) => ({
              schemeCode: `free${index}`,
              schemeName: `Free ${index}`,
              isin: null,
              weight: positive ? unlockedWeight / count : 0,
              locked: false,
            })),
          ];
          const targetNext = funds[0]!.weight;
          const actual = applyWeightChange(funds, "target", targetNext);
          const initialOverflow = direction * overflow;
          const finalOverflow = actual.reduce((sum, fund) => sum + fund.weight, 0) - 100;
          expect(Math.abs(initialOverflow)).toBeGreaterThan(WEIGHT_CENT);
          expect(Math.abs(finalOverflow)).toBeLessThanOrEqual(
            Math.max(WEIGHT_CENT, (count * WEIGHT_CENT) / 2 + 1e-9),
          );
          if (Math.abs(initialOverflow) > (count * WEIGHT_CENT) / 2 + 1e-9) {
            expect(Math.abs(finalOverflow) + 1e-12).toBeLessThan(Math.abs(initialOverflow));
          }
        },
      ),
      { numRuns: 50 },
    );
  });
});

describe("weight field drafts", () => {
  it("empty, partial, invalid, and numeric text stay distinct", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 12 }), (raw) => {
        const draft = readWeightDraft(raw);
        if (raw === "") {
          expect(draft.status).toBe("empty");
        } else if (!/^\d{0,3}(?:\.\d{0,2})?$/.test(raw)) {
          expect(draft.status).toBe("invalid");
        } else if (raw === "." || raw.endsWith(".") || /^0\d/.test(raw)) {
          expect(draft.status).toBe("partial");
        } else {
          expect(draft.status).toBe("value");
          if (draft.status === "value") expect(draft.value).toBe(Number(raw));
        }
      }),
      { numRuns: 60 },
    );
  });
});
