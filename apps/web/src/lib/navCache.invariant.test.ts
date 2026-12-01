import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readNavCacheEntry } from "./navCache";

const store = new Map<string, unknown>();

vi.mock("idb-keyval", () => ({
  get: async (key: string) => store.get(key),
  set: async (key: string, value: unknown) => void store.set(key, value),
}));

const pointArb = fc.record({
  date: fc
    .integer({ min: 0, max: 400 })
    .map((day) => new Date(Date.UTC(2023, 0, 1 + day)).toISOString().slice(0, 10)),
  nav: fc.double({ min: 1, max: 1000, noNaN: true }),
});

describe("NAV cache read invariant", () => {
  beforeEach(() => store.clear());

  it("TESTED-ONLY: a cached series is ascending and unique by date however it was stored", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(pointArb, { maxLength: 40 }), fc.boolean(), async (points, legacy) => {
        store.set("nav:X", legacy ? points : { points, writtenAt: 1 });
        const entry = await readNavCacheEntry("X");
        const dates = entry!.points.map((point) => point.date);
        expect(dates).toEqual([...new Set(points.map((point) => point.date))].sort());
      }),
    );
  });
});
