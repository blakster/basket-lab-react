import { describe, expect, it } from "vitest";
import { backtestBasket, backtestPlan, cagr, skipYearWindow } from "./performance";
import { calculateXirr, calculateXirrSafe } from "./xirr";
import { runIsStale } from "../runFreshness";
import { NAV_A, NAV_B, NAV_SIP } from "../../test/navFixture";
import { dailyTwrs } from "../risk";
import type {
  Basket,
  LabSettings,
  NavPoint,
} from "../../types";

const settings: LabSettings = {
  mode: "lumpsum",
  amount: 1000,
  period: "Custom",
  customStart: "2023-01-01",
  customEnd: "2024-01-01",
};

const basket: Basket = {
  id: "1",
  name: "Mix",
  color: "#000",
  active: true,
  funds: [
    { schemeCode: "A", schemeName: "A", isin: null, weight: 50, locked: false },
    { schemeCode: "B", schemeName: "B", isin: null, weight: 50, locked: false },
  ],
};

describe("cagr", () => {
  it("doubles in one year = 100%", () => {
    expect(cagr(100, 200, 1)).toBeCloseTo(100, 5);
  });
});

describe("backtestBasket lumpsum", () => {
  it("50/50 A+B: 1000 -> 1150, abs 15%", () => {
    const r = backtestBasket(basket, { A: NAV_A, B: NAV_B }, settings);
    expect(r.error).toBeUndefined();
    expect(r.stats.initial).toBe(1000);
    expect(r.stats.final).toBeCloseTo(1150, 6);
    expect(r.stats.abs).toBeCloseTo(15, 6);
    expect(r.stats.cagr).toBeCloseTo(cagr(1000, 1150, 1), 5);
    expect(r.series.at(-1)?.y).toBeCloseTo(1150, 6);
  });

  it("marks no-nav when a fund series is missing", () => {
    const r = backtestBasket(basket, { A: NAV_A }, settings);
    expect(r.error).toBe("no-nav");
  });

  it("marks no-nav when the in-range timeline is empty", () => {
    const r = backtestBasket(basket, { A: NAV_A, B: NAV_B }, {
      ...settings,
      customStart: "2025-01-01",
      customEnd: "2025-12-31",
    });
    expect(r.error).toBe("no-nav");
    expect(r.series).toEqual([]);
    expect(r.stats.final).toBe(0);
    expect(r.stats.abs).toBe(0);
  });

  it("starts from first NAV when a fund launches after the requested start", () => {
    const late: Basket = {
      ...basket,
      funds: [
        { schemeCode: "N", schemeName: "New", isin: null, weight: 100, locked: false },
      ],
    };
    const r = backtestBasket(
      late,
      {
        N: [
          { date: "2023-07-01", nav: 10 },
          { date: "2024-01-01", nav: 12 },
        ],
      },
      settings,
    );
    expect(r.error).toBeUndefined();
    expect(r.stats.initial).toBe(1000);
    expect(r.stats.final).toBeCloseTo(1200, 6);
    expect(r.stats.abs).toBeCloseTo(20, 6);
    const years =
      (new Date("2024-01-01T00:00:00").getTime() -
        new Date("2023-07-01T00:00:00").getTime()) /
      (365 * 86400000);
    expect(r.stats.cagr).toBeCloseTo(cagr(1000, 1200, years), 5);
    expect(r.cashflow?.startIso).toBe("2023-07-01");
    expect(r.series[0]?.x).toBe("2023-07-01");
    expect(r.series[0]?.y).toBeCloseTo(1000, 6);
  });

  it("clips a mixed basket to the newest fund's first NAV", () => {
    const r = backtestBasket(
      basket,
      {
        A: NAV_A,
        B: [
          { date: "2023-07-01", nav: 20 },
          { date: "2024-01-01", nav: 22 },
        ],
      },
      settings,
    );
    expect(r.error).toBeUndefined();
    expect(r.cashflow?.startIso).toBe("2023-07-01");
    expect(r.stats.initial).toBe(1000);
    expect(r.stats.final).toBeGreaterThan(0);
    expect(r.series[0]?.x).toBe("2023-07-01");
  });
});

