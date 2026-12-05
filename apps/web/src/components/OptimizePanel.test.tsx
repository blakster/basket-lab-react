import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OptimizeResponse } from "../lib/api/optimize";
import type { Basket, NavPoint } from "../types";
import { OptimizePanel } from "./OptimizePanel";

const { postOptimizeMock } = vi.hoisted(() => ({
  postOptimizeMock: vi.fn(),
}));

vi.mock("../lib/api/optimize", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/api/optimize")>();
  return {
    ...actual,
    postOptimize: (...args: unknown[]) => postOptimizeMock(...args),
  };
});

function renderPanel(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0 } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const twoFundBasket: Basket = {
  id: "core",
  name: "Core",
  color: "var(--chart-7)",
  active: true,
  funds: [
    { schemeCode: "118741", schemeName: "UTI Nifty 50 Index", isin: null, weight: 50, locked: false },
    { schemeCode: "122639", schemeName: "Parag Parikh Flexi Cap", isin: null, weight: 50, locked: false },
  ],
};

const navPts: NavPoint[] = [
  { date: "2024-01-01", nav: 100 },
  { date: "2024-12-31", nav: 120 },
];

describe("OptimizePanel", () => {
  beforeEach(() => {
    postOptimizeMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("shows empty state without fetching for a single-fund basket", () => {
    const oneFund: Basket = {
      ...twoFundBasket,
      funds: [twoFundBasket.funds[0]!],
    };
    renderPanel(
      <OptimizePanel
        basket={oneFund}
        navByCode={{ "118741": navPts }}
        startIso="2024-01-01"
        endIso="2024-12-31"
        rfAnnual={0}
      />,
    );
    expect(screen.getByText("Add at least 2 funds to optimize weights.")).toBeInTheDocument();
    expect(postOptimizeMock).not.toHaveBeenCalled();
  });

  it("shows empty state without fetching when NAV is missing", () => {
    renderPanel(
      <OptimizePanel
        basket={twoFundBasket}
        navByCode={{}}
        startIso="2024-01-01"
        endIso="2024-12-31"
        rfAnnual={0}
      />,
    );
    expect(screen.getByText("Run Compare to load NAV before optimizing weights.")).toBeInTheDocument();
    expect(postOptimizeMock).not.toHaveBeenCalled();
  });

  it("renders strategies, unavailable reason, and triggers Apply / Compare callbacks", async () => {
    const onApplyWeights = vi.fn();
    const onCompareStrategy = vi.fn();
    const response: OptimizeResponse = {
      alignedDays: 240,
      startDate: "2024-01-01",
      endDate: "2024-12-31",
      rfAnnual: 0.065,
      current: {
        label: "Current",
        weights: { "118741": 50, "122639": 50 },
        expectedReturnPct: 14.2,
        volatilityPct: 12.8,
        sharpe: 0.6,
        riskContributions: { "118741": 45, "122639": 55 },
      },
      strategies: {
        min_volatility: {
          available: true,
          label: "Min Volatility",
          weights: { "118741": 70, "122639": 30 },
          expectedReturnPct: 13.5,
          volatilityPct: 11.4,
          sharpe: 0.61,
          riskContributions: { "118741": 70, "122639": 30 },
        },
        max_sharpe: {
          available: false,
          label: "Max Sharpe",
          reason: "No fund outperformed the risk-free rate in this window.",
        },
        hrp: {
          available: true,
          label: "Risk Parity (HRP)",
          weights: { "118741": 62, "122639": 38 },
          expectedReturnPct: 13.8,
          volatilityPct: 11.7,
          sharpe: 0.62,
          riskContributions: { "118741": 50, "122639": 50 },
        },
      },
    };
    postOptimizeMock.mockResolvedValue(response);

    renderPanel(
      <OptimizePanel
        basket={twoFundBasket}
        navByCode={{ "118741": navPts, "122639": navPts }}
        startIso="2024-01-01"
        endIso="2024-12-31"
        rfAnnual={0.065}
        onApplyWeights={onApplyWeights}
        onCompareStrategy={onCompareStrategy}
      />,
    );

    expect(await screen.findByText("Min Volatility")).toBeInTheDocument();
    expect(
      screen.getByText("No fund outperformed the risk-free rate in this window."),
    ).toBeInTheDocument();

    const applyButtons = screen.getAllByRole("button", { name: "Apply weights" });
    fireEvent.click(applyButtons[0]!);
    expect(onApplyWeights).toHaveBeenCalledWith({ "118741": 70, "122639": 30 });
    expect(screen.getByRole("button", { name: "Applied" })).toBeInTheDocument();

    const compareButtons = screen.getAllByRole("button", { name: "Compare" });
    fireEvent.click(compareButtons[1]!);
    expect(onCompareStrategy).toHaveBeenCalledWith(
      "HRP",
      "hrp",
      { "118741": 62, "122639": 38 },
    );

    await waitFor(() => {
      expect(postOptimizeMock).toHaveBeenCalledTimes(1);
    });
  });
});
