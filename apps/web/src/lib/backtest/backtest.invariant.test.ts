import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Basket, LabSettings, NavPoint } from "../../types";
import { addMonthsClamped } from "../series";
import { resolveRange } from "../resolveSettings";
import { backtestBasket, backtestPlan, cagr, skipYearWindow } from "./performance";
import { calculateXirrSafe } from "./xirr";

function localIso(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseLocal(iso: string): Date {
  return new Date(`${iso}T00:00:00`);
}

function dailyNav(startIso: string, days: number, nav = 10): NavPoint[] {
  const out: NavPoint[] = [];
  const date = parseLocal(startIso);
  for (let index = 0; index < days; index++) {
    out.push({ date: localIso(date), nav });
    date.setDate(date.getDate() + 1);
  }
  return out;
}

function oneFundBasket(weight = 100): Basket {
  return {
    id: "b",
    name: "B",
    color: "#000",
    active: true,
    funds: [
      {
        schemeCode: "F",
        schemeName: "F",
        isin: null,
        weight,
        locked: false,
      },
    ],
  };
}

function settingsFor(mode: "lumpsum" | "sip", amount: number, start: string, end: string): LabSettings {
  return { mode, amount, period: "Custom", customStart: start, customEnd: end };
}

describe("range resolution invariants", () => {
  it("TESTED-ONLY: named periods are ordered and custom bounds round-trip exactly", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("3M" as const, "6M" as const, "1Y" as const, "3Y" as const, "5Y" as const, "10Y" as const),
        fc.date({ min: new Date(2020, 0, 1), max: new Date(2030, 11, 31), noInvalidDate: true }),
        (period, day) => {
          const actual = resolveRange(period, null, null, day);
          expect(actual.start <= actual.end).toBe(true);
          expect(actual.end).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        },
      ),
      { numRuns: 250 },
    );
    fc.assert(
      fc.property(fc.constant("2024-02-03"), fc.constant("2024-01-02"), (start, end) => {
        expect(resolveRange("Custom", start, end, new Date(2025, 0, 1))).toEqual({ start, end });
      }),
    );
  });
});

describe("backtest result shape invariants", () => {
  it("TESTED-ONLY: successful series stay sorted, in-range, and have nonpositive drawdowns", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("2023-01-31", "2023-02-15", "2023-03-01"),
        fc.integer({ min: 30, max: 240 }),
        fc.constantFrom("lumpsum" as const, "sip" as const),
        (startIso, days, mode) => {
          const nav = dailyNav(startIso, days);
          const endIso = nav.at(-1)!.date;
          const actual = backtestBasket(
            oneFundBasket(),
            { F: nav },
            settingsFor(mode, 1000, startIso, endIso),
          );
          expect(actual.error).toBeUndefined();
          const dates = actual.series.map((point) => point.x);
          expect(dates).toEqual([...dates].sort());
          for (const point of actual.series) {
            expect(point.x >= actual.cashflow!.startIso).toBe(true);
            expect(point.x <= endIso).toBe(true);
            expect(point.drawdown).toBeLessThanOrEqual(0);
            expect(Number.isFinite(point.y)).toBe(true);
          }
          expect(actual.stats.mdd).toBeLessThanOrEqual(0);
          expect(actual.stats.mdd).toBeCloseTo(
            Math.min(0, ...actual.series.map((point) => point.drawdown)),
            8,
          );
        },
      ),
      { numRuns: 60 },
    );
  });

  it("TESTED-ONLY: SIP invested cash equals the stepped monthly installment sum", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("2023-01-31", "2023-02-15", "2023-03-01"),
        fc.integer({ min: 1, max: 27 }),
        fc.double({ min: 100, max: 10_000, noNaN: true }),
        fc.double({ min: 0, max: 0.25, noNaN: true }),
        (startIso, months, amount, stepUp) => {
          const start = parseLocal(startIso);
          const endDate = addMonthsClamped(start, months);
          const endIso = localIso(endDate);
          const nav = dailyNav(startIso, months * 31 + 32);
          const actual = backtestPlan(
            oneFundBasket(),
            { F: nav },
            settingsFor("sip", amount, startIso, endIso),
            { kind: "sip", stepUp },
          );
          expect(actual.error).toBeUndefined();
          let expected = 0;
          for (let index = 0; index <= months; index++) {
            expected += amount * Math.pow(1 + stepUp, Math.floor(index / 12));
          }
          expect(actual.stats.initial).toBeCloseTo(expected, 6);
          expect(actual.cashflow).toMatchObject({
            mode: "sip",
            amount,
            startIso,
            requestedStartIso: startIso,
            stepUp,
          });
        },
      ),
      { numRuns: 80 },
    );
  });

  it("TESTED-ONLY: positive NAV lumpsum values stay positive and initial cash is exact", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 120 }),
        fc.double({ min: 0.01, max: 1000, noNaN: true }),
        fc.double({ min: 100, max: 100_000, noNaN: true }),
        (days, navValue, amount) => {
          const nav = dailyNav("2023-01-01", days, navValue);
          const end = nav.at(-1)!.date;
          const actual = backtestBasket(
            oneFundBasket(),
            { F: nav },
            settingsFor("lumpsum", amount, "2023-01-01", end),
          );
          expect(actual.stats.initial).toBe(amount);
          expect(actual.stats.final).toBeGreaterThan(0);
          expect(actual.series.every((point) => point.y > 0)).toBe(true);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("TESTED-ONLY: missing or too-late NAV yields the canonical empty no-nav shape", () => {
    const cases: Record<string, NavPoint[]>[] = [
      {},
      { F: dailyNav("2024-01-01", 10) },
    ];
    for (const navs of cases) {
      const actual = backtestBasket(
        oneFundBasket(),
        navs,
        settingsFor("lumpsum", 1000, "2023-01-01", "2023-02-01"),
      );
      expect(actual.error).toBe("no-nav");
      expect(actual.series).toEqual([]);
      expect(actual.stats).toEqual({ initial: 0, final: 0, abs: 0, cagr: 0, mdd: 0 });
    }
  });
});

