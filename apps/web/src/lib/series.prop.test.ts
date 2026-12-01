// @vitest-environment node
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Basket, FundLine, NavPoint } from "../types";
import { navDatesInRange, navsForBasket, unionDates } from "./series";

function isoDay(offset: number): string {
  const date = new Date(Date.UTC(2023, 0, 1 + offset));
  return date.toISOString().slice(0, 10);
}

const dayArb = fc.integer({ min: 0, max: 120 }).map(isoDay);
const navPointArb = fc.record({
  date: dayArb,
  nav: fc.double({ min: 0.01, max: 10_000, noNaN: true }),
});
const navSeriesArb = fc.array(navPointArb, { maxLength: 14 });
const codeArb = fc.constantFrom("A", "B", "C", "D", "E");

function fundsArb() {
  return fc
    .array(
      fc.record({
        schemeCode: codeArb,
        schemeName: fc.constant("Fund"),
        isin: fc.constant(null),
        weight: fc.double({ min: -5, max: 110, noNaN: true }),
        locked: fc.constant(false),
      }),
      { minLength: 1, maxLength: 5 },
    )
    .map((rows) => {
      const seen = new Set<string>();
      return rows.filter((row) => {
        if (seen.has(row.schemeCode)) return false;
        seen.add(row.schemeCode);
        return true;
      });
    });
}

function navRecordArb() {
  return fc.array(fc.tuple(codeArb, navSeriesArb), { maxLength: 6 }).map((rows) =>
    Object.fromEntries(rows) as Record<string, NavPoint[]>,
  );
}

describe("3770b3d/e84932f: timeline is the union of all funds' dates", () => {
  it("contains exactly the sorted in-range dates of positive-weight funds", () => {
    fc.assert(
      fc.property(
        fundsArb(),
        navRecordArb(),
        fc.integer({ min: 0, max: 80 }),
        fc.integer({ min: 0, max: 40 }),
        (funds, navs, startOffset, width) => {
          const startIso = isoDay(startOffset);
          const end = isoDay(startOffset + width);
          const actual = navDatesInRange(funds, navs, startIso, end);
          const expected = new Set<string>();
          for (const fund of funds) {
            if (fund.weight <= 0) continue;
            for (const point of navs[fund.schemeCode] ?? []) {
              if (point.date >= startIso && point.date <= end) expected.add(point.date);
            }
          }
          expect(actual).toEqual([...expected].sort());
          expect(new Set(actual).size).toBe(actual.length);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("does not depend on fund order or on unweighted and extraneous series", () => {
    fc.assert(
      fc.property(
        fundsArb(),
        navRecordArb(),
        dayArb,
        dayArb,
        fc.array(navPointArb, { minLength: 1, maxLength: 5 }),
        (funds, navs, a, b, extraSeries) => {
          const startIso = a <= b ? a : b;
          const endIso = a <= b ? b : a;
          const base = navDatesInRange(funds, navs, startIso, endIso);
          const reversed = navDatesInRange([...funds].reverse(), navs, startIso, endIso);
          const withZero: FundLine[] = [
            ...funds,
            {
              schemeCode: "ZERO",
              schemeName: "Zero",
              isin: null,
              weight: 0,
              locked: false,
            },
          ];
          const withExtraneous = {
            ...navs,
            ZERO: extraSeries,
            EXTRA: extraSeries,
          };
          expect(reversed).toEqual(base);
          expect(navDatesInRange(withZero, withExtraneous, startIso, endIso)).toEqual(base);
        },
      ),
      { numRuns: 40 },
    );
  });
});

describe("2f357c8: NAV is isolated per basket", () => {
  it("keeps only that basket's positive-weight, non-empty series", () => {
    fc.assert(
      fc.property(fundsArb(), navRecordArb(), fc.boolean(), (fundRows, navs, active) => {
        const funds: FundLine[] = fundRows.map((fund, index) => ({
          schemeCode: fund.schemeCode,
          schemeName: `Fund ${fund.schemeCode}`,
          isin: null,
          weight: fund.weight,
          locked: index % 2 === 0,
        }));
        const basket: Basket = {
          id: "basket",
          name: "Basket",
          color: "#000",
          active,
          funds,
        };
        const actual = navsForBasket(basket, navs);
        for (const fund of funds) {
          const series = navs[fund.schemeCode];
          if (fund.weight > 0 && series?.length) {
            expect(actual[fund.schemeCode]).toBe(series);
          } else {
            expect(actual[fund.schemeCode]).toBeUndefined();
          }
        }
        for (const code of Object.keys(actual)) {
          expect(funds.some((fund) => fund.schemeCode === code && fund.weight > 0)).toBe(true);
          expect(actual[code]!.length).toBeGreaterThan(0);
        }
      }),
      { numRuns: 40 },
    );

    const emptyOnly: Basket = {
      id: "empty",
      name: "Empty",
      color: "#000",
      active: true,
      funds: [
        { schemeCode: "A", schemeName: "A", isin: null, weight: 100, locked: false },
      ],
    };
    expect(navsForBasket(emptyOnly, { A: [] })).toEqual({});
  });
});

describe("series unions used by comparisons", () => {
  it("unionDates is sorted, unique, and excludes no-nav results", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            basketId: fc.string({ minLength: 1, maxLength: 8 }),
            dates: fc.array(dayArb, { maxLength: 10 }),
            failed: fc.boolean(),
          }),
          { maxLength: 6 },
        ),
        (rows) => {
          const results = rows.map((row) => ({
            basketId: row.basketId,
            series: row.dates.map((x) => ({ x, y: 1, drawdown: 0 })),
            stats: { initial: 0, final: 0, abs: 0, cagr: 0, mdd: 0 },
            error: row.failed ? ("no-nav" as const) : undefined,
          }));
          const expected = new Set<string>();
          for (const row of rows) {
            if (row.failed) continue;
            for (const date of row.dates) expected.add(date);
          }
          expect(unionDates(results)).toEqual([...expected].sort());
        },
      ),
      { numRuns: 40 },
    );
  });
});
