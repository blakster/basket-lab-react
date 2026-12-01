import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { PortfolioSnapshot, PortfolioTransaction } from "../api/portfolio";
import type { NavPoint } from "../../types";
import { buildPortfolioBasket } from "./portfolioNav";
import {
  buildPositions,
  folioGroupKey,
  growthSeries,
  holdingsFromStatements,
  portfolioTotals,
  sampleIsoDates,
  xirrPercent,
} from "./returns";

function isoDay(offset: number): string {
  return new Date(Date.UTC(2023, 0, 1 + offset)).toISOString().slice(0, 10);
}

function tx(partial: Partial<PortfolioTransaction>): PortfolioTransaction {
  return {
    id: partial.id ?? "tx",
    accountId: "cams:1",
    instrumentId: "amfi:1",
    date: "2024-01-01",
    kind: "buy",
    units: 1,
    amount: 100,
    ...partial,
  };
}

describe("portfolio date sampling invariants", () => {
  it("COUNTEREXAMPLE-fixed: 240 dates capped at 120 no longer produce 121 points", () => {
    const dates = Array.from({ length: 240 }, (_, index) => isoDay(index));
    const sample = sampleIsoDates(dates, 120);
    expect(sample.length).toBeLessThanOrEqual(120);
    expect(sample[0]).toBe(dates[0]);
    expect(sample.at(-1)).toBe(dates.at(-1));
  });

  it("PROVEN-exhaustive: sampling contract over 78,000 size/cap pairs", () => {
    let cases = 0;
    const violations: string[] = [];
    const allDates = Array.from({ length: 600 }, (_, index) => isoDay(index));
    for (let n = 1; n <= 600; n++) {
      const dates = allDates.slice(0, n);
      for (let cap = 1; cap <= 130; cap++) {
        const sample = sampleIsoDates(dates, cap);
        let ordered = true;
        for (let index = 1; index < sample.length; index++) {
          if (sample[index - 1]! >= sample[index]!) ordered = false;
        }
        if (sample.length > Math.min(n, cap)) violations.push(`${n}/${cap}:cap`);
        if (!ordered) violations.push(`${n}/${cap}:order`);
        if (new Set(sample).size !== sample.length) violations.push(`${n}/${cap}:dup`);
        if (
          cap >= 2 &&
          n >= 2 &&
          (sample[0] !== dates[0] || sample.at(-1) !== dates.at(-1))
        ) {
          violations.push(`${n}/${cap}:endpoint`);
        }
        cases += 1;
      }
    }
    expect(violations).toEqual([]);
    expect(cases).toBe(78_000);
  });

  it("TESTED-ONLY: growthSeries honors the same cap and chronological order", () => {
    const points: NavPoint[] = Array.from({ length: 240 }, (_, index) => ({
      date: isoDay(index),
      nav: 10,
    }));
    const transactions = [tx({ date: points[0]!.date, units: 1, amount: 10 })];
    const actual = growthSeries(
      transactions,
      new Map([["118741", points]]),
      new Map([["amfi:1", "118741"]]),
      new Map(),
      new Map([["amfi:1", points[0]!.date]]),
      120,
    );
    expect(actual.length).toBeLessThanOrEqual(120);
    expect(actual.map((p) => p.date)).toEqual([...actual.map((p) => p.date)].sort());
    expect(actual.at(-1)?.date).toBe(points.at(-1)!.date);
  });
});

