import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { InsightsResponse } from "../lib/api/insights";
import type { BacktestResult, Basket, LabSettings, NavPoint } from "../types";
import { ThemeProvider } from "../state/ThemeContext";
import { BacktestView } from "../components/BacktestView";
import { BasketEditor } from "../components/BasketEditor";
import { BasketList } from "../components/BasketList";
import { CasImportDialog } from "../components/CasImportDialog";
import { InsightsPanel } from "../components/InsightsPanel";
import { InvestmentSettings } from "../components/InvestmentSettings";
import { ManualTransactionDialog } from "../components/ManualTransactionDialog";
import { PortfolioWorkspace } from "../components/PortfolioWorkspace";

const {
  labState,
  postInsightsMock,
  ensureFilingsMock,
  uploadFilingMock,
  loadBeesMock,
  getPortfolioMock,
  postCommissionCheckMock,
  postPortfolioHealthMock,
  loadPortfolioNavMock,
  lookupNavMock,
} = vi.hoisted(() => ({
  labState: {
    settings: {
      mode: "lumpsum",
      amount: 100_000,
      period: "Custom",
      customStart: "2023-01-01",
      customEnd: "2024-01-01",
    } as LabSettings,
    setSettings: vi.fn(),
    baskets: [] as Basket[],
    setBaskets: vi.fn(),
    editingId: null as string | null,
    editorSeed: null as Basket | null,
    openEditor: vi.fn(),
    closeEditor: vi.fn(),
    saveBasket: vi.fn(() => true),
    results: [] as BacktestResult[],
    navByCode: {},
    analyzing: false,
    runAnalysis: vi.fn(),
    status: { kind: "ready" },
    insightsStatus: { kind: "ready" },
    reportStatus: vi.fn(),
    workspace: "compare",
    setWorkspace: vi.fn(),
    insightsOpen: true,
    insightsBasketId: "core",
    openInsights: vi.fn(),
    closeInsights: vi.fn(),
  },
  postInsightsMock: vi.fn(),
  ensureFilingsMock: vi.fn(),
  uploadFilingMock: vi.fn(),
  loadBeesMock: vi.fn(),
  getPortfolioMock: vi.fn(),
  postCommissionCheckMock: vi.fn(),
  postPortfolioHealthMock: vi.fn(),
  loadPortfolioNavMock: vi.fn(),
  lookupNavMock: vi.fn(),
}));

vi.mock("../state/LabContext", () => ({
  useLab: () => labState,
  useOptionalLab: () => labState,
}));

vi.mock("../lib/api/benchmarkNav", () => ({
  NIFTY_BEES_CODE: "140084",
  loadNiftyBeesNav: (...args: unknown[]) => loadBeesMock(...args),
}));

vi.mock("../lib/api/insights", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/api/insights")>();
  return {
    ...actual,
    postInsights: (...args: unknown[]) => postInsightsMock(...args),
    ensureFilings: (...args: unknown[]) => ensureFilingsMock(...args),
    uploadFiling: (...args: unknown[]) => uploadFilingMock(...args),
  };
});

vi.mock("../lib/api/portfolio", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/api/portfolio")>();
  return {
    ...actual,
    getPortfolio: (...args: unknown[]) => getPortfolioMock(...args),
    postCommissionCheck: (...args: unknown[]) => postCommissionCheckMock(...args),
    postPortfolioHealth: (...args: unknown[]) => postPortfolioHealthMock(...args),
  };
});

vi.mock("../lib/portfolio/portfolioNav", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/portfolio/portfolioNav")>();
  return {
    ...actual,
    loadCachedPortfolioNav: (...args: unknown[]) => loadPortfolioNavMock(...args),
    lookupNavOnOrBefore: (...args: unknown[]) => lookupNavMock(...args),
    localTodayIso: () => "2026-10-31",
  };
});

const basket: Basket = {
  id: "core",
  name: "Core",
  color: "#0B7A3B",
  active: true,
  funds: [
    {
      schemeCode: "122639",
      schemeName: "Parag Parikh Flexi Cap Fund - Direct Plan - Growth",
      isin: "INF879O01027",
      weight: 60,
      locked: false,
    },
    {
      schemeCode: "120465",
      schemeName: "HDFC Index Fund - BSE Sensex Plan - Direct Plan",
      isin: "INF179K01BF8",
      weight: 40,
      locked: true,
    },
  ],
};

const result: BacktestResult = {
  basketId: "core",
  series: [
    { x: "2023-01-02", y: 100_000, drawdown: 0 },
    { x: "2023-07-03", y: 104_000, drawdown: -2 },
    { x: "2024-01-01", y: 110_000, drawdown: 0 },
  ],
  cashflow: {
    mode: "lumpsum",
    amount: 100_000,
    startIso: "2023-01-02",
    requestedStartIso: "2023-01-01",
  },
  stats: { initial: 100_000, final: 110_000, abs: 10, cagr: 10, mdd: -2 },
};

