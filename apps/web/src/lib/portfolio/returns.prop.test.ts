// @vitest-environment node
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { PortfolioSnapshot, PortfolioTransaction } from "../api/portfolio";
import {
  buildPositions,
  folioGroupKey,
  holdingsFromStatements,
  portfolioTotals,
  xirrPercent,
} from "./returns";

function isoDay(offset: number): string {
  return new Date(Date.UTC(2023, 0, 1 + offset)).toISOString().slice(0, 10);
}

const transactionArb = fc.record({
  id: fc.string({ minLength: 1, maxLength: 8 }),
  accountId: fc.constantFrom("cams:F1", "manual"),
  instrumentId: fc.constantFrom("mf:1", "mf:2"),
  date: fc.integer({ min: 0, max: 300 }).map(isoDay),
  kind: fc.constantFrom("buy", "sip", "sell", "switch-in", "switch-out", "dividend", "other"),
  units: fc.double({ min: 0, max: 100, noNaN: true }),
  amount: fc.double({ min: 0.01, max: 100_000, noNaN: true }),
}) as fc.Arbitrary<PortfolioTransaction>;

function totalsInput() {
  return fc.array(transactionArb, { maxLength: 24 }).map((transactions) => {
    const positions = buildPositions(transactions);
    const values = new Map(
      [...positions.keys()].map((id, index) => [id, 1_000 + index * 137]),
    );
    return { transactions, positions, values };
  });
}

function dividendPayouts(transactions: PortfolioTransaction[]) {
  return transactions.filter((tx) => tx.kind === "dividend" && tx.units === 0);
}

describe("85913d0/f663dd6: incomplete holdings stay honest without hiding dividends", () => {
  it("incomplete coverage nulls unknowable cost, gain, and XIRR while preserving income and proceeds", () => {
    fc.assert(
      fc.property(totalsInput(), fc.boolean(), ({ transactions, positions, values }, complete) => {
        const totals = portfolioTotals(
          transactions,
          positions,
          values,
          "2023-12-31",
          complete,
        );
        const invested = transactions
          .filter((tx) => tx.kind === "buy" || tx.kind === "sip")
          .reduce((sum, tx) => sum + tx.amount, 0);
        const proceeds = transactions
          .filter((tx) => tx.kind === "sell")
          .reduce((sum, tx) => sum + tx.amount, 0);
        const income = dividendPayouts(transactions).reduce((sum, tx) => sum + tx.amount, 0);
        const currentValue = [...positions.keys()].reduce(
          (sum, id) => sum + (values.get(id) ?? 0),
          0,
        );
        expect(totals.currentValue).toBeCloseTo(currentValue, 8);
        expect(totals.proceeds).toBeCloseTo(proceeds, 8);
        expect(totals.income).toBeCloseTo(income, 8);
        if (!complete) {
          expect(totals.invested).toBeNull();
          expect(totals.gain).toBeNull();
          expect(totals.gainPct).toBeNull();
          expect(totals.xirr).toBeNull();
        } else {
          expect(totals.invested).toBeCloseTo(invested, 8);
          if (totals.gain !== null) {
            expect(totals.gain).toBeCloseTo(currentValue + proceeds + income - invested, 8);
          }
        }
      }),
      { numRuns: 60 },
    );
  });

  it("dividend payouts are income without units; reinvested dividends are units without income", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.01, max: 10_000, noNaN: true }),
        fc.double({ min: 0.01, max: 100, noNaN: true }),
        (payoutAmount, reinvestUnits) => {
          const base = {
            id: "tx",
            accountId: "cams:F1",
            instrumentId: "mf:1",
            date: "2023-05-01",
            kind: "dividend",
            amount: payoutAmount,
          };
          const payout: PortfolioTransaction = { ...base, units: 0 };
          const reinvest: PortfolioTransaction = { ...base, units: reinvestUnits };
          const payoutPosition = buildPositions([payout]).get("mf:1")!;
          expect(payoutPosition.units).toBe(0);
          expect(payoutPosition.income).toBeCloseTo(payoutAmount, 8);
          const reinvestPosition = buildPositions([reinvest]).get("mf:1")!;
          expect(reinvestPosition.units).toBeCloseTo(reinvestUnits, 8);
          expect(reinvestPosition.income).toBe(0);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("same-day cashflows never invent an XIRR", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 10_000, noNaN: true }),
        fc.double({ min: 1, max: 10_000, noNaN: true }),
        (buyAmount, value) => {
          const tx: PortfolioTransaction = {
            id: "buy",
            accountId: "manual",
            instrumentId: "mf:1",
            date: "2023-05-01",
            kind: "buy",
            units: 1,
            amount: buyAmount,
          };
          expect(xirrPercent([tx], value, "2023-05-01")).toBeNull();
        },
      ),
      { numRuns: 40 },
    );
  });
});

describe("portfolio folio coverage", () => {
  it("registrar and depository spellings of one folio count one position", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 12 }).filter((folio) => folio.trim().length > 0),
        fc.double({ min: 0, max: 1_000, noNaN: true }),
        fc.integer({ min: 0, max: 250 }),
        (folioText, units, offset) => {
          const folio = folioText.trim();
          const registrar = `cams:${folio}`;
          const depository = `cdsl:folio:${folio}`;
          expect(folioGroupKey(registrar)).toBe(folioGroupKey(depository));
          const snapshots: PortfolioSnapshot[] = [
            { date: isoDay(offset), accountId: registrar, instrumentId: "mf:1", units, value: units * 10 },
            { date: isoDay(offset), accountId: depository, instrumentId: "mf:1", units, value: units * 10 },
          ];
          const holdings = holdingsFromStatements([], snapshots).get("mf:1")!;
          expect(holdings.heldUnits).toBeCloseTo(units, 8);
        },
      ),
      { numRuns: 50 },
    );
  });

  it("clearly negative residual units mark cost coverage incomplete", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.01, max: 100, noNaN: true }),
        fc.double({ min: 1, max: 100, noNaN: true }),
        (held, extraSold) => {
          const snapshot: PortfolioSnapshot = {
            date: "2023-12-31",
            accountId: "cams:F1",
            instrumentId: "mf:1",
            units: held,
            value: held * 10,
          };
          const sale: PortfolioTransaction = {
            id: "sale",
            accountId: "cams:F1",
            instrumentId: "mf:1",
            date: "2024-01-15",
            kind: "sell",
            units: held + extraSold,
            amount: 1,
          };
          const coverage = holdingsFromStatements([sale], [snapshot]).get("mf:1")!;
          expect(coverage.heldUnits).toBeLessThan(0);
          expect(coverage.covered).toBe(false);
        },
      ),
      { numRuns: 40 },
    );
  });
});
