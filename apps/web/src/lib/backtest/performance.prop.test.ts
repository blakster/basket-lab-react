// @vitest-environment node
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Basket, LabSettings, NavPoint } from "../../types";
import { navDatesInRange } from "../series";
import { backtestBasket, skipYearWindow } from "./performance";

function isoDay(offset: number): string {
  return new Date(Date.UTC(2023, 0, 1 + offset)).toISOString().slice(0, 10);
}

const codes = ["A", "B", "C", "D"] as const;

const basketArb = fc
  .array(
    fc.record({
      schemeCode: fc.constantFrom(...codes),
      weight: fc.double({ min: 1, max: 100, noNaN: true }),
    }),
    { minLength: 1, maxLength: 4 },
  )
  .map((rows) => {
    const seen = new Set<string>();
    return rows.filter((row) => {
      if (seen.has(row.schemeCode)) return false;
      seen.add(row.schemeCode);
      return true;
    });
  });

function seriesInWindowArb(startOffset: number, endOffset: number) {
  return fc
    .record({
      beforeStart: fc.integer({ min: 0, max: 7 }),
      inRange: fc.array(fc.integer({ min: startOffset, max: endOffset }), {
        minLength: 1,
        maxLength: 9,
      }),
      nav: fc.double({ min: 1, max: 500, noNaN: true }),
    })
    .map(({ beforeStart, inRange, nav }) => {
      const dates = new Set<number>([startOffset - beforeStart - 1, ...inRange]);
      return [...dates]
        .sort((a, b) => a - b)
        .map((offset, index) => ({ date: isoDay(offset), nav: nav + index / 100 }));
    });
}

function settings(mode: "lumpsum" | "sip", startOffset: number, endOffset: number): LabSettings {
  return {
    mode,
    amount: 1_000,
    period: "Custom",
    customStart: isoDay(startOffset),
    customEnd: isoDay(endOffset),
  };
}

function makeBasket(funds: { schemeCode: string; weight: number }[]): Basket {
  return {
    id: "mix",
    name: "Mix",
    color: "#000",
    active: true,
    funds: funds.map((fund, index) => ({
      schemeCode: fund.schemeCode,
      schemeName: `Fund ${fund.schemeCode}`,
      isin: null,
      weight: fund.weight,
      locked: index % 2 === 0,
    })),
  };
}

const windowArb = fc.record({
  startOffset: fc.integer({ min: 10, max: 40 }),
  width: fc.integer({ min: 10, max: 60 }),
  mode: fc.constantFrom("lumpsum", "sip") as fc.Arbitrary<"lumpsum" | "sip">,
});

describe("3770b3d/e84932f: backtests use the union timeline", () => {
  it("emits every positive-weight fund's in-range date on ragged NAV calendars", () => {
    fc.assert(
      fc.property(windowArb, basketArb, (win, fundRows) => {
        const endOffset = win.startOffset + win.width;
        return fc.assert(
          fc.property(
            fc.array(seriesInWindowArb(win.startOffset, endOffset), {
              minLength: fundRows.length,
              maxLength: fundRows.length,
            }),
            fc.array(fc.integer({ min: win.startOffset, max: endOffset }), {
              minLength: 1,
              maxLength: 5,
            }),
            (seriesRows, extraDates) => {
              const basket = makeBasket(fundRows);
              const navs: Record<string, NavPoint[]> = {};
              fundRows.forEach((fund, index) => {
                navs[fund.schemeCode] = seriesRows[index]!;
              });
              const run = settings(win.mode, win.startOffset, endOffset);
              const result = backtestBasket(basket, navs, run);
              expect(result.error).toBeUndefined();
              const union = navDatesInRange(
                basket.funds,
                navs,
                run.customStart!,
                run.customEnd!,
              );
              const expected = union[0] === run.customStart ? union : [run.customStart!, ...union];
              expect(result.series.map((point) => point.x)).toEqual(expected);

              const extraneous: Record<string, NavPoint[]> = {
                EXTRA: extraDates.map((offset) => ({ date: isoDay(offset), nav: 10 })),
                ...navs,
              };
              const withExtra = backtestBasket(basket, extraneous, run);
              expect(withExtra.series).toEqual(result.series);
              expect(withExtra.stats).toEqual(result.stats);
            },
          ),
          { numRuns: 8 },
        );
      }),
      { numRuns: 10 },
    );
  });

  it("is invariant to basket fund order", () => {
    fc.assert(
      fc.property(windowArb, basketArb, (win, fundRows) => {
        const endOffset = win.startOffset + win.width;
        return fc.assert(
          fc.property(
            fc.array(seriesInWindowArb(win.startOffset, endOffset), {
              minLength: fundRows.length,
              maxLength: fundRows.length,
            }),
            (seriesRows) => {
              const basket = makeBasket(fundRows);
              const navs: Record<string, NavPoint[]> = {};
              fundRows.forEach((fund, index) => {
                navs[fund.schemeCode] = seriesRows[index]!;
              });
              const run = settings(win.mode, win.startOffset, endOffset);
              const forward = backtestBasket(basket, navs, run);
              const reversed = backtestBasket(
                { ...basket, funds: [...basket.funds].reverse() },
                navs,
                run,
              );
              expect(reversed.series.map((point) => point.x)).toEqual(
                forward.series.map((point) => point.x),
              );
              expect(reversed.series).toHaveLength(forward.series.length);
              reversed.series.forEach((point, index) => {
                expect(point.y).toBeCloseTo(forward.series[index]!.y, 8);
              });
              expect(reversed.stats.final).toBeCloseTo(forward.stats.final, 8);
            },
          ),
          { numRuns: 8 },
        );
      }),
      { numRuns: 10 },
    );
  });
});