describe("backtestBasket SIP", () => {
  const sipBasket: Basket = {
    id: "sip",
    name: "SIP",
    color: "#000",
    active: true,
    funds: [
      { schemeCode: "S", schemeName: "S", isin: null, weight: 100, locked: false },
    ],
  };

  const sipSettings: LabSettings = {
    mode: "sip",
    amount: 1000,
    period: "Custom",
    customStart: "2023-01-01",
    customEnd: "2023-04-01",
  };

  it("produces finite XIRR and a real max drawdown on the NAV_SIP fixture", () => {
    const r = backtestBasket(sipBasket, { S: NAV_SIP }, sipSettings);
    expect(r.error).toBeUndefined();
    expect(Number.isFinite(r.stats.cagr)).toBe(true);
    expect(r.stats.mdd).toBeLessThanOrEqual(0);
    expect(r.stats.mdd).toBeCloseTo(-18.75, 6);
    expect(r.stats.initial).toBe(4000);
    expect(r.stats.final).toBeCloseTo(2600, 6);
  });

  it("starts SIP on the first day every weighted fund can be priced", () => {
    const r = backtestBasket(
      basket,
      {
        A: NAV_A,
        B: [
          { date: "2023-06-01", nav: 20 },
          { date: "2024-01-01", nav: 22 },
        ],
      },
      { ...settings, mode: "sip" },
    );
    expect(r.error).toBeUndefined();
    expect(r.cashflow?.startIso).toBe("2023-06-01");
    expect(r.stats.initial).toBeGreaterThan(0);
    expect(r.stats.final).toBeGreaterThan(0);
  });

  it("marks no-nav when a weighted fund has no series at all", () => {
    const r = backtestBasket(sipBasket, {}, sipSettings);
    expect(r.error).toBe("no-nav");
    expect(r.series).toEqual([]);
    expect(r.stats.abs).toBe(0);
  });
});

describe("step-up and skip-year SIP", () => {
  const fund: Basket = {
    id: "s",
    name: "S",
    color: "#000",
    active: true,
    funds: [
      { schemeCode: "S", schemeName: "S", isin: null, weight: 100, locked: false },
    ],
  };
  const nav: NavPoint[] = Array.from({ length: 25 }, (_, i) => {
    const d = new Date("2023-01-01T00:00:00");
    d.setMonth(d.getMonth() + i);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return { date: `${y}-${m}-${day}`, nav: 10 };
  });
  const windowSettings: LabSettings = {
    mode: "sip",
    amount: 1000,
    period: "Custom",
    customStart: nav[0]!.date,
    customEnd: nav[24]!.date,
  };

  it("steps the installment 10% after 12 SIPs", () => {
    const r = backtestPlan(fund, { S: nav }, windowSettings, {
      kind: "sip",
      stepUp: 0.1,
    });
    expect(r.error).toBeUndefined();
    expect(r.stats.initial).toBeCloseTo(12 * 1000 + 12 * 1100 + 1210, 6);
  });

  it("skips SIPs in year two", () => {
    const skip = skipYearWindow(nav[0]!.date, nav[24]!.date);
    expect(skip).not.toBeNull();
    const r = backtestPlan(fund, { S: nav }, windowSettings, {
      kind: "sip",
      stepUp: 0,
      skipStartIso: skip!.skipStartIso,
      skipEndIso: skip!.skipEndIso,
    });
    expect(r.error).toBeUndefined();
    expect(r.stats.initial).toBeLessThan(25 * 1000);
    expect(r.stats.initial).toBeGreaterThan(12 * 1000);
  });

  it("skips the clipped last day when year two runs past the end", () => {
    const end = nav[17]!.date; // 2024-06-01, inside year two
    const skip = skipYearWindow(nav[0]!.date, end);
    expect(skip).toEqual({
      skipStartIso: "2024-01-01",
      skipEndIso: end,
      skipEndInclusive: true,
    });
    const r = backtestPlan(
      fund,
      { S: nav },
      { ...windowSettings, customEnd: end },
      { kind: "sip", stepUp: 0, ...skip! },
    );
    expect(r.error).toBeUndefined();
    // Year one only; no SIP on 2024-01-01 … 2024-06-01 (inclusive).
    expect(r.stats.initial).toBe(12 * 1000);
  });

  it("keeps the second anniversary exclusive when year two fits", () => {
    const skip = skipYearWindow(nav[0]!.date, nav[24]!.date);
    expect(skip).toEqual({
      skipStartIso: "2024-01-01",
      skipEndIso: "2025-01-01",
      skipEndInclusive: false,
    });
    const r = backtestPlan(fund, { S: nav }, windowSettings, {
      kind: "sip",
      stepUp: 0,
      ...skip!,
    });
    // 12 in year one + the 2025-01-01 SIP.
    expect(r.stats.initial).toBe(13 * 1000);
  });

  it("skips year three when requested", () => {
    expect(skipYearWindow("2023-01-01", "2027-01-01", 3)).toEqual({
      skipStartIso: "2025-01-01",
      skipEndIso: "2026-01-01",
      skipEndInclusive: false,
    });
    expect(skipYearWindow("2023-01-01", "2024-12-01", 3)).toBeNull();
  });

  it("has no skip window inside one year", () => {
    expect(skipYearWindow("2023-01-01", "2023-12-01")).toBeNull();
  });
});

