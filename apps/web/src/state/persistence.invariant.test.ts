import fc from "fast-check";
import { describe, expect, it } from "vitest";
import defaults from "../data/defaults.json";
import type { Basket, LabSettings } from "../types";
import { parsePersistedLab } from "./basketStore";

const fallback = structuredClone(defaults) as {
  settings: LabSettings;
  baskets: Basket[];
};

const settingsArb = fc.record({
  mode: fc.constantFrom("lumpsum" as const, "sip" as const),
  amount: fc.double({ min: 0, max: 10_000_000, noNaN: true }),
  period: fc.constantFrom("3M" as const, "6M" as const, "1Y" as const, "3Y" as const, "5Y" as const, "10Y" as const, "Custom" as const),
  customStart: fc.option(fc.constant("2024-01-01"), { nil: null }),
  customEnd: fc.option(fc.constant("2024-12-31"), { nil: null }),
});

const basketArb = fc.record({
  id: fc.string({ minLength: 1, maxLength: 12 }).filter((id) => id.trim().length > 0),
  name: fc.string({ minLength: 1, maxLength: 20 }).filter((name) => name.trim().length > 0),
  color: fc.string({ maxLength: 12 }),
  active: fc.boolean(),
  funds: fc.array(
    fc.record({
      schemeCode: fc.string({ minLength: 1, maxLength: 8 }).filter((code) => code.trim() === code && code.length > 0),
      schemeName: fc.string({ maxLength: 20 }),
      isin: fc.option(fc.string({ maxLength: 12 }), { nil: null }),
      weight: fc.double({ min: 0, max: 100, noNaN: true }),
      locked: fc.boolean(),
    }),
    { minLength: 1, maxLength: 5 },
  ),
});

describe("persisted basket store invariants", () => {
  it("COUNTEREXAMPLE-fixed: a stored basket missing funds falls back instead of crashing", () => {
    const corrupt = JSON.stringify({
      settings: fallback.settings,
      baskets: [
        {
          id: "bad",
          name: "Bad",
          color: "#000",
          active: true,
        },
      ],
    });
    const actual = parsePersistedLab(corrupt);
    expect(actual.baskets.map((basket) => basket.id)).toEqual(
      fallback.baskets.map((basket) => basket.id),
    );
  });

  it("TESTED-ONLY: valid entries survive while structurally corrupt entries are dropped", () => {
    const good = fallback.baskets[0]!;
    const actual = parsePersistedLab(
      JSON.stringify({
        settings: fallback.settings,
        baskets: [good, { id: "bad", name: "Bad" }],
      }),
    );
    expect(actual.baskets).toHaveLength(1);
    expect(actual.baskets[0]).toEqual(good);
  });

  it("COUNTEREXAMPLE-fixed: duplicate basket ids or fund rows cannot enter state", () => {
    const good = structuredClone(fallback.baskets[0]!);
    const duplicateId = { ...structuredClone(good), name: "Duplicate" };
    const duplicateFunds = structuredClone(good);
    duplicateFunds.id = "dup-funds";
    duplicateFunds.funds = [...duplicateFunds.funds, duplicateFunds.funds[0]!];
    const actual = parsePersistedLab(
      JSON.stringify({
        settings: fallback.settings,
        baskets: [good, duplicateId, duplicateFunds],
      }),
    );
    expect(actual.baskets).toEqual([good]);

    const onlyDuplicateFunds = parsePersistedLab(
      JSON.stringify({ settings: fallback.settings, baskets: [duplicateFunds] }),
    );
    expect(onlyDuplicateFunds.baskets.map((basket) => basket.id)).toEqual(
      fallback.baskets.map((basket) => basket.id),
    );
  });

  it("TESTED-ONLY: serialized valid settings and baskets round-trip exactly", () => {
    fc.assert(
      fc.property(settingsArb, fc.array(basketArb, { minLength: 1, maxLength: 5 }), (settings, rows) => {
        const baskets = rows.map((basket, basketIndex) => ({
          ...basket,
          id: `${basket.id}-${basketIndex}`,
          funds: basket.funds.map((fund, fundIndex) => ({
            ...fund,
            schemeCode: `${fund.schemeCode}-${fundIndex}`,
          })),
        }));
        const actual = parsePersistedLab(JSON.stringify({ settings, baskets }));
        expect(actual).toEqual({ settings, baskets });
      }),
      { numRuns: 300 },
    );
  });

  it("TESTED-ONLY: malformed JSON, malformed settings, and blank names never enter state", () => {
    expect(parsePersistedLab("not json")).toEqual(fallback);
    const badSettings = parsePersistedLab(
      JSON.stringify({
        settings: { ...fallback.settings, amount: Number.NaN },
        baskets: [fallback.baskets[0]],
      }),
    );
    expect(badSettings.settings).toEqual(fallback.settings);

    const blank = parsePersistedLab(
      JSON.stringify({
        settings: fallback.settings,
        baskets: [{ ...fallback.baskets[0]!, name: "   " }],
      }),
    );
    expect(blank.baskets[0]!.name.trim()).not.toBe("");
  });
});

describe("persisted fund repair", () => {
  it("keeps a basket whose fund was saved without isin or locked", () => {
    const stored = {
      settings: fallback.settings,
      baskets: [
        {
          id: "mine",
          name: "Mine",
          color: "#123456",
          active: true,
          funds: [{ schemeCode: "118741", schemeName: "Fund", weight: 100 }],
        },
      ],
    };

    const { baskets } = parsePersistedLab(JSON.stringify(stored));

    expect(baskets).toEqual([
      {
        ...stored.baskets[0],
        funds: [{ schemeCode: "118741", schemeName: "Fund", isin: null, weight: 100, locked: false }],
      },
    ]);
  });

  it("drops only invalid optional rebalance or rfAnnual without resetting core settings", () => {
    const valid = parsePersistedLab(
      JSON.stringify({
        settings: {
          mode: "sip",
          amount: 25_000,
          period: "5Y",
          customStart: null,
          customEnd: null,
          rebalance: "drift-5",
          rfAnnual: 0.065,
        },
        baskets: fallback.baskets,
      }),
    );
    expect(valid.settings).toEqual({
      mode: "sip",
      amount: 25_000,
      period: "5Y",
      customStart: null,
      customEnd: null,
      rebalance: "drift-5",
      rfAnnual: 0.065,
    });

    const repaired = parsePersistedLab(
      JSON.stringify({
        settings: {
          mode: "sip",
          amount: 25_000,
          period: "5Y",
          customStart: null,
          customEnd: null,
          rebalance: "weekly",
          rfAnnual: 0.9,
        },
        baskets: fallback.baskets,
      }),
    );
    expect(repaired.settings).toEqual({
      mode: "sip",
      amount: 25_000,
      period: "5Y",
      customStart: null,
      customEnd: null,
    });
  });
});