describe("cashflow calendar and rate invariants", () => {
  it("PROVEN-exhaustive: skip windows over 1,296 monthly grid cases keep anniversary boundaries", () => {
    let cases = 0;
    for (let month = 0; month < 12; month++) {
      const start = localIso(new Date(2023, month, 1));
      for (let endMonth = 0; endMonth <= 35; endMonth++) {
        const end = localIso(addMonthsClamped(parseLocal(start), endMonth));
        for (const year of [1, 2, 3]) {
          const actual = skipYearWindow(start, end, year);
          if (actual) {
            expect(actual.skipStartIso).toBe(localIso(addMonthsClamped(parseLocal(start), (year - 1) * 12)));
            expect(actual.skipStartIso < end).toBe(true);
            if (actual.skipEndInclusive) {
              expect(actual.skipEndIso).toBe(end);
            } else {
              expect(actual.skipEndIso).toBe(
                localIso(addMonthsClamped(parseLocal(start), year * 12)),
              );
            }
          } else {
            expect(addMonthsClamped(parseLocal(start), (year - 1) * 12) >= parseLocal(end)).toBe(true);
          }
          cases += 1;
        }
      }
    }
    expect(cases).toBe(1296);
  });

  it("TESTED-ONLY: XIRR results are finite roots of the cashflow equation", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 24 }),
        fc.double({ min: 100, max: 10_000, noNaN: true }),
        fc.double({ min: 0.5, max: 3, noNaN: true }),
        (months, amount, finalMultiple) => {
          const start = parseLocal("2023-01-01");
          const flows = [];
          for (let index = 0; index < months; index++) {
            flows.push({ date: addMonthsClamped(start, index), amount: -amount });
          }
          const end = addMonthsClamped(start, months);
          flows.push({ date: end, amount: amount * months * finalMultiple });
          const rate = calculateXirrSafe(flows);
          if (rate === null) return;
          expect(Number.isFinite(rate)).toBe(true);
          const r = rate / 100;
          const t0 = flows[0]!.date.getTime();
          const npv = flows.reduce(
            (sum, flow) =>
              sum + flow.amount / Math.pow(1 + r, (flow.date.getTime() - t0) / (365.25 * 86_400_000)),
            0,
          );
          expect(Math.abs(npv)).toBeLessThanOrEqual(Math.max(1e-4, amount * 1e-5));
        },
      ),
      { numRuns: 200 },
    );
  });

  it("TESTED-ONLY: CAGR is monotone in final value and zero outside its domain", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 100_000, noNaN: true }),
        fc.double({ min: 1, max: 100_000, noNaN: true }),
        fc.double({ min: 0.01, max: 30, noNaN: true }),
        (initial, final, years) => {
          expect(cagr(initial, final, years)).toBeGreaterThanOrEqual(-100);
          expect(cagr(initial, final * 1.01, years)).toBeGreaterThanOrEqual(
            cagr(initial, final, years) - 1e-8,
          );
        },
      ),
      { numRuns: 200 },
    );
    expect(cagr(0, 100, 1)).toBe(0);
    expect(cagr(100, 100, 0)).toBe(0);
  });
});
