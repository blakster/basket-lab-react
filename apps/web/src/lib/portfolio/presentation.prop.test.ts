// @vitest-environment node
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { PortfolioSnapshot } from "../api/portfolio";
import { formatInr } from "../format";
import { investedSummary, stockStatementPrice } from "./presentation";

function isoDay(offset: number): string {
  return new Date(Date.UTC(2023, 0, 1 + offset)).toISOString().slice(0, 10);
}

const snapshotArb = fc.record({
  date: fc.integer({ min: 0, max: 100 }).map(isoDay),
  accountId: fc.constantFrom("cdsl:one", "nsdl:two", "cams:three"),
  instrumentId: fc.constantFrom("stock:1", "stock:2"),
  units: fc.double({ min: 0, max: 500, noNaN: true }),
  value: fc.double({ min: 0, max: 500_000, noNaN: true }),
}) as fc.Arbitrary<PortfolioSnapshot>;

describe("f663dd6: dividends stay visible when costs are incomplete", () => {
  it("invested summary enumerates every completeness and dividend combination honestly", () => {
    fc.assert(
      fc.property(
        fc.option(fc.double({ min: 0, max: 1_000_000, noNaN: true }), { nil: null }),
        fc.double({ min: 0, max: 100_000, noNaN: true }),
        (invested, income) => {
          const actual = investedSummary(invested, income);
          if (invested === null) {
            expect(actual).toBe(
              income > 0
                ? `Cost history incomplete · plus ${formatInr(income)} dividends`
                : "Cost history incomplete",
            );
          } else {
            expect(actual).toBe(
              income > 0 ? `Plus ${formatInr(income)} dividends` : "Money you put in",
            );
          }
          if (income === 0) expect(actual).not.toContain("dividends");
        },
      ),
      { numRuns: 50 },
    );
  });
});

describe("69b526a: stock statement prices are never blended across dates", () => {
  it("returns the aggregate price only when every snapshot shares one date", () => {
    fc.assert(
      fc.property(
        fc.array(snapshotArb, { maxLength: 10 }),
        fc.constantFrom("stock:1", "stock:2", "missing"),
        (snapshots, instrumentId) => {
          const rows = snapshots.filter((snap) => snap.instrumentId === instrumentId);
          const units = rows.reduce((sum, snap) => sum + snap.units, 0);
          const value = rows.reduce((sum, snap) => sum + snap.value, 0);
          const dates = new Set(rows.map((snap) => snap.date));
          const expected = dates.size === 1 && units > 0 ? value / units : null;
          const actual = stockStatementPrice(snapshots, instrumentId);
          if (expected === null) expect(actual).toBeNull();
          else expect(actual).toBeCloseTo(expected, 8);
        },
      ),
      { numRuns: 50 },
    );
  });
});
