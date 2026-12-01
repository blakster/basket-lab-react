// @vitest-environment node
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { BacktestResult, NavPoint } from "../types";
import {
  BOOT_NAV_RUN,
  beginNavRun,
  commitNavRun,
  finishBadRange,
  finishCached,
  finishFailed,
  finishIdle,
  finishNoNav,
  finishReady,
  navMap,
  navResults,
  navStatus,
  type NavRun,
} from "./navRun";

type Model = Record<string, never>;
type Real = { run: NavRun };

const stats = { initial: 0, final: 0, abs: 0, cagr: 0, mdd: 0 };
const isoArb = fc
  .integer({ min: 0, max: 365 })
  .map((day) => new Date(Date.UTC(2023, 0, 1 + day)).toISOString().slice(0, 10));
const navPointArb = fc.record({
  date: isoArb,
  nav: fc.double({ min: 0.01, max: 1_000, noNaN: true }),
});
const navMapArb = fc
  .array(fc.tuple(fc.constantFrom("A", "B", "C", "D"), fc.array(navPointArb, { maxLength: 6 })), {
    maxLength: 4,
  })
  .map((rows) => Object.fromEntries(rows) as Record<string, NavPoint[]>);
const resultArb = fc.record({
  basketId: fc.string({ minLength: 1, maxLength: 8 }),
  series: fc.array(
    fc.record({
      x: isoArb,
      y: fc.double({ min: 0, max: 10_000, noNaN: true }),
      drawdown: fc.double({ min: -100, max: 0, noNaN: true }),
    }),
    { maxLength: 5 },
  ),
  failed: fc.boolean(),
});

function resultsArb() {
  return fc.array(resultArb, { maxLength: 5 }).map((rows) =>
    rows.map((row) => {
      const typed = row as {
        basketId: string;
        series: { x: string; y: number; drawdown: number }[];
        failed: boolean;
      };
      const result: BacktestResult = {
        basketId: typed.basketId,
        series: typed.series,
        stats: { ...stats },
      };
      if (typed.failed) result.error = "no-nav";
      return result;
    }),
  );
}

function assertAtomicDisplay(run: NavRun) {
  const display = run.display;
  if (display.kind === "idle" || display.kind === "bad-range") {
    expect(navResults(run)).toEqual([]);
    expect(navMap(run)).toEqual({});
  } else {
    expect(navResults(run)).toBe(display.results);
    expect(navMap(run)).toBe(display.navByCode);
  }
  if (display.kind === "cached-nav") {
    expect(navStatus(run)).toEqual({ kind: "cached-nav", detail: display.detail });
  } else {
    expect(navStatus(run)).toEqual({ kind: display.kind });
  }
}

class BeginCommand implements fc.Command<Model, Real> {
  constructor(readonly id: number) {}
  check(): boolean {
    return true;
  }
  run(_model: Model, real: Real) {
    const before = real.run;
    real.run = beginNavRun(before, this.id);
    expect(real.run.id).toBe(this.id);
    expect(real.run.analyzing).toBe(true);
    expect(real.run.display).toBe(before.display);
    assertAtomicDisplay(real.run);
  }
  toString() {
    return `begin(${this.id})`;
  }
}

class FinishSimpleCommand implements fc.Command<Model, Real> {
  constructor(readonly id: number, readonly kind: "idle" | "bad-range" | "failed") {}
  check(): boolean {
    return true;
  }
  run(_model: Model, real: Real) {
    real.run =
      this.kind === "idle"
        ? finishIdle(this.id)
        : this.kind === "bad-range"
          ? finishBadRange(this.id)
          : finishFailed(this.id);
    expect(real.run.analyzing).toBe(false);
    assertAtomicDisplay(real.run);
    if (this.kind === "idle") expect(navStatus(real.run).kind).toBe("idle");
    if (this.kind === "bad-range") expect(navStatus(real.run).kind).toBe("bad-range");
    if (this.kind === "failed") {
      expect(navStatus(real.run).kind).toBe("no-nav");
      expect(navResults(real.run)).toEqual([]);
      expect(navMap(real.run)).toEqual({});
    }
  }
  toString() {
    return `finish-${this.kind}(${this.id})`;
  }
}

class FinishDataCommand implements fc.Command<Model, Real> {
  constructor(
    readonly id: number,
    readonly kind: "ready" | "no-nav" | "cached-nav",
    readonly results: BacktestResult[],
    readonly navByCode: Record<string, NavPoint[]>,
  ) {}
  check(): boolean {
    return true;
  }
  run(_model: Model, real: Real) {
    real.run =
      this.kind === "ready"
        ? finishReady(this.id, this.results, this.navByCode)
        : this.kind === "no-nav"
          ? finishNoNav(this.id, this.results, this.navByCode)
          : finishCached(this.id, this.results, this.navByCode, "2023-12-31");
    expect(real.run.display.kind).toBe(this.kind);
    expect(real.run.analyzing).toBe(false);
    assertAtomicDisplay(real.run);
  }
  toString() {
    return `finish-${this.kind}(${this.id}, ${this.results.length} results)`;
  }
}