describe("fund-order independence", () => {
  // S trades three times; D trades on two extra dates (a +100% spike then a
  // -50% crash). The basket must see every date either fund trades on, so
  // granularity, drawdowns and SIP timing can't depend on which fund's
  // series happens to be `navs`' first entry.
  const SPARSE: NavPoint[] = [
    { date: "2023-01-02", nav: 10 },
    { date: "2023-06-01", nav: 10 },
    { date: "2024-01-01", nav: 10 },
  ];
  const DENSE: NavPoint[] = [
    { date: "2023-01-02", nav: 10 },
    { date: "2023-03-01", nav: 20 },
    { date: "2023-04-01", nav: 10 },
    { date: "2024-01-01", nav: 10 },
  ];
  const mixed: Basket = {
    ...basket,
    funds: [
      { schemeCode: "S", schemeName: "S", isin: null, weight: 50, locked: false },
      { schemeCode: "D", schemeName: "D", isin: null, weight: 50, locked: false },
    ],
  };

  it("lumpsum output is identical in either navs order", () => {
    const sd = backtestBasket(mixed, { S: SPARSE, D: DENSE }, settings);
    const ds = backtestBasket(mixed, { D: DENSE, S: SPARSE }, settings);
    expect(sd).toEqual(ds);
    // Union timeline: the D-only dates 2023-03-01 and 2023-04-01 appear.
    expect(sd.series.map((p) => p.x)).toEqual([
      "2023-01-02",
      "2023-03-01",
      "2023-04-01",
      "2023-06-01",
      "2024-01-01",
    ]);
    // 1500 peak on 2023-03-01 -> 1000 on 2023-04-01.
    expect(sd.stats.mdd).toBeCloseTo(-100 / 3, 6);
  });

  it("sip output is identical in either navs order", () => {
    const sip = { ...settings, mode: "sip" as const };
    const sd = backtestBasket(mixed, { S: SPARSE, D: DENSE }, sip);
    const ds = backtestBasket(mixed, { D: DENSE, S: SPARSE }, sip);
    expect(sd).toEqual(ds);
    // SIPs land on the first union date at/after each monthly anniversary:
    // 01-02, 03-01, 04-01, 06-01, 01-01.
    expect(sd.stats.initial).toBe(5 * sip.amount);
  });
});

