import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { BacktestResult, Basket } from "../types";
import {
  addMonthsClamped,
  navDatesInRange,
  navsForBasket,
  seriesKey,
  unionDates,
} from "./series";

function isoDay(offset: number): string {
  const date = new Date(Date.UTC(2023, 0, 1 + offset));
  return date.toISOString().slice(0, 10);
}

const isoArb = fc.integer({ min: 0, max: 730 }).map(isoDay);
const navPointArb = fc.record({
  date: isoArb,
  nav: fc.double({ min: 0.01, max: 10_000, noNaN: true }),
});

function sortedUnique(values: string[]): string[] {
  return [...new Set(values)].sort();
}

describe("seriesKey invariants", () => {
  it("COUNTEREXAMPLE-fixed: punctuation no longer collides with alphanumeric ids", () => {
    expect(seriesKey("a-b")).not.toBe(seriesKey("ab"));
    expect(seriesKey("a-b")).toBe("b_a_002db");
    expect(seriesKey("ab")).toBe("b_ab");
  });

  it("TESTED-ONLY: keys are injective for arbitrary Unicode strings", () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (left, right) => {
        if (seriesKey(left) === seriesKey(right)) expect(left).toBe(right);
      }),
      { numRuns: 1000 },
    );
  });
});

describe("date timeline invariants", () => {
  it("TESTED-ONLY: navDatesInRange is the sorted unique union for positive weights", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            schemeCode: fc.string({ minLength: 1, maxLength: 6 }),
            weight: fc.integer({ min: -10, max: 100 }),
          }),
          { minLength: 1, maxLength: 6 },
        ),
        fc.dictionary(
          fc.string({ minLength: 1, maxLength: 6 }),
          fc.array(navPointArb, { maxLength: 12 }),
        ),
        isoArb,
        isoArb,
        (funds, navs, a, b) => {
          const startIso = a <= b ? a : b;
          const endIso = a <= b ? b : a;
          const expected = sortedUnique(
            funds
              .filter((fund) => fund.weight > 0)
              .flatMap((fund) => navs[fund.schemeCode] ?? [])
              .map((point) => point.date)
              .filter((date) => date >= startIso && date <= endIso),
          );
          expect(navDatesInRange(funds, navs, startIso, endIso)).toEqual(expected);
        },
      ),
      { numRuns: 300 },
    );
  });

  it("TESTED-ONLY: unionDates is sorted unique and skips no-nav results", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            basketId: fc.string({ maxLength: 5 }),
            error: fc.option(fc.constant("no-nav" as const), { nil: undefined }),
            series: fc.array(
              fc.record({
                x: isoArb,
                y: fc.double({ min: 0, max: 10_000, noNaN: true }),
                drawdown: fc.double({ min: -100, max: 0, noNaN: true }),
              }),
              { maxLength: 12 },
            ),
          }),
          { maxLength: 8 },
        ),
        (rows) => {
          const results = rows.map((row) => ({
            ...row,
            stats: { initial: 0, final: 0, abs: 0, cagr: 0, mdd: 0 },
          })) satisfies BacktestResult[];
          const expected = sortedUnique(
            results
              .filter((row) => row.error !== "no-nav")
              .flatMap((row) => row.series.map((point) => point.x)),
          );
          expect(unionDates(results)).toEqual(expected);
        },
      ),
      { numRuns: 300 },
    );
  });

  it("PROVEN-exhaustive: month addition is clamped for 71,589 calendar cases", () => {
    let cases = 0;
    for (let dayOffset = 0; dayOffset < 1461; dayOffset++) {
      const base = new Date(Date.UTC(2023, 0, 1 + dayOffset));
      for (let months = -24; months <= 24; months++) {
        const actual = addMonthsClamped(base, months);
        const totalMonths = base.getFullYear() * 12 + base.getMonth() + months;
        const targetYear = Math.floor(totalMonths / 12);
        const targetMonth = ((totalMonths % 12) + 12) % 12;
        const maxDay = new Date(targetYear, targetMonth + 1, 0).getDate();
        expect(actual.getFullYear()).toBe(targetYear);
        expect(actual.getMonth()).toBe(targetMonth);
        expect(actual.getDate()).toBe(Math.min(base.getDate(), maxDay));
        cases += 1;
      }
    }
    expect(cases).toBe(71_589);
  });

  it("TESTED-ONLY: navsForBasket contains only positive weighted funds with nonempty series", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            schemeCode: fc.string({ minLength: 1, maxLength: 6 }),
            weight: fc.integer({ min: -10, max: 100 }),
          }),
          { minLength: 0, maxLength: 8 },
        ),
        fc.dictionary(
          fc.string({ minLength: 1, maxLength: 6 }),
          fc.array(navPointArb, { maxLength: 8 }),
        ),
        (fundRows, navs) => {
          const basket: Basket = {
            id: "b",
            name: "B",
            color: "#000",
            active: true,
            funds: fundRows.map((row) => ({
              ...row,
              schemeName: row.schemeCode,
              isin: null,
              locked: false,
            })),
          };
          const actual = navsForBasket(basket, navs);
          const expectedEntries = [
            ...new Map(
              basket.funds
                .filter((fund) => fund.weight > 0)
                .flatMap((fund) => {
                  const series = navs[fund.schemeCode];
                  return series?.length ? [[fund.schemeCode, series] as const] : [];
                }),
            ),
          ];
          expect(Object.keys(actual).sort()).toEqual(
            expectedEntries.map(([code]) => code).sort(),
          );
          for (const [code, series] of expectedEntries) {
            expect(actual[code]).toBe(series);
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});