class CommitCommand implements fc.Command<Model, Real> {
  constructor(
    readonly id: number,
    readonly results: BacktestResult[],
    readonly navByCode: Record<string, NavPoint[]>,
    readonly staleCodes: string[],
  ) {}
  check(): boolean {
    return true;
  }
  run(_model: Model, real: Real) {
    const stale = new Set(this.staleCodes);
    real.run = commitNavRun(this.id, this.results, this.navByCode, stale);
    const allNoNav =
      this.results.length > 0 && this.results.every((row) => row.error === "no-nav");
    if (allNoNav) {
      expect(real.run.display.kind).toBe("no-nav");
    } else if (stale.size > 0) {
      expect(real.run.display.kind).toBe("cached-nav");
      if (real.run.display.kind === "cached-nav") {
        let latest = "";
        for (const code of stale) {
          for (const point of this.navByCode[code] ?? []) {
            if (point.date > latest) latest = point.date;
          }
        }
        expect(real.run.display.detail).toBe(latest || undefined);
      }
    } else {
      expect(real.run.display.kind).toBe("ready");
    }
    expect(real.run.analyzing).toBe(false);
    assertAtomicDisplay(real.run);
  }
  toString() {
    return `commit(${this.id}, ${this.results.length} results, ${this.staleCodes.length} stale)`;
  }
}

const commandArb = fc.oneof(
  fc.integer({ min: 0, max: 100 }).map((id) => new BeginCommand(id)),
  fc.record({
    id: fc.integer({ min: 0, max: 100 }),
    kind: fc.constantFrom("idle", "bad-range", "failed") as fc.Arbitrary<
      "idle" | "bad-range" | "failed"
    >,
  }).map(({ id, kind }) => new FinishSimpleCommand(id, kind)),
  fc.record({
    id: fc.integer({ min: 0, max: 100 }),
    kind: fc.constantFrom("ready", "no-nav", "cached-nav") as fc.Arbitrary<
      "ready" | "no-nav" | "cached-nav"
    >,
    results: resultsArb(),
    navByCode: navMapArb,
  }).map(({ id, kind, results, navByCode }) =>
    new FinishDataCommand(id, kind, results, navByCode),
  ),
  fc.record({
    id: fc.integer({ min: 0, max: 100 }),
    results: resultsArb(),
    navByCode: navMapArb,
    staleCodes: fc.array(fc.constantFrom("A", "B", "C", "D", "missing"), { maxLength: 4 }),
  }).map(({ id, results, navByCode, staleCodes }) =>
    new CommitCommand(id, results, navByCode, staleCodes),
  ),
);

describe("5e55bb8: NavRun owns results and header status in one state", () => {
  it("keeps display, results, map, and status atomic over arbitrary command sequences", () => {
    fc.assert(
      fc.property(fc.commands([commandArb], { maxCommands: 32 }), (commands) => {
        const real: Real = { run: BOOT_NAV_RUN };
        fc.modelRun(() => ({ model: {}, real }), commands);
        assertAtomicDisplay(real.run);
      }),
      { numRuns: 25 },
    );
  });
});

describe("5c1a2a2/ca36b3f/61ee327: cleared, bad, and failed runs never look LIVE", () => {
  it("guard finishes clear the displayed results and expose the matching status", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100 }),
        fc.constantFrom("idle", "bad-range", "failed") as fc.Arbitrary<
          "idle" | "bad-range" | "failed"
        >,
        (id, kind) => {
          const run =
            kind === "idle"
              ? finishIdle(id)
              : kind === "bad-range"
                ? finishBadRange(id)
                : finishFailed(id);
          expect(navResults(run)).toEqual([]);
          expect(navMap(run)).toEqual({});
          expect(navStatus(run).kind).toBe(kind === "failed" ? "no-nav" : kind);
          expect(run.analyzing).toBe(false);
        },
      ),
      { numRuns: 30 },
    );
  });
});

describe("664937e: no-nav is global only when every active basket fails", () => {
  it("one successful row keeps the commit ready or cached, never blacked out", () => {
    fc.assert(
      fc.property(resultsArb(), navMapArb, fc.boolean(), (rows, navByCode, useStale) => {
        if (!rows.length) return;
        const mixed = [
          ...rows.filter((row) => row.error !== "no-nav"),
          ...rows.filter((row) => row.error === "no-nav"),
        ];
        if (mixed.every((row) => row.error === "no-nav")) return;
        const stale = useStale ? new Set(Object.keys(navByCode).slice(0, 1)) : new Set<string>();
        const run = commitNavRun(1, mixed, navByCode, stale);
        expect(run.display.kind).not.toBe("no-nav");
        expect(navResults(run)).toBe(mixed);
      }),
      { numRuns: 30 },
    );
  });
});
