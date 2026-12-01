import fc from "fast-check";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Basket, LabSettings } from "../types";
import { useNavQuery } from "./useNavQuery";

const { fetchNavMock, readNavCacheEntryMock, writeNavCacheMock } = vi.hoisted(() => ({
  fetchNavMock: vi.fn(),
  readNavCacheEntryMock: vi.fn(),
  writeNavCacheMock: vi.fn(),
}));

vi.mock("../lib/api/nav", () => ({
  fetchNav: (...args: unknown[]) => fetchNavMock(...args),
}));

vi.mock("../lib/navCache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/navCache")>()),
  isNavCacheFresh: () => false,
  readNavCacheEntry: (...args: unknown[]) => readNavCacheEntryMock(...args),
  writeNavCache: (...args: unknown[]) => writeNavCacheMock(...args),
}));

function isoDay(offset: number): string {
  return new Date(Date.UTC(2023, 0, 1 + offset)).toISOString().slice(0, 10);
}

function basket(id: string, code: string, weight: number, active = true): Basket {
  return {
    id,
    name: id,
    color: "#000",
    active,
    funds: [
      {
        schemeCode: code,
        schemeName: code,
        isin: null,
        weight,
        locked: false,
      },
    ],
  };
}

function customSettings(amount: number, startOffset: number, endOffset: number): LabSettings {
  return {
    mode: "lumpsum",
    amount,
    period: "Custom",
    customStart: isoDay(startOffset),
    customEnd: isoDay(endOffset),
  };
}

async function runOnce(settings: LabSettings, baskets: Basket[]) {
  const { result, unmount } = renderHook(() => useNavQuery(settings, baskets));
  await act(async () => {
    await result.current.runAnalysis();
  });
  const snapshot = {
    results: result.current.results,
    navByCode: result.current.navByCode,
    navStatus: result.current.navStatus,
    analyzing: result.current.analyzing,
  };
  unmount();
  return snapshot;
}

describe("ca36b3f: inverted Custom ranges are date errors, not NAV outages", () => {
  beforeEach(() => {
    fetchNavMock.mockReset();
    readNavCacheEntryMock.mockReset();
    writeNavCacheMock.mockReset();
    readNavCacheEntryMock.mockResolvedValue(null);
    writeNavCacheMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
  });

  it("never fetches for arbitrary start-after-end windows and reports bad-range", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 20, max: 200 }),
        fc.integer({ min: 1, max: 100 }),
        async (endOffset, gap) => {
          fetchNavMock.mockClear();
          const settings = customSettings(1_000, endOffset + gap, endOffset);
          const run = await runOnce(settings, [basket("b1", "A", 100)]);
          expect(fetchNavMock).not.toHaveBeenCalled();
          expect(run.navStatus.kind).toBe("bad-range");
          expect(run.results).toEqual([]);
          expect(run.navByCode).toEqual({});
          expect(run.analyzing).toBe(false);
        },
      ),
      { numRuns: 10 },
    );
  });
});

describe("5c1a2a2/c2d2f29: guard-cleared runs are idle and empty", () => {
  beforeEach(() => {
    fetchNavMock.mockReset();
    readNavCacheEntryMock.mockReset();
    writeNavCacheMock.mockReset();
    readNavCacheEntryMock.mockResolvedValue(null);
    writeNavCacheMock.mockResolvedValue(undefined);
  });

  it("small amounts, inactive baskets, and unbalanced weights clear a prior success", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("amount", "inactive", "unbalanced"),
        fc.double({ min: 0, max: 99.99, noNaN: true }),
        fc.double({ min: 0, max: 99.8, noNaN: true }),
        fc.double({ min: 1, max: 500, noNaN: true }),
        async (guard, amount, weight, nav) => {
          fetchNavMock.mockReset();
          fetchNavMock.mockResolvedValue({
            A: [
              { date: isoDay(10), nav },
              { date: isoDay(80), nav: nav * 1.1 },
            ],
          });
          const validSettings = customSettings(1_000, 10, 80);
          const validRows = [basket("b1", "A", 100)];
          const { result, rerender, unmount } = renderHook(
            ({ settings, rows }: { settings: LabSettings; rows: Basket[] }) =>
              useNavQuery(settings, rows),
            { initialProps: { settings: validSettings, rows: validRows } },
          );
          await act(async () => {
            await result.current.runAnalysis();
          });
          expect(result.current.results.length).toBeGreaterThan(0);

          fetchNavMock.mockClear();
          const nextRows = [
            basket(
              "b1",
              "A",
              guard === "unbalanced" ? weight : 100,
              guard !== "inactive",
            ),
          ];
          rerender({
            settings: customSettings(guard === "amount" ? amount : 1_000, 10, 80),
            rows: nextRows,
          });
          await act(async () => {
            await result.current.runAnalysis();
          });
          expect(fetchNavMock).not.toHaveBeenCalled();
          expect(result.current.results).toEqual([]);
          expect(result.current.navByCode).toEqual({});
          expect(result.current.navStatus.kind).toBe("idle");
          unmount();
        },
      ),
      { numRuns: 8 },
    );
  });
});

describe("61ee327: failed NAV runs clear results and flag failure", () => {
  beforeEach(() => {
    readNavCacheEntryMock.mockReset();
    writeNavCacheMock.mockReset();
    readNavCacheEntryMock.mockResolvedValue(null);
    writeNavCacheMock.mockResolvedValue(undefined);
  });

  it("a rejected fetch never leaves a prior success visible", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 10, max: 100 }),
        fc.integer({ min: 10, max: 100 }),
        async (startOffset, width) => {
          fetchNavMock.mockReset();
          fetchNavMock.mockRejectedValue(new Error("offline"));
          const run = await runOnce(
            customSettings(1_000, startOffset, startOffset + width),
            [basket("b1", "A", 100)],
          );
          expect(run.navStatus.kind).toBe("no-nav");
          expect(run.results).toEqual([]);
          expect(run.navByCode).toEqual({});
        },
      ),
      { numRuns: 8 },
    );
  });
});

describe("664937e: one active basket's missing NAV does not black out siblings", () => {
  beforeEach(() => {
    readNavCacheEntryMock.mockReset();
    writeNavCacheMock.mockReset();
    readNavCacheEntryMock.mockResolvedValue(null);
    writeNavCacheMock.mockResolvedValue(undefined);
  });

  it("mixed per-basket outcomes remain ready and per-basket isolated", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 10, max: 100 }),
        fc.integer({ min: 10, max: 100 }),
        fc.double({ min: 1, max: 500, noNaN: true }),
        async (startOffset, width, nav) => {
          fetchNavMock.mockReset();
          const start = isoDay(startOffset);
          const end = isoDay(startOffset + width);
          fetchNavMock.mockResolvedValue({
            A: [
              { date: start, nav },
              { date: end, nav: nav * 1.1 },
            ],
          });
          const run = await runOnce(customSettings(1_000, startOffset, startOffset + width), [
            basket("good", "A", 100),
            basket("missing", "B", 100),
          ]);
          const good = run.results.find((row) => row.basketId === "good");
          const missing = run.results.find((row) => row.basketId === "missing");
          expect(good?.error).toBeUndefined();
          expect(missing?.error).toBe("no-nav");
          expect(run.navStatus.kind).not.toBe("no-nav");
          expect(run.navStatus.kind).toBe("ready");
        },
      ),
      { numRuns: 8 },
    );
  });
});
