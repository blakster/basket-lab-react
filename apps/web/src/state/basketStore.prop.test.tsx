import fc from "fast-check";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import defaults from "../data/defaults.json";
import { isWeightBalanced } from "../lib/weights";
import type { Basket } from "../types";
import { useBasketStore } from "./basketStore";

const { ensureFilingsMock } = vi.hoisted(() => ({
  ensureFilingsMock: vi.fn(async () => ({ fetched: 0, missing: [], amcs: [], filings: [] })),
}));

vi.mock("../lib/api/insights", () => ({ ensureFilings: ensureFilingsMock }));

function basket(id: string, name: string, weight: number): Basket {
  return {
    id,
    name,
    color: "#000",
    active: true,
    funds: [
      {
        schemeCode: "A",
        schemeName: "Fund A",
        isin: null,
        weight,
        locked: false,
      },
    ],
  };
}

describe("bb4c32c/7db5b7a: basket saves require a real name and a balanced total", () => {
  it("accepts exactly named baskets inside the weight window over generated inputs", () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 30 }),
        fc.double({ min: 98.5, max: 101.5, noNaN: true }),
        fc.string({ minLength: 1, maxLength: 8 }),
        (name, weight, id) => {
          window.localStorage.clear();
          const { result, unmount } = renderHook(() => useBasketStore());
          const beforeIds = result.current.baskets.map((row) => row.id).join("\0");
          const candidate = basket(id, name, weight);
          let accepted = false;
          act(() => {
            accepted = result.current.saveBasket(candidate);
          });
          const shouldAccept = isWeightBalanced(weight) && name.trim().length > 0;
          expect(accepted).toBe(shouldAccept);
          if (!shouldAccept) {
            expect(result.current.baskets.map((row) => row.id).join("\0")).toBe(beforeIds);
          } else {
            expect(result.current.baskets.some((row) => row.id === id)).toBe(true);
          }
          unmount();
        },
      ),
      { numRuns: 15 },
    );

    for (const [index, name] of ["", "   "].entries()) {
      window.localStorage.clear();
      const { result, unmount } = renderHook(() => useBasketStore());
      const beforeIds = result.current.baskets.map((row) => row.id).join("\0");
      let accepted = true;
      act(() => {
        accepted = result.current.saveBasket(basket(`blank-${index}`, name, 100));
      });
      expect(accepted).toBe(false);
      expect(result.current.baskets.map((row) => row.id).join("\0")).toBe(beforeIds);
      unmount();
    }
  });
});

describe("80f038b: create-new stays an editor-only draft until save", () => {
  it("opening a seeded editor never appends the draft basket", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 10 }).map((suffix) => `draft-${suffix}`),
        fc.string({ minLength: 1, maxLength: 20 }),
        (id, name) => {
          window.localStorage.clear();
          const { result, unmount } = renderHook(() => useBasketStore());
          const count = result.current.baskets.length;
          const seed = basket(id, name, 100);
          act(() => result.current.openEditor(id, seed));
          expect(result.current.editingId).toBe(id);
          expect(result.current.editorSeed).toEqual(seed);
          expect(result.current.baskets).toHaveLength(count);
          expect(result.current.baskets.some((row) => row.id === id)).toBe(false);
          act(() => result.current.closeEditor());
          expect(result.current.editingId).toBeNull();
          expect(result.current.editorSeed).toBeNull();
          unmount();
        },
      ),
      { numRuns: 15 },
    );
  });
});

describe("persisted basket payloads fail closed to valid defaults", () => {
  it("corrupt or shapeless localStorage never throws or yields blank basket names", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (raw) => {
        window.localStorage.clear();
        window.localStorage.setItem("basket-lab-v1", raw);
        const { result, unmount } = renderHook(() => useBasketStore());
        expect(result.current.baskets.length).toBeGreaterThan(0);
        expect(result.current.baskets.every((row) => row.name.trim().length > 0)).toBe(true);
        unmount();
      }),
      { numRuns: 15 },
    );
  });

  it("malformed persisted basket names are replaced, not blanked", () => {
    window.localStorage.clear();
    window.localStorage.setItem(
      "basket-lab-v1",
      JSON.stringify({
        settings: structuredClone(defaults).settings,
        baskets: [{ ...structuredClone(defaults).baskets[0], name: "   " }],
      }),
    );
    const { result, unmount } = renderHook(() => useBasketStore());
    expect(result.current.baskets[0]!.name).toBe("Untitled basket");
    unmount();
  });
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  ensureFilingsMock.mockClear();
});
