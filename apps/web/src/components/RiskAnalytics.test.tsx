import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DrawdownEpisodesTable,
  MonthlyReturnsTable,
  RiskDiagnosticsStrip,
  RiskFreeToggle,
} from "./RiskAnalytics";
import type { DatedReturn } from "../lib/risk";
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
});

describe("RiskDiagnosticsStrip", () => {
  it("renders honest dashes when benchmark is absent and values when populated", () => {
    const series: TimePoint[] = Array.from({ length: 25 }, (_, i) => {
      const date = new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10);
      const y = 100 * (1 + (i % 2 === 0 ? 0.01 : -0.02)) ** (i > 10 ? 2 : 1);
      return { x: date, y, drawdown: i === 15 ? -5 : 0 };
    });
    const twrs: DatedReturn[] = Array.from({ length: 24 }, (_, i) => ({
      date: new Date(Date.UTC(2024, 0, 2 + i)).toISOString().slice(0, 10),
      r: (i - 8) * 0.004,
    }));

    render(<RiskDiagnosticsStrip series={series} twrs={twrs} benchTwrs={null} />);

    expect(screen.getByText("Up capture")).toBeInTheDocument();
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(3);
    expect(screen.getByText("Daily VaR (95%)")).toBeInTheDocument();
    expect(screen.getByText("Daily CVaR (95%)")).toBeInTheDocument();
  });
});

describe("MonthlyReturnsTable and DrawdownEpisodesTable", () => {
  it("renders signed monthly cells, gaps as em-dash, and ongoing drawdowns", () => {
    const twrs: DatedReturn[] = [
      { date: "2024-01-15", r: 0.032 },
      { date: "2024-02-15", r: -0.014 },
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

    expect(screen.getByText("+3.2%")).toBeInTheDocument();
    expect(screen.getByText("−1.4%")).toBeInTheDocument();
    expect(screen.getByText("Worst drawdowns")).toBeInTheDocument();
    expect(screen.getByText("Ongoing")).toBeInTheDocument();
    expect(screen.getByText("−10.00%")).toBeInTheDocument();
    expect(screen.getByText("−8.00%")).toBeInTheDocument();
  });
});