describe("calculateXirr", () => {
  it("one year -1000 then +1100 is ~10%", () => {
    const rate = calculateXirr([
      { date: new Date("2023-01-01"), amount: -1000 },
      { date: new Date("2024-01-01"), amount: 1100 },
    ]);
    expect(rate).toBeCloseTo(10, 1);
  });

  it("returns null from calculateXirrSafe when cashflows never change sign", () => {
    expect(
      calculateXirrSafe([
        { date: new Date("2023-01-01"), amount: -1000 },
        { date: new Date("2024-01-01"), amount: -500 },
      ]),
    ).toBeNull();
  });

  it("converges accurately on 1-day ₹0.01 gain and tiny cashflow magnitudes", () => {
    const oneDay = calculateXirrSafe([
      { date: new Date("2024-01-01"), amount: -1000 },
      { date: new Date("2024-01-02"), amount: 1000.01 },
    ]);
    expect(oneDay).not.toBeNull();
    expect(oneDay!).toBeGreaterThan(0.35);
    expect(oneDay!).toBeLessThan(0.38);

    const tiny = calculateXirrSafe([
      { date: new Date("2023-01-01"), amount: -0.0001 },
      { date: new Date("2024-01-01"), amount: 0.0002 },
    ]);
    expect(tiny).not.toBeNull();
    expect(tiny!).toBeCloseTo(100, 0);
  });

  it("clamps month-end SIP schedules instead of skipping February", () => {
    const sipBasket: Basket = {
      id: "m-end",
      name: "Month End",
      color: "var(--chart-1)",
      active: true,
      funds: [{ schemeCode: "M", schemeName: "M", isin: null, weight: 100, locked: false }],
    };
    const r = backtestBasket(
      sipBasket,
      {
        M: [
          { date: "2023-01-31", nav: 10 },
          { date: "2023-02-28", nav: 10 },
          { date: "2023-03-31", nav: 10 },
        ],
      },
      {
        mode: "sip",
        amount: 1000,
        period: "Custom",
        customStart: "2023-01-31",
        customEnd: "2023-03-31",
      },
    );
    expect(r.stats.initial).toBe(3000);
  });

  it("computes lumpsum CAGR to the last available NAV date, not a later holiday end", () => {
    const single: Basket = {
      id: "hol",
      name: "Holiday",
      color: "var(--chart-1)",
      active: true,
      funds: [{ schemeCode: "H", schemeName: "H", isin: null, weight: 100, locked: false }],
    };
    const r = backtestBasket(
      single,
      {
        H: [
          { date: "2023-01-01", nav: 100 },
          { date: "2024-01-01", nav: 120 },
        ],
      },
      {
        mode: "lumpsum",
        amount: 1000,
        period: "Custom",
        customStart: "2023-01-01",
        customEnd: "2024-06-30",
      },
    );
    expect(r.stats.cagr).toBeCloseTo(20, 4);
  });
});

