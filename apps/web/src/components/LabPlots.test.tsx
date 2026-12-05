import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GrowthChart } from "./LabCharts";
import { DrawdownLineChart, GrowthPathChart } from "./LabPlots";
import {
  ChartSyncProvider,
  colorWithAlpha,
  resolveCssColor,
  timeToIso,
} from "./chartSync";
import type { BacktestResult, Basket } from "../types";

const { setDataMock, createChartMock } = vi.hoisted(() => {
  const setData = vi.fn();
  const seriesApi = {
    setData,
    applyOptions: vi.fn(),
    createPriceLine: vi.fn(() => ({})),
    removePriceLine: vi.fn(),
  };
  const timeScaleApi = {
    subscribeVisibleTimeRangeChange: vi.fn(),
    unsubscribeVisibleTimeRangeChange: vi.fn(),
    setVisibleRange: vi.fn(),
    fitContent: vi.fn(),
  };
  const chartApi = {
    addSeries: vi.fn(() => seriesApi),
    removeSeries: vi.fn(),
    applyOptions: vi.fn(),
    subscribeCrosshairMove: vi.fn(),
    unsubscribeCrosshairMove: vi.fn(),
    setCrosshairPosition: vi.fn(),
    clearCrosshairPosition: vi.fn(),
    timeScale: vi.fn(() => timeScaleApi),
    remove: vi.fn(),
  };
  return {
    setDataMock: setData,
    createChartMock: vi.fn(() => chartApi),
  };
});

vi.mock("lightweight-charts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lightweight-charts")>();
  return {
    ...actual,
    createChart: createChartMock,
  };
});

afterEach(() => {
  cleanup();
  setDataMock.mockClear();
  createChartMock.mockClear();
});

describe("chartSync color and time helpers", () => {
  it("converts hex and rgb colors with alpha", () => {
    expect(colorWithAlpha("#21201c", 0.16)).toBe("rgba(33, 32, 28, 0.16)");
    expect(colorWithAlpha("#f00", 0.5)).toBe("rgba(255, 0, 0, 0.5)");
    expect(colorWithAlpha("rgb(10, 20, 30)", 2)).toBe("rgba(10, 20, 30, 1)");
  });

  it("resolves nested CSS custom properties and falls back safely", () => {
    const el = document.createElement("div");
    el.style.setProperty("--inner", "#123456");
    el.style.setProperty("--outer", "var(--inner)");
    document.body.appendChild(el);
    try {
      expect(resolveCssColor(el, "var(--outer)", "#000000")).toBe("#123456");
      expect(resolveCssColor(el, "var(--missing)", "#abcdef")).toBe("#abcdef");
      expect(
        resolveCssColor(el, "var(--missing, rgb(10, 20, 30))", "#000000"),
      ).toBe("rgb(10, 20, 30)");
    } finally {
      el.remove();
    }
  });

  it("normalizes Lightweight Charts Time values to ISO dates", () => {
    expect(timeToIso("2024-06-15")).toBe("2024-06-15");
    expect(timeToIso({ year: 2024, month: 6, day: 5 })).toBe("2024-06-05");
    expect(timeToIso(null)).toBeNull();
  });
});

describe("LabPlots Lightweight Charts wrappers", () => {
  it("renders GrowthPathChart and DrawdownLineChart cleanly in JSDOM", () => {
    const data = [
      { date: "2024-01-01", b_1: 100000, b_2: 100000 },
      { date: "2024-06-01", b_1: 112000, b_2: 108000 },
      { date: "2024-12-31", b_1: 125000, b_2: 115000 },
    ];
    const ddData = [
      { date: "2024-01-01", b_1: 0, b_2: 0 },
      { date: "2024-06-01", b_1: -4.2, b_2: -2.1 },
      { date: "2024-12-31", b_1: 0, b_2: -1.0 },
    ];

    render(
      <ChartSyncProvider>
        <GrowthPathChart
          data={data}
          startAmount={100000}
          series={[
            { key: "b_1", label: "Core", color: "var(--chart-7)", lead: true },
            { key: "b_2", label: "Index", color: "var(--chart-8)" },
          ]}
        />
        <DrawdownLineChart
          data={ddData}
          worstKey="b_1"
          series={[
            { key: "b_1", label: "Core", color: "var(--chart-7)" },
            { key: "b_2", label: "Index", color: "var(--chart-8)" },
          ]}
        />
      </ChartSyncProvider>,
    );

    expect(screen.getByRole("region", { name: "Growth over time" })).toBeInTheDocument();
    expect(screen.getByText(/Core ₹1\.3L/)).toBeInTheDocument();
    expect(screen.getByText(/Index ₹1\.1L/)).toBeInTheDocument();
  });

  it("keeps full resolution beyond 120 points in GrowthChart", () => {
    const uaSpy = vi
      .spyOn(navigator, "userAgent", "get")
      .mockReturnValue("Mozilla/5.0");
    const ctxSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue({} as unknown as CanvasRenderingContext2D);

    const series = Array.from({ length: 200 }, (_, i) => {
      const d = new Date(Date.UTC(2024, 0, 1 + i));
      return {
        x: d.toISOString().slice(0, 10),
        y: 100_000 + i * 250,
        drawdown: 0,
      };
    });
    const baskets: Basket[] = [
      {
        id: "core",
        name: "Core",
        color: "var(--chart-7)",
        active: true,
        funds: [{ schemeCode: "118741", schemeName: "Nifty", isin: null, weight: 100, locked: false }],
      },
    ];
    const results: BacktestResult[] = [
      {
        basketId: "core",
        series,
        stats: {
          initial: 100_000,
          final: series.at(-1)!.y,
          abs: 49.75,
          cagr: 49.75,
          mdd: 0,
        },
      },
    ];

    try {
      render(<GrowthChart results={results} baskets={baskets} />);
      expect(screen.getByText(/Core ₹1\.5L/)).toBeInTheDocument();
      expect(createChartMock).toHaveBeenCalledTimes(1);
      expect(setDataMock).toHaveBeenCalledTimes(1);
      const passedPoints = setDataMock.mock.calls[0]?.[0] as unknown[];
      expect(passedPoints).toHaveLength(200);
    } finally {
      ctxSpy.mockRestore();
      uaSpy.mockRestore();
    }
  });
});
