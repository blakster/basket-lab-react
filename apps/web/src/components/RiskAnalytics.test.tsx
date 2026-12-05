import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DrawdownEpisodesTable,
  MonthlyReturnsTable,
  RiskDiagnosticsStrip,
  RiskFreeToggle,
} from "./RiskAnalytics";
import { tailRisk, ulcerIndex, type DatedReturn } from "../lib/risk";
import type { TimePoint } from "../types";

afterEach(() => {
  cleanup();
});

describe("RiskFreeToggle", () => {
  it("renders radio presets without colliding with tab roles and notifies changes", () => {
    const onChange = vi.fn();
    render(<RiskFreeToggle value={0} onChange={onChange} />);

    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    const tbill = screen.getByRole("radio", { name: "6.5% T-Bill" });
    fireEvent.click(tbill);
    expect(onChange).toHaveBeenCalledWith(0.065);
  });
  it("leaves all presets unchecked when stored rf rate matches no preset", () => {
    render(<RiskFreeToggle value={0.05} onChange={vi.fn()} />);
    for (const radio of screen.getAllByRole("radio")) {
      expect(radio).toHaveAttribute("aria-checked", "false");
    }
  });
});

describe("RiskDiagnosticsStrip", () => {
  it("renders em-dash for benchmark metrics when absent and concrete tail/capture values when populated", () => {
    const series: TimePoint[] = Array.from({ length: 25 }, (_, i) => {
      const date = new Date(Date.UTC(2024, 0, 1 + i * 5)).toISOString().slice(0, 10);
      const y = 100 * (1 + (i % 2 === 0 ? 0.01 : -0.02)) ** (i > 10 ? 2 : 1);
      return { x: date, y, drawdown: i === 15 ? -5 : 0 };
    });
    const twrs: DatedReturn[] = Array.from({ length: 24 }, (_, i) => ({
      date: new Date(Date.UTC(2024, 0, 6 + i * 5)).toISOString().slice(0, 10),
      r: (i - 8) * 0.004,
    }));

    const { rerender } = render(
      <RiskDiagnosticsStrip series={series} twrs={twrs} benchTwrs={null} />,
    );

    expect(screen.getByText("Up capture")).toBeInTheDocument();
    expect(screen.getAllByText("—")).toHaveLength(3);
    const tail = tailRisk(twrs.map((d) => d.r))!;
    const ulcer = ulcerIndex(series)!;
    const varCell = screen.getByText("Daily VaR (95%)").nextElementSibling!;
    expect(varCell.textContent).toBe(`−${Math.abs(tail.var95).toFixed(2)}%`);
    const cvarCell = screen.getByText("Daily CVaR (95%)").nextElementSibling!;
    expect(cvarCell.textContent).toBe(`−${Math.abs(tail.cvar95).toFixed(2)}%`);
    const ulcerCell = screen.getByText("Ulcer index").nextElementSibling!;
    expect(ulcerCell.textContent).toBe(`${ulcer.toFixed(2)}%`);

    const benchTwrs: DatedReturn[] = twrs.map((d, i) => ({
      date: d.date,
      r: i < 10 ? 0.008 : -0.006,
    }));
    rerender(<RiskDiagnosticsStrip series={series} twrs={twrs} benchTwrs={benchTwrs} />);
    expect(screen.queryAllByText("—")).toHaveLength(0);
    expect(screen.getByText("Up capture").nextElementSibling!.textContent).toMatch(/%$/);
    expect(screen.getByText("Down capture").nextElementSibling!.textContent).toMatch(/%$/);
    expect(screen.getByText("Monthly win rate").nextElementSibling!.textContent).toMatch(/%$/);
  });
});

describe("MonthlyReturnsTable and DrawdownEpisodesTable", () => {
  it("renders signed monthly cells, YTD header, neutral 0.0% styling, and ongoing drawdowns", () => {
    const twrs: DatedReturn[] = [
      { date: "2024-01-15", r: 0.032 },
      { date: "2024-02-15", r: -0.014 },
      { date: "2025-01-15", r: 0.0001 },
    ];
    const series: TimePoint[] = [
      { x: "2024-01-01", y: 100, drawdown: 0 },
      { x: "2024-01-10", y: 92, drawdown: -8 },
      { x: "2024-01-20", y: 100, drawdown: 0 },
      { x: "2024-02-01", y: 110, drawdown: 0 },
      { x: "2024-02-15", y: 99, drawdown: -10 },
    ];

    render(
      <>
        <MonthlyReturnsTable twrs={twrs} />
        <DrawdownEpisodesTable series={series} />
      </>,
    );

    expect(screen.getByRole("columnheader", { name: "YTD" })).toBeInTheDocument();
    expect(screen.getByText("+3.2%")).toBeInTheDocument();
    expect(screen.getByText("−1.4%")).toBeInTheDocument();
    const ytd2025Cell = screen
      .getByText("2025")
      .closest("tr")!
      .querySelector(".monthly-ytd")!;
    expect(ytd2025Cell).toHaveTextContent("0.0%");
    expect(ytd2025Cell).not.toHaveClass("num-gain");
    expect(ytd2025Cell).not.toHaveClass("num-loss");
    expect(screen.getByText("Worst drawdowns")).toBeInTheDocument();
    expect(screen.getByText("Ongoing")).toBeInTheDocument();
    expect(screen.getByText("−10.00%")).toBeInTheDocument();
    expect(screen.getByText("−8.00%")).toBeInTheDocument();
  });
});
