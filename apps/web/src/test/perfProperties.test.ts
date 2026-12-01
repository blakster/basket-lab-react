import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { navPointOnOrBefore } from "../lib/portfolio/portfolioNav";
import { unitsByInstrument } from "../lib/portfolio/returns";
import { navDatesInRange } from "../lib/series";
import type { PortfolioTransaction } from "../lib/api/portfolio";
import type { NavPoint } from "../types";

function isoOfDay(day: number): string {
  const d = new Date(Date.UTC(2024, 0, 1 + day));
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

const dayList = fc.uniqueArray(fc.integer({ min: 0, max: 59 }), {
  minLength: 1,
  maxLength: 40,
});

function pointsOf(days: number[]): NavPoint[] {
  return [...days]
    .sort((a, b) => a - b)
    .map((day, i) => ({ date: isoOfDay(day), nav: 10 + day * 0.25 + i * 0.01 }));
}

describe("performance oracle properties", () => {
  it("navPointOnOrBefore matches a linear scan oracle", () => {
    fc.assert(
      fc.property(
        dayList,
        fc.integer({ min: -5, max: 70 }),
        (days, queryDay) => {
          const points = pointsOf(days);
          const query = isoOfDay(queryDay);
          let expected: NavPoint | null = null;
          for (const point of points) {
            if (point.date > query) break;
            expected = point;
          }
          expect(navPointOnOrBefore(points, query)).toEqual(expected);
        },
      ),
      { numRuns: 300 },
    );
  });

  it("navDatesInRange matches a concatenate-filter-sort oracle", () => {
    fc.assert(
      fc.property(
        fc.tuple(dayList, dayList, dayList),
        fc.tuple(
          fc.double({ min: -1, max: 2, noNaN: true }),
          fc.double({ min: -1, max: 2, noNaN: true }),
          fc.double({ min: -1, max: 2, noNaN: true }),
        ),
        fc.integer({ min: 0, max: 50 }),
        fc.integer({ min: 0, max: 59 }),
        ([a, b, c], weights, startDay, endDay) => {
          const series = [pointsOf(a), pointsOf(b), pointsOf(c)];
          const funds = series.map((_, i) => ({
            schemeCode: `F${i}`,
            weight: weights[i]!,
          }));
          const navs = Object.fromEntries(
            series.map((points, i) => [`F${i}`, points]),
          );
          const startIso = isoOfDay(Math.min(startDay, endDay));
          const endIso = isoOfDay(Math.max(startDay, endDay));
          const oracle = [
            ...new Set(
              funds.flatMap((fund) =>
                fund.weight <= 0
                  ? []
                  : (navs[fund.schemeCode] ?? [])
                      .filter((point) => point.date >= startIso && point.date <= endIso)
                      .map((point) => point.date),
              ),
            ),
          ].sort();
          expect(navDatesInRange(funds, navs, startIso, endIso)).toEqual(oracle);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("unitsByInstrument matches a grouped cumulative oracle", () => {
    const tx = fc.record({
      id: fc.string({ minLength: 1, maxLength: 8 }),
      accountId: fc.constantFrom("cams:1", "manual"),
      instrumentId: fc.constantFrom("i0", "i1", "i2", "i3"),
      day: fc.integer({ min: 0, max: 90 }),
      kind: fc.constantFrom("buy", "sip", "sell", "switch-in", "switch-out", "dividend", "fee"),
      units: fc.double({ min: -100, max: 100, noNaN: true }),
      amount: fc.double({ min: 0, max: 100000, noNaN: true }),
    });
    fc.assert(
      fc.property(fc.array(tx, { maxLength: 80 }), (rows) => {
        const transactions: PortfolioTransaction[] = rows.map(({ day, ...row }) => ({
          ...row,
          date: isoOfDay(day),
        }));
        const oracle = new Map<string, { dates: string[]; deltas: number[]; total: number }>();
        for (const instrumentId of ["i0", "i1", "i2", "i3"]) {
          const txs = transactions
            .filter((row) => row.instrumentId === instrumentId)
            .sort((a, b) => a.date.localeCompare(b.date));
          if (!txs.length) continue;
          const dates: string[] = [];
          const deltas: number[] = [];
          let total = 0;
          for (const row of txs) {
            if (row.kind === "sell" || row.kind === "switch-out") total -= Math.abs(row.units);
            else if (row.kind === "buy" || row.kind === "sip" || row.kind === "switch-in" || row.kind === "dividend") {
              total += Math.abs(row.units);
            }
            dates.push(row.date);
            deltas.push(total);
          }
          oracle.set(instrumentId, { dates, deltas, total });
        }
        expect(unitsByInstrument(transactions)).toEqual(oracle);
      }),
      { numRuns: 200 },
    );
  });
});