describe("portfolio position invariants", () => {
  it("TESTED-ONLY: positions keep nonnegative cash buckets and ordered date bounds", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            instrumentId: fc.constantFrom("amfi:1", "amfi:2"),
            date: fc.integer({ min: 0, max: 365 }).map(isoDay),
            kind: fc.constantFrom(
              "buy",
              "sip",
              "sell",
              "switch-in",
              "switch-out",
              "dividend",
              "unknown",
            ),
            units: fc.double({ min: -100, max: 100, noNaN: true }),
            amount: fc.double({ min: 0, max: 100_000, noNaN: true }),
          }),
          { maxLength: 40 },
        ),
        (rows) => {
          const transactions = rows.map((row, index) =>
            tx({ ...row, id: `tx${index}` }),
          );
          for (const position of buildPositions(transactions).values()) {
            expect(position.invested).toBeGreaterThanOrEqual(0);
            expect(position.proceeds).toBeGreaterThanOrEqual(0);
            expect(position.income).toBeGreaterThanOrEqual(0);
            expect(Number.isFinite(position.units)).toBe(true);
            if (position.firstDate && position.lastDate) {
              expect(position.firstDate <= position.lastDate).toBe(true);
            }
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it("TESTED-ONLY: statement coverage ignores post-statement trades and rejects negative units", () => {
    const snap: PortfolioSnapshot = {
      date: "2024-06-30",
      accountId: "cams:1",
      instrumentId: "amfi:1",
      units: 10,
      value: 1000,
    };
    const exact = holdingsFromStatements(
      [tx({ date: "2024-01-01", units: 10 })],
      [snap],
    ).get("amfi:1")!;
    expect(exact).toEqual({ heldUnits: 10, covered: true });

    const withLaterTrade = holdingsFromStatements(
      [
        tx({ id: "a", date: "2024-01-01", units: 10 }),
        tx({ id: "b", date: "2024-07-01", units: 1 }),
      ],
      [snap],
    ).get("amfi:1")!;
    expect(withLaterTrade).toEqual({ heldUnits: 11, covered: true });

    const oversold = holdingsFromStatements(
      [tx({ kind: "sell", date: "2024-07-01", units: 11 })],
      [snap],
    ).get("amfi:1")!;
    expect(oversold.heldUnits).toBeLessThan(0);
    expect(oversold.covered).toBe(false);
  });

  it("TESTED-ONLY: incomplete cost history leaves invested, gain, and XIRR empty", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 100_000, noNaN: true }),
        fc.double({ min: 1, max: 100_000, noNaN: true }),
        (investedAmount, current) => {
          const transactions = [
            tx({ kind: "buy", amount: investedAmount, date: "2023-01-01" }),
          ];
          const positions = buildPositions(transactions);
          const totals = portfolioTotals(
            transactions,
            positions,
            new Map([["amfi:1", current]]),
            "2024-01-01",
            false,
          );
          expect(totals.invested).toBeNull();
          expect(totals.gain).toBeNull();
          expect(totals.gainPct).toBeNull();
          expect(totals.xirr).toBeNull();
          expect(totals.currentValue).toBeCloseTo(current, 8);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("TESTED-ONLY: one buy and one terminal value recover the annualized rate", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 100, max: 100_000, noNaN: true }),
        fc.double({ min: 0.2, max: 5, noNaN: true }),
        fc.integer({ min: 180, max: 3650 }),
        (amount, multiple, days) => {
          const start = isoDay(0);
          const end = isoDay(days);
          const transactions = [tx({ kind: "buy", amount, date: start })];
          const actual = xirrPercent(transactions, amount * multiple, end);
          expect(actual).not.toBeNull();
          const expected = (Math.pow(multiple, 365.25 / days) - 1) * 100;
          expect(actual!).toBeCloseTo(expected, 5);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("portfolio basket and folio invariants", () => {
  it("COUNTEREXAMPLE-fixed: a 0.01-vs-99.99 portfolio does not strand the tiny fund at zero", () => {
    const basket = buildPortfolioBasket(
      [
        { schemeCode: "large", schemeName: "Large", isin: null, value: 99.99000000000666 },
        { schemeCode: "tiny", schemeName: "Tiny", isin: null, value: 0.01 },
      ],
      [],
    );
    expect(basket?.funds.find((fund) => fund.schemeCode === "tiny")?.weight).toBeGreaterThan(0);
  });

  it("TESTED-ONLY: portfolio mirror weights are unique, positive, and cent-sum to 100", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            schemeCode: fc.constantFrom("a", "b", "c", "d"),
            schemeName: fc.string({ minLength: 1, maxLength: 8 }),
            isin: fc.constant(null),
            value: fc.double({ min: 0.01, max: 1_000_000, noNaN: true }),
          }),
          { minLength: 1, maxLength: 12 },
        ),
        (holdings) => {
          const basket = buildPortfolioBasket(holdings, []);
          if (!basket) return;
          const codes = basket.funds.map((fund) => fund.schemeCode);
          expect(new Set(codes).size).toBe(codes.length);
          expect(Math.round(basket.funds.reduce((sum, fund) => sum + fund.weight, 0) * 100)).toBe(10_000);
          for (const fund of basket.funds) {
            expect(fund.weight).toBeGreaterThan(0);
            expect(Math.round(fund.weight * 100)).toBeCloseTo(fund.weight * 100, 8);
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it("PROVEN-exhaustive: registrar and depository folio forms over 24 representatives", () => {
    const folios = ["123", " 123 ", "A-9"];
    const registrars = ["cams", "kfintech"];
    const depositories = ["cdsl", "nsdl"];
    let cases = 0;
    for (const folio of folios) {
      for (const registrar of registrars) {
        for (const depository of depositories) {
          expect(folioGroupKey(`${registrar}:${folio}`)).toBe(`folio:${folio.trim()}`);
          expect(folioGroupKey(`${depository}:folio:${folio}`)).toBe(`folio:${folio.trim()}`);
          cases += 2;
        }
      }
    }
    expect(cases).toBe(24);
    expect(folioGroupKey("manual")).toBe("manual");
  });
});
