import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LabProvider, useLab } from "../state/LabContext";
import { ThemeProvider } from "../state/ThemeContext";
import { PortfolioWorkspace } from "./PortfolioWorkspace";

const { getPortfolioMock, postCommissionCheckMock, postPortfolioHealthMock, ensureFilingsMock, loadPortfolioNavMock } = vi.hoisted(() => ({
  getPortfolioMock: vi.fn(),
  postCommissionCheckMock: vi.fn(),
  postPortfolioHealthMock: vi.fn(),
  ensureFilingsMock: vi.fn(),
  loadPortfolioNavMock: vi.fn(),
}));

vi.mock("../lib/api/insights", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/api/insights")>();
  return {
    ...actual,
    ensureFilings: (...args: unknown[]) => ensureFilingsMock(...args),
  };
});

vi.mock("../lib/portfolio/portfolioNav", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/portfolio/portfolioNav")>();
  return {
    ...actual,
    loadCachedPortfolioNav: (...args: unknown[]) => loadPortfolioNavMock(...args),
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

function renderWorkspace() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <PortfolioWorkspace />
    </QueryClientProvider>,
  );
}

describe("PortfolioWorkspace commission check", () => {
  beforeEach(() => {
    ensureFilingsMock.mockResolvedValue({ fetched: 0, missing: [], amcs: [], filings: [] });
    loadPortfolioNavMock.mockResolvedValue({});
    getPortfolioMock.mockResolvedValue({
      accounts: [
        { id: "cdsl:folio:123456", provider: "cdsl", label: "MF folio 123456" },
      ],
      instruments: [
        {
          id: "amfi:2002",
          kind: "mf",
          name: "Example Flexi Fund - Regular Plan - Growth",
          isin: "INF0000000R1",
          schemeCode: null,
        },
      ],
      transactions: [],
      snapshots: [
        {
          date: "2026-10-31",
          accountId: "cdsl:folio:123456",
          instrumentId: "amfi:2002",
          units: 100,
          value: 10_000,
        },
      ],
    });
    postPortfolioHealthMock.mockResolvedValue({
      coverage: { mfTotal: 0, mfWithFilings: 0, directStockTotal: 0, directStockWithSector: 0 },
      thresholds: { overlap: 30, stock: 15, sector: 30 },
      flags: [],
      overlaps: [],
      stockExposures: [],
      sectorExposures: [],
      duplicateCategories: [],
    });
    postCommissionCheckMock.mockResolvedValue({
      rows: [
        {
          instrumentId: "amfi:2002",
          schemeCode: "2002",
          schemeName: "Example Flexi Fund - Regular Plan - Growth",
          directSchemeCode: "2001",
          directSchemeName: "Example Flexi Fund - Direct Plan - Growth",
          status: "ready",
          regularExpenseRatio: 1.25,
          directExpenseRatio: 0.64,
          expenseGapPct: 0.61,
          regularExpenseRatioAsOf: "2026-10-31",
          directExpenseRatioAsOf: "2026-10-31",
        },
      ],
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows regular-plan savings against the imported holding's current value", async () => {
    renderWorkspace();

    expect(
      await screen.findByRole("heading", { name: "Commission check" }),
    ).toBeInTheDocument();
    expect(postCommissionCheckMock).toHaveBeenCalledWith(["amfi:2002"]);
    expect(screen.getByText("Switching to direct saves")).toBeInTheDocument();
    expect(screen.getByText("₹61/yr")).toBeInTheDocument();
    expect(screen.getByText("₹309 in 5y · ₹627 in 10y")).toBeInTheDocument();
    expect(
      screen.getAllByText("Direct: Example Flexi Fund - Direct Plan - Growth"),
    ).toHaveLength(2);
    expect(screen.getAllByText("1.25% → 0.64%")).toHaveLength(2);
    expect(screen.getByText("Expense ratios dated 2026-10-31.", { exact: false })).toBeInTheDocument();
  });

  it("shows imported stocks as holdings with their statement values", async () => {
    getPortfolioMock.mockResolvedValue({
      accounts: [
        { id: "cdsl:demat:1200000012345678", provider: "cdsl", label: "Example demat" },
      ],
      instruments: [
        {
          id: "amfi:123456",
          kind: "mf",
          name: "Example Flexi Cap Fund Direct Plan Growth",
          isin: "INF000000001",
          schemeCode: null,
        },
        {
          id: "isin:INE000A01010",
          kind: "stock",
          name: "Example Corp Equity Shares",
          isin: "INE000A01010",
          schemeCode: null,
          symbol: "EXAMPLE",
        },
      ],
      transactions: [
        {
          id: "tx-dividend",
          accountId: "cdsl:demat:1200000012345678",
          instrumentId: "amfi:123456",
          date: "2026-10-15",
          kind: "dividend",
          units: 0,
          amount: 25,
        },
      ],
      snapshots: [
        {
          date: "2026-10-31",
          accountId: "cdsl:demat:1200000012345678",
          instrumentId: "amfi:123456",
          units: 50.5,
          value: 1010,
        },
        {
          date: "2026-10-31",
          accountId: "cdsl:demat:1200000012345678",
          instrumentId: "isin:INE000A01010",
          units: 10,
          value: 1000,
        },
      ],
    });

    renderWorkspace();

    expect(await screen.findByText("Example Corp Equity Shares")).toBeInTheDocument();
    expect(screen.getByText(/Stock · EXAMPLE · Example demat/)).toBeInTheDocument();
    expect(screen.queryByText(/Stock · EXAMPLE · .*no NAV history/)).not.toBeInTheDocument();
    expect(screen.getByText("Cost history incomplete · plus ₹25 dividends")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Example Corp Equity Shares/ }));
    expect(await screen.findByText("Shares: 10.000")).toBeInTheDocument();
    expect(screen.getByText("Statement price: ₹100")).toBeInTheDocument();
    expect(screen.getByText("Valued as of 2026-10-31")).toBeInTheDocument();
    expect(screen.getByText("ISIN INE000A01010")).toBeInTheDocument();
  });

  it("hides statement price when stock snapshots have mixed dates", async () => {
    getPortfolioMock.mockResolvedValue({
      accounts: [
        { id: "cdsl:one", provider: "cdsl", label: "CDSL" },
        { id: "nsdl:two", provider: "nsdl", label: "NSDL" },
      ],
      instruments: [
        {
          id: "isin:INE000A01010",
          kind: "stock",
          name: "Example Corp Equity Shares",
          isin: "INE000A01010",
          schemeCode: null,
          symbol: "EXAMPLE",
        },
      ],
      transactions: [],
      snapshots: [
        { date: "2026-10-31", accountId: "cdsl:one", instrumentId: "isin:INE000A01010", units: 10, value: 1000 },
        { date: "2026-09-30", accountId: "nsdl:two", instrumentId: "isin:INE000A01010", units: 5, value: 450 },
      ],
    });

    renderWorkspace();

    fireEvent.click(await screen.findByRole("button", { name: /Example Corp Equity Shares/ }));
    expect(await screen.findByText("Shares: 15.000")).toBeInTheDocument();
    expect(screen.queryByText(/Statement price:/)).not.toBeInTheDocument();
  });

  it("shows health flags across mutual funds and direct stocks", async () => {
    getPortfolioMock.mockResolvedValue({
      accounts: [{ id: "cdsl:one", provider: "cdsl", label: "Example demat" }],
      instruments: [
        {
          id: "amfi:FLEXA",
          kind: "mf",
          name: "Example Flexi Cap Fund A Direct Growth",
          isin: "INF00000000A",
          schemeCode: "FLEXA",
        },
        {
          id: "isin:INE040A01034",
          kind: "stock",
          name: "HDFC Bank Limited Equity Shares",
          isin: "INE040A01034",
          schemeCode: null,
          symbol: "HDFCBANK",
        },
      ],
      transactions: [],
      snapshots: [
        { date: "2026-10-31", accountId: "cdsl:one", instrumentId: "amfi:FLEXA", units: 50.5, value: 1010 },
        { date: "2026-10-31", accountId: "cdsl:one", instrumentId: "isin:INE040A01034", units: 10, value: 1000 },
      ],
    });
    // Display fixture values are arbitrary; this test verifies rendering and the
    // submitted positions, not backend health arithmetic.
    postPortfolioHealthMock.mockResolvedValue({
      coverage: { mfTotal: 1, mfWithFilings: 1, directStockTotal: 1, directStockWithSector: 1 },
      thresholds: { overlap: 30, stock: 15, sector: 30 },
      flags: [
        { kind: "stock", text: "HDFC Bank is 59.0% of the portfolio" },
        { kind: "category", text: "2 Flexi Cap Fund schemes hold 70.0% of the portfolio" },
      ],
      overlaps: [
        {
          fundAId: "amfi:FLEXA",
          fundAName: "Example Flexi Cap Fund A Direct Growth",
          fundBId: "amfi:FLEXB",
          fundBName: "Example Flexi Cap Fund B Direct Growth",
          portfolioPct: 70,
          pct: 60,
          holdings: [{ name: "HDFC Bank", weightA: 60, weightB: 50, minWeight: 50 }],
        },
      ],
      stockExposures: [
        { key: "i:INE040A01034", name: "HDFC Bank", portfolioPct: 59, directPct: 20, fundPct: 39, sector: "Financial" },
      ],
      sectorExposures: [
        { label: "Financial", portfolioPct: 59, directPct: 20, fundPct: 39 },
      ],
      duplicateCategories: [
        {
          category: "Flexi Cap Fund",
          portfolioPct: 70,
          funds: [
            { instrumentId: "amfi:FLEXA", name: "Example Flexi Cap Fund A Direct Growth", portfolioPct: 40 },
            { instrumentId: "amfi:FLEXB", name: "Example Flexi Cap Fund B Direct Growth", portfolioPct: 30 },
          ],
        },
      ],
    });

    renderWorkspace();

    expect(await screen.findByRole("heading", { name: "Health check" })).toBeInTheDocument();
    expect(await screen.findByText("HDFC Bank is 59.0% of the portfolio")).toBeInTheDocument();
    expect(screen.getByText("2 Flexi Cap Fund schemes hold 70.0% of the portfolio")).toBeInTheDocument();
    expect(screen.getByText("Fund overlap")).toBeInTheDocument();
    expect(screen.getAllByText(/Example Flexi Cap Fund A/).length).toBeGreaterThan(0);
    expect(screen.getByText("Shared: HDFC Bank")).toBeInTheDocument();
    expect(screen.getAllByText("20.0% direct + 39.0% via funds")).toHaveLength(2);
    expect(screen.getByText("Flexi Cap Fund")).toBeInTheDocument();
    expect(screen.getByText(/1\/1 funds have filings/)).toBeInTheDocument();

    expect(postPortfolioHealthMock).toHaveBeenCalled();
    const positions = postPortfolioHealthMock.mock.calls[0][0];
    const mf = positions.find((p: { instrumentId: string }) => p.instrumentId === "amfi:FLEXA");
    const stock = positions.find((p: { instrumentId: string }) => p.instrumentId === "isin:INE040A01034");
    expect(mf.portfolioPct).toBeCloseTo(50.2488, 3);
    expect(stock.portfolioPct).toBeCloseTo(49.7512, 3);
  });

  it("first Analyze in Insights click opens the newly saved portfolio basket in Insights", async () => {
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
      transactions: [],
      snapshots: [
        {
          date: "2026-10-31",
          accountId: "cams:1",
          instrumentId: "amfi:122639",
          units: 100,
          value: 10_000,
        },
      ],
    });
    postCommissionCheckMock.mockResolvedValue({ rows: [] });
    const api: { current: ReturnType<typeof useLab> | null } = { current: null };
    function Spy() {
      api.current = useLab();
      return null;
    }
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, retryDelay: 0 } },
    });
    render(
      <ThemeProvider>
        <LabProvider>
          <Spy />
          <QueryClientProvider client={client}>
            <PortfolioWorkspace />
          </QueryClientProvider>
        </LabProvider>
      </ThemeProvider>,
    );
    const btn = await screen.findByRole("button", { name: /analyze in insights/i });
    fireEvent.click(btn);
    expect(api.current?.workspace).toBe("insights");
    expect(api.current?.insightsBasketId).toBe("portfolio-mirror");
    expect(api.current?.baskets.some((b) => b.id === "portfolio-mirror")).toBe(true);
    window.localStorage.removeItem("basket-lab-v1");
  });
});
