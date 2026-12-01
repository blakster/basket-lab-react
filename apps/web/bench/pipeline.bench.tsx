import { act, render } from "@testing-library/react";
import { bench, describe, vi } from "vitest";
import { LabProvider, useLab } from "../src/state/LabContext";
import type { Basket } from "../src/types";
import {
  BENCH_HEAVY,
  REALISTIC,
  STRESS,
  consume,
  makeUniverse,
} from "./fixtures";

const { fetchNavMock, cacheMemory } = vi.hoisted(() => ({
  fetchNavMock: vi.fn(),
  cacheMemory: new Map<string, unknown>(),
}));

vi.mock("../src/lib/api/nav", () => ({
  fetchNav: (...args: unknown[]) => fetchNavMock(...args),
}));

vi.mock("idb-keyval", () => ({
  get: async (key: string) => cacheMemory.get(key) ?? undefined,
  set: async (key: string, value: unknown) => {
    cacheMemory.set(key, value);
  },
}));

type LabApi = { current: ReturnType<typeof useLab> | null };

function Consumer({ api }: { api: LabApi }) {
  api.current = useLab();
  return null;
}

function mountPipeline(baskets: Basket[], startIso: string, endIso: string): LabApi {
  window.localStorage.removeItem("basket-lab-v1");
  const api: LabApi = { current: null };
  render(
    <LabProvider>
      <Consumer api={api} />
    </LabProvider>,
  );
  act(() => {
    api.current!.setBaskets(baskets);
    api.current!.setSettings({
      mode: "lumpsum",
      amount: 100000,
      period: "Custom",
      customStart: startIso,
      customEnd: endIso,
    });
  });
  return api;
}

const realistic = makeUniverse(REALISTIC);
const stress = makeUniverse(STRESS);
fetchNavMock.mockImplementation(async (codes: string[]) =>
  Object.fromEntries(codes.map((code) => [code, realistic.navs[code] ?? stress.navs[code] ?? []])),
);

const realisticApi = mountPipeline(
  realistic.baskets,
  realistic.startIso,
  realistic.endIso,
);
const stressApi = mountPipeline(stress.baskets, stress.startIso, stress.endIso);

function forgetCachedNavs(): void {
  for (const key of [...cacheMemory.keys()]) {
    if (key.startsWith("nav:")) cacheMemory.delete(key);
  }
}

describe("run-all-active-baskets pipeline", () => {
  bench(
    "LabProvider warm-cache realistic: 5 baskets x 10 funds x 15y",
    async () => {
      await act(async () => {
        await realisticApi.current!.runAnalysis();
      });
      consume(realisticApi.current!.results);
    },
    BENCH_HEAVY,
  );

  bench(
    "LabProvider cold-cache realistic: 5 baskets x 10 funds x 15y",
    async () => {
      forgetCachedNavs();
      await act(async () => {
        await realisticApi.current!.runAnalysis();
      });
      consume(realisticApi.current!.results);
    },
    BENCH_HEAVY,
  );

  bench(
    "LabProvider warm-cache stress: 50 baskets x 10 funds x 15y (10x)",
    async () => {
      await act(async () => {
        await stressApi.current!.runAnalysis();
      });
      consume(stressApi.current!.results);
    },
    BENCH_HEAVY,
  );
});