const insightsResponse: InsightsResponse = {
  asOf: "2026-07-31",
  overlap: null,
  baskets: [
    {
      id: "core",
      missingSchemes: [],
      holdings: [
        { isin: "INE002A01018", name: "Reliance Industries", weight: 12.5 },
        { isin: "INE040A01034", name: "HDFC Bank", weight: 9.25 },
      ],
      sector: { Energy: 12.5, Financial: 9.25 },
      asset: { Equity: 88, Cash: 12 },
      credit: null,
      creditNote: "N/A — no debt holdings",
      equitySplit: { large: 70, mid: 12, small: 6, unclassified: 0 },
      expenseRatio: 0.68,
      expenseIncomplete: false,
      pe: 21.4,
      peIncomplete: false,
      filings: [
        {
          schemeCode: "122639",
          state: "fresh",
          requestedMonth: "2026-08",
          attemptedAt: "2026-08-16T00:00:00Z",
          finishedAt: "2026-08-16T00:00:01Z",
          asOf: "2026-07-31",
          amc: "PPFAS Mutual Fund",
          sourceUrl: "https://amc.example/portfolio.xlsx",
          reason: null,
        },
      ],
      filingCoverage: { covered: 1, total: 1 },
      filingAsOf: "2026-07-31",
    },
  ],
};

function client() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0 } },
  });
}

function renderWithProviders(node: React.ReactNode) {
  const queryClient = client();
  return render(
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>
    </ThemeProvider>,
  );
}

function resetLabState() {
  labState.settings = {
    mode: "lumpsum",
    amount: 100_000,
    period: "Custom",
    customStart: "2023-01-01",
    customEnd: "2024-01-01",
  };
  labState.baskets = [basket];
  labState.editingId = null;
  labState.editorSeed = null;
  labState.results = [result];
  labState.analyzing = false;
  labState.insightsOpen = true;
  labState.insightsBasketId = "core";
}

function snapshotBody() {
  expect(document.body.innerHTML).toMatchSnapshot();
}

describe("rendered DOM characterization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetLabState();
    loadBeesMock.mockResolvedValue([
      { date: "2023-01-02", nav: 100 },
      { date: "2024-01-01", nav: 120 },
    ] as NavPoint[]);
    postInsightsMock.mockResolvedValue(insightsResponse);
    ensureFilingsMock.mockResolvedValue({ fetched: 0, missing: [], amcs: [], filings: [] });
    uploadFilingMock.mockResolvedValue({});
    lookupNavMock.mockResolvedValue(null);
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
    Object.defineProperty(Element.prototype, "scrollBy", {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("pins the populated compare workspace", async () => {
    renderWithProviders(
      <>
        <InvestmentSettings />
        <BacktestView />
      </>,
    );

    await waitFor(() => {
      expect(screen.getByText(/trails Nifty BeES/)).toBeInTheDocument();
    });
    snapshotBody();
  });

  it("pins the populated baskets workspace", () => {
    renderWithProviders(<BasketList />);

    expect(screen.getByRole("heading", { name: "Baskets" })).toBeInTheDocument();
    snapshotBody();
  });

  it("pins the populated portfolio workspace", async () => {
    getPortfolioMock.mockResolvedValue({
      accounts: [{ id: "cams:1", provider: "cams", label: "CAMS · 1" }],
      instruments: [
        {
          id: "amfi:122639",
          kind: "mf",
          name: "Parag Parikh Flexi Cap Fund - Direct Plan - Growth",
          isin: "INF879O01027",
          schemeCode: "122639",
        },
      ],
      transactions: [
        {
          id: "tx-1",
          accountId: "cams:1",
          instrumentId: "amfi:122639",
          date: "2026-01-02",
          kind: "buy",
          units: 100,
          amount: 10_000,
          manual: true,
        },
      ],
      snapshots: [],
    });
    loadPortfolioNavMock.mockResolvedValue({
      "122639": [
        { date: "2026-01-02", nav: 100 },
        { date: "2026-10-31", nav: 125 },
      ],
    });
    postCommissionCheckMock.mockResolvedValue({
      rows: [
        {
          instrumentId: "amfi:122639",
          schemeCode: "122639",
          schemeName: "Parag Parikh Flexi Cap Fund - Regular Plan - Growth",
          directSchemeCode: "122638",
          directSchemeName: "Parag Parikh Flexi Cap Fund - Direct Plan - Growth",
          status: "ready",
          regularExpenseRatio: 1.32,
          directExpenseRatio: 0.63,
          expenseGapPct: 0.69,
          regularExpenseRatioAsOf: "2026-10-31",
          directExpenseRatioAsOf: "2026-10-31",
        },
      ],
    });
    postPortfolioHealthMock.mockResolvedValue({
      coverage: { mfTotal: 1, mfWithFilings: 1, directStockTotal: 0, directStockWithSector: 0 },
      thresholds: { overlap: 30, stock: 15, sector: 30 },
      flags: [],
      overlaps: [],
      stockExposures: [],
      sectorExposures: [],
      duplicateCategories: [],
    });

    renderWithProviders(<PortfolioWorkspace />);

    expect(await screen.findByRole("heading", { name: "Commission check" })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText("₹12,500")).toBeInTheDocument();
    });
    snapshotBody();
  });

  it("pins the populated insights workspace", async () => {
    renderWithProviders(<InsightsPanel />);

    expect(await screen.findByText("Reliance Industries")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Risk & skill" })).toBeInTheDocument();
    });
    snapshotBody();
  });

  it("pins the basket editor dialog", async () => {
    labState.editingId = basket.id;
    renderWithProviders(<BasketEditor />);

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByDisplayValue("Core")).toBeInTheDocument();
    });
    snapshotBody();
  });

  it("pins the CAS import dialog", () => {
    renderWithProviders(
      <CasImportDialog open onOpenChange={vi.fn()} onImported={vi.fn()} />,
    );

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    snapshotBody();
  });

  it("pins the manual transaction dialog", () => {
    renderWithProviders(<ManualTransactionDialog open onOpenChange={vi.fn()} />);

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    snapshotBody();
  });
});
