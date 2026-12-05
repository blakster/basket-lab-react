import { describe, expect, it } from "vitest";
import type { NavPoint, TimePoint } from "../types";
import {
  alphaBeta,
  calmar,
  captureRatios,
  correlation,
  dailyTwrs,
  drawdownEpisodes,
  monthlyReturns,
  navToTwrs,
  rollingCagr,
  sortinoFromTwrs,
  tailRisk,
  ulcerIndex,
  volatilityFromTwrs,
  type CashflowSpec,
  type DatedReturn,
} from "./risk";

function pt(x: string, y: number): TimePoint {
  return { x, y, drawdown: 0 };
}

function iso(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function tradingDates(startIso: string, n: number): string[] {
  const out: string[] = [];
  const d = new Date(`${startIso}T00:00:00`);
  while (out.length < n) {
    const wd = d.getDay();
    if (wd !== 0 && wd !== 6) out.push(iso(d));
    d.setDate(d.getDate() + 1);
  }
  return out;
}

function growingSeries(startIso: string, n: number, startY: number, daily: number): TimePoint[] {
  return tradingDates(startIso, n).map((x, i) => pt(x, startY * (1 + daily) ** i));
}

describe("dailyTwrs", () => {
  it("returns empty when there are fewer than 2 points", () => {
    expect(dailyTwrs([])).toEqual([]);
    expect(dailyTwrs([pt("2024-01-01", 100)])).toEqual([]);
  });

  it("uses value-to-value returns for lumpsum", () => {
    const twrs = dailyTwrs([
      pt("2024-01-01", 100),
      pt("2024-01-02", 101),
      pt("2024-01-03", 99.99),
    ]);
    expect(twrs).toHaveLength(2);
    expect(twrs[0]!.r).toBeCloseTo(0.01, 10);
    expect(twrs[1]!.r).toBeCloseTo(99.99 / 101 - 1, 10);
    expect(twrs[0]!.date).toBe("2024-01-02");
  });

  it("strips SIP cash additions from daily TWR", () => {
    const cashflow: CashflowSpec = {
      mode: "sip",
      amount: 10_000,
      startIso: "2024-01-01",
    };
    const twrs = dailyTwrs(
      [
        pt("2024-01-01", 10_000),
        pt("2024-01-02", 10_100),
        pt("2024-02-01", 20_100),
      ],
      cashflow,
    );
    expect(twrs[0]!.r).toBeCloseTo(0.01, 10);
    expect(twrs[1]!.r).toBeCloseTo(0, 10);
  });

  it("skips a step when a previous value is 0", () => {
    expect(dailyTwrs([pt("2024-01-01", 0), pt("2024-01-02", 100)])).toEqual([]);
  });
});

describe("volatilityFromTwrs", () => {
  it("returns null without at least 2 returns", () => {
    expect(volatilityFromTwrs([])).toBeNull();
    expect(volatilityFromTwrs([0.01])).toBeNull();
  });

  it("returns null when sample stdev is 0", () => {
    expect(volatilityFromTwrs([0.01, 0.01, 0.01])).toBeNull();
  });

  it("annualizes sample stdev as a percent", () => {
    const rs = [0.01, -0.01, 0.02];
    const mean = rs.reduce((a, r) => a + r, 0) / rs.length;
    const sq = rs.reduce((a, r) => a + (r - mean) ** 2, 0) / (rs.length - 1);
    const expected = Math.sqrt(sq) * Math.sqrt(252) * 100;
    expect(volatilityFromTwrs(rs)).toBeCloseTo(expected, 10);
  });
});

describe("sortinoFromTwrs", () => {
  it("returns null when there are no negative returns", () => {
    expect(sortinoFromTwrs([0.01, 0.02, 0.03])).toBeNull();
  });

  it("uses downside deviation only", () => {
    const rs = [0.01, -0.02, 0.03];
    const mean = rs.reduce((a, r) => a + r, 0) / rs.length;
    const down = rs.reduce((a, r) => a + Math.min(r, 0) ** 2, 0) / rs.length;
    const expected = (Math.sqrt(252) * mean) / Math.sqrt(down);
    expect(sortinoFromTwrs(rs)).toBeCloseTo(expected, 10);
  });
});

describe("calmar", () => {
  it("returns null when max drawdown is 0", () => {
    expect(calmar(12, 0)).toBeNull();
  });

  it("is CAGR over absolute max drawdown", () => {
    expect(calmar(15, -20)).toBeCloseTo(0.75, 10);
    expect(calmar(15, 20)).toBeCloseTo(0.75, 10);
  });
});

describe("rollingCagr", () => {
  it("returns null when the series is shorter than the window", () => {
    const series = growingSeries("2024-01-01", 10, 100, 0.001);
    const twrs = dailyTwrs(series);
    expect(rollingCagr(series, twrs, 252)).toBeNull();
  });

  it("reports min, median, and max of window CAGRs", () => {
    const series = growingSeries("2020-01-01", 260, 100, 0.001);
    const twrs = dailyTwrs(series);
    const roll = rollingCagr(series, twrs, 252);
    expect(roll).not.toBeNull();
    expect(roll!.min).toBeLessThanOrEqual(roll!.median);
    expect(roll!.median).toBeLessThanOrEqual(roll!.max);
    expect(roll!.min).toBeGreaterThan(0);
  });
});

describe("alphaBeta", () => {
  it("returns null without overlapping dates or when bench variance is 0", () => {
    expect(
      alphaBeta(
        [{ date: "2024-01-02", r: 0.01 }],
        [{ date: "2024-01-03", r: 0.01 }],
      ),
    ).toBeNull();
    expect(
      alphaBeta(
        [
          { date: "2024-01-02", r: 0.02 },
          { date: "2024-01-03", r: 0.04 },
        ],
        [
          { date: "2024-01-02", r: 0.01 },
          { date: "2024-01-03", r: 0.01 },
        ],
      ),
    ).toBeNull();
  });

  it("recovers beta 2 and ~0 alpha when the basket is 2x the bench", () => {
    const bench = [
      { date: "2024-01-02", r: 0.01 },
      { date: "2024-01-03", r: -0.02 },
      { date: "2024-01-04", r: 0.015 },
    ];
    const basket = bench.map((p) => ({ date: p.date, r: p.r * 2 }));
    const ab = alphaBeta(basket, bench);
    expect(ab).not.toBeNull();
    expect(ab!.beta).toBeCloseTo(2, 8);
    expect(ab!.alpha).toBeCloseTo(0, 8);
  });
});

describe("correlation", () => {
  it("is 1 for identical aligned series", () => {
    const a = [
      { date: "2024-01-02", r: 0.01 },
      { date: "2024-01-03", r: -0.02 },
      { date: "2024-01-04", r: 0.03 },
    ];
    expect(correlation(a, a)).toBeCloseTo(1, 10);
  });

  it("returns null without 2 overlapping dates", () => {
    expect(
      correlation(
        [{ date: "2024-01-02", r: 0.01 }],
        [{ date: "2024-01-02", r: 0.02 }],
      ),
    ).toBeNull();
  });
});

describe("navToTwrs", () => {
  it("converts a NAV series to dated returns", () => {
    const navs: NavPoint[] = [
      { date: "2024-01-01", nav: 100 },
      { date: "2024-01-02", nav: 102 },
    ];
    const twrs = navToTwrs(navs);
    expect(twrs).toHaveLength(1);
    expect(twrs[0]!.date).toBe("2024-01-02");
    expect(twrs[0]!.r).toBeCloseTo(0.02, 10);
  });
});

describe("drawdownEpisodes", () => {
  it("returns empty for monotonically rising or flat series", () => {
    expect(drawdownEpisodes([pt("2024-01-01", 100), pt("2024-01-02", 100)])).toEqual([]);
    expect(drawdownEpisodes(growingSeries("2024-01-01", 10, 100, 0.01))).toEqual([]);
  });

  it("tracks recovered and ongoing episodes ranked deepest-first", () => {
    const series: TimePoint[] = [
      pt("2024-01-01", 100),
      pt("2024-01-11", 90),   // -10%
      pt("2024-01-21", 100),  // recovered in 10d down + 10d rec
      pt("2024-02-01", 120),  // new peak
      pt("2024-02-11", 90),   // -25% ongoing
      pt("2024-02-20", 105),
    ];
    const eps = drawdownEpisodes(series, 5);
    expect(eps).toHaveLength(2);
    expect(eps[0]).toMatchObject({
      depth: -25,
      peakDate: "2024-02-01",
      troughDate: "2024-02-11",
      recoveryDate: null,
      daysToTrough: 10,
      recoveryDays: null,
      totalDays: 19,
      recovered: false,
    });
    expect(eps[1]).toMatchObject({
      depth: -10,
      peakDate: "2024-01-01",
      troughDate: "2024-01-11",
      recoveryDate: "2024-01-21",
      daysToTrough: 10,
      recoveryDays: 10,
      totalDays: 20,
      recovered: true,
    });
    expect(drawdownEpisodes(series, 1)).toHaveLength(1);
  });
});

describe("monthlyReturns", () => {
  it("compounds daily returns per calendar month and YTD, newest year first", () => {
    const twrs: DatedReturn[] = [
      { date: "2023-01-02", r: 0.1 },
      { date: "2023-01-03", r: 0.1 },
      { date: "2024-03-01", r: -0.05 },
    ];
    const rows = monthlyReturns(twrs);
    expect(rows.map((r) => r.year)).toEqual([2024, 2023]);
    expect(rows[0]!.months[2]).toBeCloseTo(-5, 8);
    expect(rows[0]!.months[0]).toBeNull();
    expect(rows[0]!.ytd).toBeCloseTo(-5, 8);
    expect(rows[1]!.months[0]).toBeCloseTo(21, 8);
    expect(rows[1]!.ytd).toBeCloseTo(21, 8);
  });
});

describe("captureRatios", () => {
  it("returns null with fewer than 3 overlapping months", () => {
    const a: DatedReturn[] = [
      { date: "2024-01-02", r: 0.02 },
      { date: "2024-02-02", r: -0.01 },
    ];
    expect(captureRatios(a, a)).toBeNull();
  });

  it("computes ~100% capture for identical series and ~50% for half-beta", () => {
    const bench: DatedReturn[] = [
      { date: "2024-01-02", r: 0.04 },
      { date: "2024-02-02", r: -0.04 },
      { date: "2024-03-02", r: 0.06 },
      { date: "2024-04-02", r: -0.02 },
    ];
    const identical = captureRatios(bench, bench);
    expect(identical).not.toBeNull();
    expect(identical!.upCapture).toBeCloseTo(100, 6);
    expect(identical!.downCapture).toBeCloseTo(100, 6);
    expect(identical!.winRate).toBeCloseTo(50, 6);

    const half = captureRatios(
      bench.map((p) => ({ date: p.date, r: p.r * 0.5 })),
      bench,
    );
    expect(half!.upCapture).toBeCloseTo(50, 1);
    expect(half!.downCapture).toBeCloseTo(50, 1);
  });
});

describe("tailRisk and ulcerIndex", () => {
  it("returns null from tailRisk when fewer than 20 returns exist", () => {
    expect(tailRisk(Array.from({ length: 19 }, () => -0.01))).toBeNull();
  });

  it("computes VaR, CVaR, best/worst day, and Ulcer Index", () => {
    const rs = Array.from({ length: 20 }, (_, i) => (i - 5) * 0.005);
    const tail = tailRisk(rs);
    expect(tail).not.toBeNull();
    expect(tail!.worstDay).toBeCloseTo(-2.5, 8);
    expect(tail!.var95).toBeCloseTo(-2.5, 8);
    expect(tail!.cvar95).toBeLessThanOrEqual(tail!.var95);
    expect(tail!.bestDay).toBeCloseTo(7.0, 8);

    expect(ulcerIndex([pt("2024-01-01", 100)])).toBeNull();
    expect(ulcerIndex(growingSeries("2024-01-01", 5, 100, 0.01))).toBeCloseTo(0, 8);
    const u = ulcerIndex([
      pt("2024-01-01", 100),
      pt("2024-01-02", 90),
      pt("2024-01-03", 100),
    ]);
    expect(u).toBeCloseTo(Math.sqrt(100 / 3), 8);
  });
});
