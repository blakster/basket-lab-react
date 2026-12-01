import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureFilings, filingFileRejected, FILING_MAX_BYTES } from "./insights";
import { fetchNavWithStatus } from "./nav";
import { casFileRejected, postCommissionCheck } from "./portfolio";

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function fetchMockImplementation(body: unknown, status = 200) {
  return vi.fn(async () => jsonResponse(body, status)) as unknown as typeof fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("NAV parser invariants", () => {
  it("COUNTEREXAMPLE-fixed: impossible calendar dates are rejected before normalization", async () => {
    const fetcher = fetchMockImplementation({
      schemes: {
        "1": {
          data: [
            { date: "2024-01-32", nav: 10 },
            { date: "2023-02-29", nav: 10 },
            { date: "2024-02-29", nav: "11" },
            { date: "2024-01-31", nav: 10 },
          ],
        },
      },
    });
    const actual = await fetchNavWithStatus(["1"], "2024-01-01", "2024-12-31", fetcher);
    expect(actual.usedFallback).toBe(false);
    expect(actual.navs["1"]).toEqual([
      { date: "2024-01-31", nav: 10 },
      { date: "2024-02-29", nav: 11 },
    ]);
  });

  it("TESTED-ONLY: malformed rows are dropped without poisoning valid rows or forcing fallback", async () => {
    const fetcher = vi.fn(async () =>
      jsonResponse({
        schemes: {
          "1": {
            data: [
              null,
              "bad",
              { date: "2024-01-02", nav: "10.5" },
              { date: "2024-01-01", nav: "bad" },
              { date: "2024-01-03", nav: 11 },
            ],
          },
        },
      }),
    ) as unknown as typeof fetch;
    const actual = await fetchNavWithStatus(["1"], "2024-01-01", "2024-12-31", fetcher);
    expect(actual.usedFallback).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(actual.navs["1"]).toEqual([
      { date: "2024-01-02", nav: 10.5 },
      { date: "2024-01-03", nav: 11 },
    ]);
  });

  it("TESTED-ONLY: MFAPI fallback validates DD-MM-YYYY and keeps range filtering", async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("tigzig")) return jsonResponse({}, 500);
      return jsonResponse({
        data: [
          { date: "32-01-2024", nav: 99 },
          { date: "01-01-2024", nav: "10" },
          { date: "03-01-2024", nav: "11" },
          { date: "10-01-2025", nav: "12" },
        ],
      });
    }) as unknown as typeof fetch;
    const actual = await fetchNavWithStatus(["1"], "2024-01-02", "2024-12-31", fetcher);
    expect(actual.usedFallback).toBe(true);
    expect(actual.navs["1"]).toEqual([{ date: "2024-01-03", nav: 11 }]);
  });

  it("TESTED-ONLY: chunks contain at most 50 schemes and every requested code gets a key", async () => {
    const codes = Array.from({ length: 51 }, (_, index) => `c${index}`);
    const calls: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return jsonResponse({ schemes: {} });
    }) as unknown as typeof fetch;
    const actual = await fetchNavWithStatus(codes, "2024-01-01", "2024-12-31", fetcher);
    expect(calls).toHaveLength(2);
    const sizes = calls.map((url) => new URL(url).searchParams.get("schemes")!.split(",").length);
    expect(sizes).toEqual([50, 1]);
    expect(Object.keys(actual.navs).sort()).toEqual([...codes].sort());
    expect(Object.values(actual.navs).every((points) => Array.isArray(points))).toBe(true);
  });
});

describe("API request shape invariants", () => {
  it("TESTED-ONLY: ensureFilings dedupes canonical in-flight requests", async () => {
    let resolveFetch: ((response: Response) => void) | null = null;
    const fetcher = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetcher);
    const first = ensureFilings(["b", "a", "a"]);
    const second = ensureFilings(["a", "b"]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    resolveFetch!(jsonResponse({ fetched: 0, missing: [], amcs: [], filings: [] }));
    await expect(first).resolves.toMatchObject({ fetched: 0 });
    await expect(second).resolves.toMatchObject({ fetched: 0 });
  });

  it("TESTED-ONLY: commission checks chunk at 200 ids and concatenate in response order", async () => {
    const bodies: string[] = [];
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(String(init?.body));
      return jsonResponse({ rows: [{ instrumentId: String(bodies.length), status: "missing-direct-plan" }] });
    });
    vi.stubGlobal("fetch", fetcher);
    const ids = Array.from({ length: 205 }, (_, index) => `i${index}`);
    const actual = await postCommissionCheck(ids);
    expect(JSON.parse(bodies[0]!).instrumentIds).toHaveLength(200);
    expect(JSON.parse(bodies[1]!).instrumentIds).toHaveLength(5);
    expect(actual.rows.map((row) => row.instrumentId)).toEqual(["1", "2"]);
  });

  it("PROVEN-exhaustive: filing and CAS accept matrices at their finite boundaries", () => {
    const filingNames = ["a.xlsx", "a.xls", "a.xlsm", "a.csv", "A.XLSX", "a.pdf", "a", "a.xlsx.exe"];
    const expectedFiling = [false, false, false, false, false, true, true, true];
    filingNames.forEach((name, index) => {
      expect(filingFileRejected({ name, size: 1 } as File)).toBe(expectedFiling[index]);
    });
    expect(filingFileRejected({ name: "a.xlsx", size: FILING_MAX_BYTES } as File)).toBe(false);
    expect(filingFileRejected({ name: "a.xlsx", size: FILING_MAX_BYTES + 1 } as File)).toBe(true);

    const casNames = ["a.pdf", "A.PDF", "a.txt", "pdf"];
    const expectedCas = [false, false, true, true];
    casNames.forEach((name, index) => {
      expect(casFileRejected({ name, type: "", size: 1 } as File)).toBe(expectedCas[index]);
    });
  });
});