describe("c2d2f29/08d9901: skipped backtests are honest no-nav results", () => {
  it("a missing weighted fund or an empty in-range timeline clears the series and zeroes stats", () => {
    fc.assert(
      fc.property(
        basketArb,
        windowArb,
        fc.constantFrom("missing", "empty", "outside"),
        (fundRows, win, failure) => {
          const endOffset = win.startOffset + win.width;
          const basket = makeBasket(fundRows);
          const navs: Record<string, NavPoint[]> = {};
          for (const fund of fundRows) {
            navs[fund.schemeCode] = [
              { date: isoDay(win.startOffset - 1), nav: 10 },
              { date: isoDay(endOffset), nav: 11 },
            ];
          }
          const victim = fundRows[0]!.schemeCode;
          if (failure === "missing") delete navs[victim];
          if (failure === "empty") navs[victim] = [];
          if (failure === "outside") {
            for (const fund of fundRows) {
              navs[fund.schemeCode] = [{ date: isoDay(win.startOffset - 2), nav: 10 }];
            }
          }
          const result = backtestBasket(
            basket,
            navs,
            settings(win.mode, win.startOffset, endOffset),
          );
          expect(result.error).toBe("no-nav");
          expect(result.series).toEqual([]);
          expect(result.stats).toEqual({ initial: 0, final: 0, abs: 0, cagr: 0, mdd: 0 });
        },
      ),
      { numRuns: 40 },
    );
  });
});

describe("08d9901: SIP purchases are atomic across funds", () => {
  it("a zero price at a later installment invalidates the run instead of booking partial cash", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 5, max: 25 }),
        fc.integer({ min: 45, max: 80 }),
        fc.double({ min: 1, max: 90, noNaN: true }),
        fc.double({ min: 1, max: 90, noNaN: true }),
        (zeroOffset, width, weightA, weightB) => {
          const daily = (zeroAfter: number | null): NavPoint[] =>
            Array.from({ length: width + 1 }, (_, offset) => ({
              date: isoDay(offset),
              nav: zeroAfter !== null && offset >= zeroAfter ? 0 : 10 + offset / 100,
            }));
          const basket = makeBasket([
            { schemeCode: "A", weight: weightA },
            { schemeCode: "B", weight: weightB },
          ]);
          const result = backtestBasket(
            basket,
            { A: daily(zeroOffset), B: daily(null) },
            settings("sip", 0, width),
          );
          expect(result.error).toBe("no-nav");
          expect(result.series).toEqual([]);
        },
      ),
      { numRuns: 30 },
    );
  });
});

describe("backtest calendar arithmetic", () => {
  it("skipYearWindow either stays inside the run or is absent", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000 }),
        fc.integer({ min: 1, max: 1_800 }),
        fc.integer({ min: 1, max: 5 }),
        (startOffset, width, year) => {
          const start = isoDay(startOffset);
          const end = isoDay(startOffset + width);
          const window = skipYearWindow(start, end, year);
          if (!window) {
            expect(window).toBeNull();
            return;
          }
          expect(window.skipStartIso < end).toBe(true);
          expect(window.skipEndIso <= end || window.skipEndIso === end).toBe(true);
          expect(window.skipStartIso < window.skipEndIso || window.skipEndIso === end).toBe(true);
        },
      ),
      { numRuns: 40 },
    );
  });
});
