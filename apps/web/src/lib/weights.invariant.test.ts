import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { FundLine } from "../types";
import {
  applyWeightChange,
  isWeightBalanced,
  readWeightDraft,
  weightFromDraft,
  type WeightDraft,
} from "./weights";

function fund(code: string, weight: number, locked = false): FundLine {
  return {
    schemeCode: code,
    schemeName: code,
    isin: null,
    weight,
    locked,
  };
}

function centAllocation(count: number): fc.Arbitrary<number[]> {
  return fc
    .uniqueArray(fc.integer({ min: 0, max: 10_000 }), {
      minLength: count - 1,
      maxLength: count - 1,
    })
    .map((cuts) => {
      const sorted = [...cuts].sort((a, b) => a - b);
      const weights: number[] = [];
      let previous = 0;
      for (const cut of sorted) {
        weights.push((cut - previous) / 100);
        previous = cut;
      }
      weights.push((10_000 - previous) / 100);
      return weights;
    });
}

function sumCents(funds: FundLine[]): number {
  return Math.round(funds.reduce((sum, f) => sum + f.weight, 0) * 100);
}

describe("weight draft invariants", () => {
  it("PROVEN-types: numeric values exist only on value drafts", () => {
    const empty: WeightDraft = { status: "empty" };
    // @ts-expect-error an empty draft cannot carry a committed number
    const impossible: WeightDraft = { status: "empty", value: 0 };
    expect(empty.status).toBe("empty");
    expect(impossible).toBeDefined();
  });

  it("PROVEN-exhaustive: draft grammar over 2,801 strings up to length 4", () => {
    const alphabet = ["0", "1", "9", ".", "a", "-", " "];
    const inputs = [""];
    for (const a of alphabet) inputs.push(a);
    for (const a of alphabet) for (const b of alphabet) inputs.push(a + b);
    for (const a of alphabet) {
      for (const b of alphabet) {
        for (const c of alphabet) inputs.push(a + b + c);
      }
    }
    for (const a of alphabet) {
      for (const b of alphabet) {
        for (const c of alphabet) {
          for (const d of alphabet) inputs.push(a + b + c + d);
        }
      }
    }
    expect(inputs).toHaveLength(2801);
    for (const raw of inputs) {
      const draft = readWeightDraft(raw);
      if (raw === "") {
        expect(draft.status).toBe("empty");
      } else if (!/^\d{0,3}(?:\.\d{0,2})?$/.test(raw)) {
        expect(draft.status).toBe("invalid");
      } else if (raw === "." || raw.endsWith(".") || /^0\d/.test(raw)) {
        expect(draft).toEqual({ status: "partial", text: raw });
      } else {
        expect(draft.status).toBe("value");
        if (draft.status === "value") {
          expect(draft.value).toBe(Number(raw));
          expect(Number.isFinite(draft.value)).toBe(true);
        }
      }
      expect(Number.isFinite(weightFromDraft(raw))).toBe(true);
    }
  });
});

describe("applyWeightChange invariants", () => {
  it("COUNTEREXAMPLE-fixed: 27 equal funds retargeted to 90% stay balanced", () => {
    const weights = Array.from({ length: 27 }, (_, index) =>
      index === 26 ? 3.8 : 3.7,
    );
    const funds = weights.map((weight, index) => fund(`f${index}`, weight));
    const next = applyWeightChange(funds, "f0", 90);
    expect(sumCents(next)).toBe(10_000);
    expect(isWeightBalanced(next.reduce((sum, f) => sum + f.weight, 0))).toBe(true);
  });

  it("TESTED-ONLY: row order and non-target locked weights are preserved", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 30 }).chain((count) =>
          fc.tuple(
            centAllocation(count),
            fc.array(fc.boolean(), { minLength: count, maxLength: count }),
            fc.integer({ min: 0, max: count - 1 }),
            fc.integer({ min: 0, max: 10_000 }),
          ),
        ),
        ([weights, locks, targetIndex, nextCents]) => {
          fc.pre(!locks[targetIndex]);
          const funds = weights.map((weight, index) =>
            fund(`f${index}`, weight, locks[index]),
          );
          const next = applyWeightChange(
            funds,
            `f${targetIndex}`,
            nextCents / 100,
          );
          expect(next.map((f) => f.schemeCode)).toEqual(
            funds.map((f) => f.schemeCode),
          );
          next.forEach((row, index) => {
            if (index !== targetIndex && row.locked) {
              expect(row.weight).toBe(funds[index]!.weight);
            }
          });
        },
      ),
      { numRuns: 250 },
    );
  });

  it("TESTED-ONLY: target is cent-quantized and clamped below locked weight", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 30 }).chain((count) =>
          fc.tuple(
            centAllocation(count),
            fc.array(fc.boolean(), { minLength: count, maxLength: count }),
            fc.integer({ min: 0, max: count - 1 }),
            fc.integer({ min: -500, max: 11_000 }),
          ),
        ),
        ([weights, locks, targetIndex, nextCents]) => {
          fc.pre(!locks[targetIndex]);
          const funds = weights.map((weight, index) =>
            fund(`f${index}`, weight, locks[index]),
          );
          const next = applyWeightChange(
            funds,
            `f${targetIndex}`,
            nextCents / 100,
          );
          const lockedOther = funds.reduce(
            (sum, row, index) =>
              index !== targetIndex && row.locked ? sum + row.weight : sum,
            0,
          );
          const target = next[targetIndex]!;
          expect(target.weight).toBeGreaterThanOrEqual(0);
          expect(target.weight).toBeLessThanOrEqual(100 - lockedOther + 1e-9);
          expect(Math.round(target.weight * 100)).toBeCloseTo(target.weight * 100, 8);
        },
      ),
      { numRuns: 250 },
    );
  });

  it("TESTED-ONLY: an initially balanced basket drifts by at most one cent", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 30 }).chain((count) =>
          fc.tuple(
            centAllocation(count),
            fc.array(fc.boolean(), { minLength: count, maxLength: count }),
            fc.integer({ min: 0, max: count - 1 }),
            fc.integer({ min: 0, max: 10_000 }),
          ),
        ),
        ([weights, locks, targetIndex, nextCents]) => {
          fc.pre(!locks[targetIndex]);
          fc.pre(locks.some((locked, index) => !locked && index !== targetIndex));
          const funds = weights.map((weight, index) =>
            fund(`f${index}`, weight, locks[index]),
          );
          const next = applyWeightChange(
            funds,
            `f${targetIndex}`,
            nextCents / 100,
          );
          expect(Math.abs(sumCents(next) - 10_000)).toBeLessThanOrEqual(1);
        },
      ),
      { numRuns: 500 },
    );
  });
});
