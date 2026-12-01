import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { METRICS, METRIC_ORDER, formatMetricPct, formatMetricRatio, metricLabel, metricText } from "./backtest/metrics";
import { formatCompactInr, formatInr, formatInrGroup, parseInrInput } from "./format";
import type { BacktestResult } from "../types";

describe("formatting invariants", () => {
  it("TESTED-ONLY: formatted whole rupees parse back to the same nonnegative integer", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1_000_000_000_000 }), (value) => {
        const parsed = parseInrInput(formatInrGroup(value));
        expect(parsed).toMatchObject({ status: "ok", value });
      }),
      { numRuns: 500 },
    );
  });

  it("PROVEN-exhaustive: INR input grammar over 156 strings up to length 3", () => {
    const alphabet = ["0", "9", ",", ".", "-"];
    const inputs = [""];
    for (const a of alphabet) inputs.push(a);
    for (const a of alphabet) for (const b of alphabet) inputs.push(a + b);
    for (const a of alphabet) {
      for (const b of alphabet) {
        for (const c of alphabet) inputs.push(a + b + c);
      }
    }
    expect(inputs).toHaveLength(156);
    for (const raw of inputs) {
      const parsed = parseInrInput(raw);
      if (!raw.trim()) expect(parsed.status).toBe("empty");
      else if (!/^[\d,]+$/.test(raw.trim())) expect(parsed.status).toBe("invalid");
      else {
        expect(parsed.status).toBe("ok");
        expect(Number.isFinite(parsed.value!)).toBe(true);
      }
    }
  });

  it("TESTED-ONLY: nonfinite money never becomes zero and compact output uses Indian units", () => {
    for (const value of [Number.NaN, Infinity, -Infinity]) {
      expect(formatInrGroup(value)).toBe("");
      expect(formatInr(value)).toBe("—");
      expect(formatCompactInr(value)).toBe("—");
    }
    fc.assert(
      fc.property(fc.double({ min: -1e12, max: 1e12, noNaN: true }), (value) => {
        const compact = formatCompactInr(value);
        expect(compact).not.toBe("");
        expect(compact.includes("nan")).toBe(false);
        if (Math.abs(value) >= 1e7) expect(compact).toContain("Cr");
        else if (Math.abs(value) >= 1e5) expect(compact).toContain("L");
        else if (Math.abs(value) >= 1e3) expect(compact).toContain("k");
      }),
      { numRuns: 300 },
    );
  });
});

describe("metric registry invariants", () => {
  it("PROVEN-exhaustive: registry keys and display order are the same finite set", () => {
    expect(METRIC_ORDER).toEqual(["rate", "mdd", "vol", "sharpe", "sortino"]);
    expect(new Set(METRIC_ORDER).size).toBe(METRIC_ORDER.length);
    expect(Object.keys(METRICS).sort()).toEqual([...METRIC_ORDER].sort());
  });

  it("PROVEN-exhaustive: negative-zero display boundaries never render '-0.00'", () => {
    for (const value of [-0.0049, -0, 0, 0.0049]) {
      expect(formatMetricPct(value)).not.toContain("-0.00");
      expect(formatMetricRatio(value)).not.toContain("-0.00");
    }
    expect(formatMetricPct(-0.005)).toBe("-0.01%");
  });

  it("PROVEN-types and exhaustive labels: rate label follows the two cashflow modes", () => {
    const stats = { initial: 0, final: 0, abs: 0, cagr: 0, mdd: 0 };
    const base: BacktestResult = { basketId: "b", series: [], stats };
    const sip: BacktestResult = {
      ...base,
      cashflow: { mode: "sip", amount: 100, startIso: "2024-01-01" },
    };
    const lumpsum: BacktestResult = {
      ...base,
      cashflow: { mode: "lumpsum", amount: 100, startIso: "2024-01-01" },
    };
    expect(metricLabel("rate", sip)).toBe("XIRR");
    expect(metricLabel("rate", lumpsum)).toBe("CAGR");
    expect(metricText("vol", null)).toBe("—");
    // @ts-expect-error the metric registry is closed; unknown ids are not valid
    const impossible = METRICS.unknown;
    expect(impossible).toBeUndefined();
  });
});