describe("periodic and drift rebalancing", () => {
  function divergingPair(): { A: NavPoint[]; B: NavPoint[] } {
    // 13 monthly dates across 2023-01-01..2024-01-01 plus intermediate 2023-04/07/10 prints.
    const a: NavPoint[] = [];
    const b: NavPoint[] = [];
    const start = new Date("2023-01-01T00:00:00");
    for (let m = 0; m <= 12; m++) {
      const d = new Date(start);
      d.setMonth(d.getMonth() + m);
      const y = d.getFullYear();
      const mo = String(d.getMonth() + 1).padStart(2, "0");
      const iso = `${y}-${mo}-01`;
      // Phase 1 (first 6m): A triples, B flat. Phase 2 (next 6m): A drops by half, B stays flat.
      const navA = m <= 6 ? 10 * (1 + m / 3) : 30 * (1 - (m - 6) / 12);
      a.push({ date: iso, nav: navA });
      b.push({ date: iso, nav: 10 });
    }
    return { A: a, B: b };
  }

  it("treats rebalance 'none' identically to omitted and omits rebalance on cashflow", () => {
    const navs = divergingPair();
    const raw = backtestBasket(basket, navs, settings);
    const explicitNone = backtestBasket(basket, navs, { ...settings, rebalance: "none" });
    expect(explicitNone).toEqual(raw);
    expect(raw.cashflow).not.toHaveProperty("rebalance");
    expect(explicitNone.cashflow).not.toHaveProperty("rebalance");
  });

  it("does not alter a single-fund basket regardless of rebalance frequency", () => {
    const single: Basket = {
      ...basket,
      funds: [{ schemeCode: "A", schemeName: "A", isin: null, weight: 100, locked: false }],
    };
    const navs = { A: divergingPair().A };
    const base = backtestBasket(single, navs, settings);
    const annual = backtestBasket(single, navs, { ...settings, rebalance: "annual" });
    expect(annual.stats).toEqual(base.stats);
    expect(annual.series).toEqual(base.series);
  });

  it("resets weights on semi-annual / quarterly / annual schedule and improves value-capture on mean reversion", () => {
    const navs = divergingPair();
    const buyHold = backtestBasket(basket, navs, settings);
    const semi = backtestBasket(basket, navs, { ...settings, rebalance: "semi-annual" });
    const quarterly = backtestBasket(basket, navs, { ...settings, rebalance: "quarterly" });
    expect(semi.cashflow?.rebalance).toBe("semi-annual");
    expect(quarterly.cashflow?.rebalance).toBe("quarterly");
    // Rebalancing trims A at the 6m peak (30 -> 15) before A halves, ending higher than buy & hold.
    expect(semi.stats.final).toBeGreaterThan(buyHold.stats.final);
    expect(quarterly.stats.final).toBeGreaterThan(buyHold.stats.final);

    // Build a 24-month series so annual rebalancing triggers across the 1Y anniversary.
    const twoYearA: NavPoint[] = [];
    const twoYearB: NavPoint[] = [];
    const baseDate = new Date("2022-01-01T00:00:00");
    for (let m = 0; m <= 24; m++) {
      const d = new Date(baseDate);
      d.setMonth(d.getMonth() + m);
      const y = d.getFullYear();
      const mo = String(d.getMonth() + 1).padStart(2, "0");
      const navA = m <= 12 ? 10 * (1 + m / 6) : 30 * (1 - (m - 12) / 24);
      twoYearA.push({ date: `${y}-${mo}-01`, nav: navA });
      twoYearB.push({ date: `${y}-${mo}-01`, nav: 10 });
    }
    const twoYearSettings: LabSettings = {
      ...settings,
      customStart: "2022-01-01",
      customEnd: "2024-01-01",
    };
    const buyHold2Y = backtestBasket(basket, { A: twoYearA, B: twoYearB }, twoYearSettings);
    const annual = backtestBasket(
      basket,
      { A: twoYearA, B: twoYearB },
      { ...twoYearSettings, rebalance: "annual" },
    );
    expect(annual.cashflow?.rebalance).toBe("annual");
    expect(annual.stats.final).toBeGreaterThan(buyHold2Y.stats.final);
  });

  it("triggers drift-5 rebalancing without inventing jumps in daily TWR", () => {
    const navs = divergingPair();
    const drift = backtestBasket(basket, navs, { ...settings, rebalance: "drift-5" });
    const buyHold = backtestBasket(basket, navs, settings);
    expect(drift.cashflow?.rebalance).toBe("drift-5");
    expect(drift.stats.final).not.toBeCloseTo(buyHold.stats.final, 4);

    // Every daily TWR must reflect market moves only, with zero artificial jump on rebalance.
    const twrs = dailyTwrs(drift.series, drift.cashflow);
    expect(twrs).toHaveLength(drift.series.length - 1);
    for (const point of twrs) {
      expect(Number.isFinite(point.r)).toBe(true);
      expect(Math.abs(point.r)).toBeLessThan(0.5);
    }
  });

  it("supports rebalancing in SIP mode and flags rebalance mismatches in runIsStale", () => {
    const navs = divergingPair();
    const sipBase: LabSettings = { ...settings, mode: "sip", amount: 1000 };
    const sipHold = backtestBasket(basket, navs, sipBase);
    const sipQuarterly = backtestBasket(basket, navs, { ...sipBase, rebalance: "quarterly" });
    expect(sipQuarterly.cashflow?.rebalance).toBe("quarterly");
    expect(sipQuarterly.stats.final).not.toBeCloseTo(sipHold.stats.final, 2);

    expect(runIsStale([sipHold], { ...sipBase, rebalance: "quarterly" }, "2023-01-01")).toBe(true);
    expect(runIsStale([sipQuarterly], { ...sipBase, rebalance: "quarterly" }, "2023-01-01")).toBe(false);
    expect(runIsStale([sipQuarterly], sipBase, "2023-01-01")).toBe(true);
  });
});
