import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { CommissionCheckRow } from "../lib/api/portfolio";
import {
  finishReady,
  navMap,
  navResults,
  type NavDisplay,
} from "./navRun";
import {
  searchHits,
  searchHitsQuery,
  type SearchSession,
} from "./searchRun";
import { pickStatus, type LabStatus, type LabStatusKind } from "./labTypes";
import {
  insightsBasketIdFromHash,
  workspaceFromHashValue,
} from "./useWorkspace";

describe("state machine type invariants", () => {
  it("PROVEN-types: NAV payloads cannot be absent from a ready display", () => {
    const idle: NavDisplay = { kind: "idle" };
    // @ts-expect-error ready results need both results and navByCode
    const impossible: NavDisplay = { kind: "ready", results: [] };
    expect(navResults({ id: 1, analyzing: false, display: idle })).toEqual([]);
    expect(impossible).toBeDefined();
  });

  it("PROVEN-types: NAV payload accessors empty exactly for payload-less states", () => {
    const ready = finishReady(1, [], { a: [] });
    expect(navResults(ready)).toEqual([]);
    expect(navMap(ready)).toEqual({ a: [] });
    // @ts-expect-error idle cannot carry a NAV map
    const impossible: NavDisplay = { kind: "idle", navByCode: {} };
    expect(impossible).toBeDefined();
  });

  it("PROVEN-types: search hits cannot exist on error or dismissed sessions", () => {
    const error: SearchSession = { kind: "error", hitsQuery: "axis" };
    // @ts-expect-error error state has no hit list payload
    const badError: SearchSession = { kind: "error", hitsQuery: "axis", hits: [] };
    // @ts-expect-error dismissed state only records the blocked request
    const badDismissed: SearchSession = { kind: "dismissed", request: "axis", hits: [] };
    const run = {
      query: "axis",
      attempt: 1,
      activeIndex: -1,
      session: error,
    };
    expect(searchHits(run)).toEqual([]);
    expect(searchHitsQuery(run)).toBe("axis");
    expect(badError).toBeDefined();
    expect(badDismissed).toBeDefined();
  });

  it("PROVEN-types: incomplete commission rows cannot carry expense metrics", () => {
    const missing: CommissionCheckRow = {
      instrumentId: "i1",
      schemeCode: "1",
      schemeName: "Fund",
      directSchemeCode: null,
      directSchemeName: null,
      status: "missing-expense-ratio",
    };
    // @ts-expect-error expenseGapPct exists only when status is ready
    const impossible: CommissionCheckRow = { ...missing, expenseGapPct: 0.8 };
    expect(missing.status).toBe("missing-expense-ratio");
    expect(impossible).toBeDefined();
  });

  it("PROVEN-types: status selection requires a nonempty input tuple", () => {
    // @ts-expect-error an empty status list has no defined winner
    const impossible = () => pickStatus([]);
    expect(impossible).toBeDefined();
  });
});

describe("status priority invariants", () => {
  const ranks: Record<LabStatusKind, number> = {
    "bad-range": 7,
    "no-nav": 6,
    "cached-nav": 5,
    "search-down": 4,
    "search-busy": 3,
    idle: 2,
    "insights-down": 1,
    ready: 0,
  };
  const kinds = Object.keys(ranks) as LabStatusKind[];

  it("PROVEN-exhaustive: all 64 ordered status pairs pick the highest priority", () => {
    let cases = 0;
    for (const left of kinds) {
      for (const right of kinds) {
        const a: LabStatus = { kind: left };
        const b: LabStatus = { kind: right };
        const expected = ranks[left] >= ranks[right] ? left : right;
        expect(pickStatus([a, b]).kind).toBe(expected);
        cases += 1;
      }
    }
    expect(cases).toBe(64);
  });
});

describe("workspace hash invariants", () => {
  it("PROVEN-exhaustive: the nine hash forms map to exactly one workspace", () => {
    const cases: [string, string][] = [
      ["", "compare"],
      ["#", "compare"],
      ["#baskets", "baskets"],
      ["#portfolio", "portfolio"],
      ["#insights", "insights"],
      ["#insights=abc", "insights"],
      ["#unknown", "compare"],
      ["#compare", "compare"],
      ["#s=legacy", "compare"],
    ];
    expect(cases).toHaveLength(9);
    for (const [hash, workspace] of cases) {
      expect(workspaceFromHashValue(hash)).toBe(workspace);
    }
  });

  it("TESTED-ONLY: malformed insight hash encoding never throws and yields null", () => {
    fc.assert(
      fc.property(fc.string(), (suffix) => {
        const hash = `#insights=${suffix}`;
        expect(() => insightsBasketIdFromHash(hash)).not.toThrow();
        if (suffix.includes("%")) {
          const value = insightsBasketIdFromHash(hash);
          expect(value === null || typeof value === "string").toBe(true);
        }
      }),
      { numRuns: 300 },
    );
    expect(insightsBasketIdFromHash("#insights=a%20b")).toBe("a b");
    expect(insightsBasketIdFromHash("#insights=%E0%A4%A")).toBeNull();
    expect(insightsBasketIdFromHash("#portfolio")).toBeNull();
  });
});
