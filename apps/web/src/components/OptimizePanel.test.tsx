import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OptimizeResponse } from "../lib/api/optimize";
import type { Basket, NavPoint } from "../types";
import { OptimizePanel } from "./OptimizePanel";

const { postOptimizeMock, fetchNavMock, readNavCacheEntryMock, writeNavCacheMock } = vi.hoisted(() => ({
  postOptimizeMock: vi.fn(),
  fetchNavMock: vi.fn(),
  readNavCacheEntryMock: vi.fn(),
  writeNavCacheMock: vi.fn(),
}));

vi.mock("../lib/api/optimize", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/api/optimize")>();
  return {
    ...actual,
    postOptimize: (...args: unknown[]) => postOptimizeMock(...args),
  };
});

vi.mock("../lib/api/nav", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/api/nav")>();
  return {
    ...actual,
    fetchNav: (...args: unknown[]) => fetchNavMock(...args),
  };
});

vi.mock("../lib/navCache", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/navCache")>();
  return {
    ...actual,
    readNavCacheEntry: (...args: unknown[]) => readNavCacheEntryMock(...args),
    writeNavCache: (...args: unknown[]) => writeNavCacheMock(...args),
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
    fetchNavMock.mockReset();
    readNavCacheEntryMock.mockReset();
    readNavCacheEntryMock.mockResolvedValue(null);
    writeNavCacheMock.mockReset();
    writeNavCacheMock.mockResolvedValue(undefined);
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

  it("renders strategies, sends sliced payload, derives Applied from weights, and triggers Compare", async () => {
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

    const outOfRangeAndInRange: NavPoint[] = [
      { date: "2023-12-15", nav: 95 },
      ...navPts,
      { date: "2025-01-15", nav: 125 },
    ];
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, retryDelay: 0 } },
    });
    const renderView = (b: Basket, navs = { "118741": outOfRangeAndInRange, "122639": outOfRangeAndInRange }) => (
      <QueryClientProvider client={client}>
        <OptimizePanel
          basket={b}
          navByCode={navs}
          startIso="2024-01-01"
          endIso="2024-12-31"
          rfAnnual={0.065}
          onApplyWeights={onApplyWeights}
          onCompareStrategy={onCompareStrategy}
        />
      </QueryClientProvider>
    );

    const { rerender } = render(renderView(twoFundBasket));

    expect(await screen.findByText("Min Volatility")).toBeInTheDocument();
    expect(
      screen.getByText("No fund outperformed the risk-free rate in this window."),
    ).toBeInTheDocument();
    expect(postOptimizeMock).toHaveBeenCalledTimes(1);
    expect(postOptimizeMock).toHaveBeenCalledWith({
      series: { "118741": navPts, "122639": navPts },
      rfAnnual: 0.065,
      currentWeights: { "118741": 50, "122639": 50 },
    });

    const applyButtons = screen.getAllByRole("button", { name: "Apply weights" });
    fireEvent.click(applyButtons[0]!);
    expect(onApplyWeights).toHaveBeenCalledWith({ "118741": 70, "122639": 30 });
    expect(screen.queryByRole("button", { name: "Applied" })).not.toBeInTheDocument();

    // Derived Applied state matches when basket weights match, and resets when edited.
    const appliedBasket: Basket = {
      ...twoFundBasket,
      funds: [
        { ...twoFundBasket.funds[0]!, weight: 70 },
        { ...twoFundBasket.funds[1]!, weight: 30 },
      ],
    };
    rerender(renderView(appliedBasket));
    expect(await screen.findByRole("button", { name: "Applied" })).toBeInTheDocument();

    const editedBasket: Basket = {
      ...twoFundBasket,
      funds: [
        { ...twoFundBasket.funds[0]!, weight: 65 },
        { ...twoFundBasket.funds[1]!, weight: 35 },
      ],
    };
    rerender(renderView(editedBasket));
    expect(await screen.findByText("Min Volatility")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Applied" })).not.toBeInTheDocument();

    const compareButtons = screen.getAllByRole("button", { name: "Compare" });
    fireEvent.click(compareButtons[1]!);
    expect(onCompareStrategy).toHaveBeenCalledWith(
      "HRP",
      "hrp",
      { "118741": 62, "122639": 38 },
    );

    // Changing NAV prices on identical dates invalidates cache and triggers a fresh request.
    const updatedPts: NavPoint[] = [
      { date: "2024-01-01", nav: 100 },
      { date: "2024-12-31", nav: 135 },
    ];
    rerender(renderView(editedBasket, { "118741": updatedPts, "122639": navPts }));
    await waitFor(() => {
      expect(postOptimizeMock).toHaveBeenCalledWith(
        expect.objectContaining({
          series: { "118741": updatedPts, "122639": navPts },
        }),
      );
    });
  });

  it("includes zero-weight candidates by loading their NAV, disambiguates plan names, and discloses locked unlock", async () => {
    const candidateBasket: Basket = {
      ...twoFundBasket,
      funds: [
        { schemeCode: "118741", schemeName: "PPFAS Flexi Cap - Direct Plan - Growth", isin: null, weight: 100, locked: true },
        { schemeCode: "122639", schemeName: "PPFAS Flexi Cap - Regular Plan - Growth", isin: null, weight: 0, locked: false },
      ],
    };
    fetchNavMock.mockResolvedValue({ "122639": navPts });
    postOptimizeMock.mockResolvedValue({
      alignedDays: 2,
      startDate: "2024-01-01",
      endDate: "2024-12-31",
      rfAnnual: 0,
      current: {
        label: "Current",
        weights: { "118741": 100, "122639": 0 },
        expectedReturnPct: 12,
        volatilityPct: 10,
        sharpe: 1.2,
        riskContributions: { "118741": 100, "122639": 0 },
      },
      strategies: {
        min_volatility: {
          available: true,
          label: "Min Volatility",
          weights: { "118741": 55, "122639": 45 },
          expectedReturnPct: 11.5,
          volatilityPct: 9.2,
          sharpe: 1.25,
          riskContributions: { "118741": 55, "122639": 45 },
        },
        max_sharpe: { available: false, label: "Max Sharpe", reason: "Low return" },
        hrp: {
          available: true,
          label: "Risk Parity (HRP)",
          weights: { "118741": 50, "122639": 50 },
          expectedReturnPct: 11.6,
          volatilityPct: 9.4,
          sharpe: 1.23,
          riskContributions: { "118741": 50, "122639": 50 },
        },
      },
    } satisfies OptimizeResponse);

    renderPanel(
      <OptimizePanel
        basket={candidateBasket}
        navByCode={{ "118741": navPts }}
        startIso="2024-01-01"
        endIso="2024-12-31"
        rfAnnual={0}
        onApplyWeights={vi.fn()}
      />,
    );

    expect(await screen.findByText("Min Volatility")).toBeInTheDocument();
    expect(fetchNavMock).toHaveBeenCalledWith(["122639"], "2024-01-01", "2024-12-31");
    expect(writeNavCacheMock).toHaveBeenCalledWith("122639", navPts);
    expect(postOptimizeMock).toHaveBeenCalledWith({
      series: { "118741": navPts, "122639": navPts },
      rfAnnual: 0,
      currentWeights: { "118741": 100, "122639": 0 },
    });
    expect(screen.getAllByText(/Direct Plan/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Regular Plan/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Applying a mix unlocks pinned weights/)).toBeInTheDocument();
  });

  it("ignores stale or partial candidate cache entries, fetches fresh NAV, and persists merged points", async () => {
    const partialStalePts: NavPoint[] = [
      { date: "2024-06-01", nav: 105 },
      { date: "2024-06-05", nav: 106 },
    ];
    readNavCacheEntryMock.mockResolvedValue({
      points: partialStalePts,
      writtenAt: 0,
    });
    fetchNavMock.mockResolvedValue({ "122639": navPts });
    postOptimizeMock.mockResolvedValue({
      alignedDays: 2,
      startDate: "2024-01-01",
      endDate: "2024-12-31",
      rfAnnual: 0,
      current: null,
      strategies: {
        min_volatility: {
          available: true,
          label: "Min Volatility",
          weights: { "118741": 50, "122639": 50 },
          expectedReturnPct: 12,
          volatilityPct: 10,
          sharpe: 1.2,
          riskContributions: { "118741": 50, "122639": 50 },
        },
        max_sharpe: { available: false, label: "Max Sharpe", reason: "Low return" },
        hrp: {
          available: true,
          label: "Risk Parity (HRP)",
          weights: { "118741": 50, "122639": 50 },
          expectedReturnPct: 12,
          volatilityPct: 10,
          sharpe: 1.2,
          riskContributions: { "118741": 50, "122639": 50 },
        },
      },
    } satisfies OptimizeResponse);

    const candidateBasket: Basket = {
      ...twoFundBasket,
      funds: [
        { ...twoFundBasket.funds[0]!, weight: 100 },
        { ...twoFundBasket.funds[1]!, weight: 0 },
      ],
    };

    renderPanel(
      <OptimizePanel
        basket={candidateBasket}
        navByCode={{ "118741": navPts }}
        startIso="2024-01-01"
        endIso="2024-12-31"
        rfAnnual={0}
      />,
    );

    const expectedMerged: NavPoint[] = [
      { date: "2024-01-01", nav: 100 },
      { date: "2024-06-01", nav: 105 },
      { date: "2024-06-05", nav: 106 },
      { date: "2024-12-31", nav: 120 },
    ];
    expect(await screen.findByText("Min Volatility")).toBeInTheDocument();
    expect(fetchNavMock).toHaveBeenCalledWith(["122639"], "2024-01-01", "2024-12-31");
    expect(writeNavCacheMock).toHaveBeenCalledWith("122639", expectedMerged);
    expect(postOptimizeMock).toHaveBeenCalledWith({
      series: { "118741": navPts, "122639": expectedMerged },
      rfAnnual: 0,
      currentWeights: { "118741": 100, "122639": 0 },
    });
  });
});
