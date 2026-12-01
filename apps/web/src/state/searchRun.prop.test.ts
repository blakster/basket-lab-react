// @vitest-environment node
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { SearchHit } from "../types";
import {
  BOOT_SEARCH_RUN,
  armFetch,
  beginFetch,
  clearAfterSelect,
  dismissSearch,
  failFetch,
  finishFetch,
  moveActive,
  searchHits,
  searchHitsQuery,
  searchListOpen,
  searchPhase,
  searchStale,
  searchStatus,
  typeQuery,
  type SearchRun,
} from "./searchRun";

type Model = {
  query: string;
  sessionKind: string;
  request: string;
};
type Real = { run: SearchRun };

const queryArb = fc.string({ maxLength: 24 });
const hitArb = fc.record({
  schemeCode: fc.string({ minLength: 1, maxLength: 8 }),
  schemeName: fc.string({ minLength: 1, maxLength: 24 }),
  isin: fc.constant(null),
});
const hitsArb = fc.array(hitArb, { maxLength: 8 }) as fc.Arbitrary<SearchHit[]>;

function invariant(run: SearchRun) {
  const session = run.session;
  const hits = searchHits(run);
  if (session.kind === "loading" || session.kind === "ready") {
    expect(hits).toBe(session.hits);
  } else {
    expect(hits).toEqual([]);
  }
  if (session.kind === "dismissed" || session.kind === "idle") {
    expect(searchPhase(run)).toBe("idle");
    expect(searchListOpen(run)).toBe(false);
    expect(searchStatus(run).kind).toBe("ready");
  }
  if (session.kind === "dismissed") {
    expect(searchHitsQuery(run)).toBe("");
  }
  if (session.kind === "loading") {
    expect(searchStatus(run).kind).toBe("search-busy");
    expect(searchPhase(run)).toBe("loading");
  }
  if (session.kind === "error") {
    expect(searchStatus(run).kind).toBe("search-down");
    expect(searchPhase(run)).toBe("error");
  }
  expect(searchListOpen(run)).toBe(
    (session.kind === "loading" || session.kind === "ready") && hits.length > 0,
  );
  const hitsQuery = searchHitsQuery(run);
  expect(searchStale(run)).toBe(hitsQuery.length > 0 && run.query.trim() !== hitsQuery);
}

function updateSessionKind(model: Model, run: SearchRun) {
  model.sessionKind = run.session.kind;
  if (run.session.kind === "loading") model.request = run.session.request;
}

class TypeCommand implements fc.Command<Model, Real> {
  constructor(readonly query: string) {}
  check(): boolean {
    return true;
  }
  run(model: Model, real: Real) {
    const before = real.run;
    real.run = typeQuery(before, this.query);
    if (this.query.trim().length < 2) {
      expect(real.run.session.kind).toBe("idle");
    } else if (before.session.kind === "dismissed") {
      expect(real.run.session.kind).toBe("idle");
    } else {
      expect(real.run.session).toBe(before.session);
    }
    expect(real.run.activeIndex).toBe(-1);
    invariant(real.run);
    model.query = this.query;
    updateSessionKind(model, real.run);
  }
  toString() {
    return `type(${JSON.stringify(this.query)})`;
  }
}

class ArmCommand implements fc.Command<Model, Real> {
  check(): boolean {
    return true;
  }
  run(model: Model, real: Real) {
    const before = real.run;
    real.run = armFetch(before);
    expect(real.run.attempt).toBe(before.attempt + 1);
    if (before.session.kind === "dismissed") expect(real.run.session.kind).toBe("idle");
    else expect(real.run.session).toBe(before.session);
    invariant(real.run);
    updateSessionKind(model, real.run);
  }
  toString() {
    return "arm";
  }
}

class DismissCommand implements fc.Command<Model, Real> {
  check(): boolean {
    return true;
  }
  run(model: Model, real: Real) {
    real.run = dismissSearch(real.run);
    const trimmed = real.run.query.trim();
    if (trimmed.length >= 2) {
      expect(real.run.session).toEqual({ kind: "dismissed", request: trimmed });
    } else {
      expect(real.run.session.kind).toBe("idle");
    }
    expect(real.run.activeIndex).toBe(-1);
    invariant(real.run);
    updateSessionKind(model, real.run);
  }
  toString() {
    return "dismiss";
  }
}

class BeginCommand implements fc.Command<Model, Real> {
  check(model: Readonly<Model>): boolean {
    return model.query.trim().length >= 2 && model.sessionKind !== "loading";
  }
  run(model: Model, real: Real) {
    const before = real.run;
    const request = before.query.trim();
    const next = beginFetch(before, request);
    if (before.session.kind === "dismissed" && before.session.request === request) {
      expect(next).toBeNull();
      real.run = before;
    } else {
      expect(next).not.toBeNull();
      real.run = next!;
      expect(real.run.session.kind).toBe("loading");
      if (real.run.session.kind === "loading") {
        expect(real.run.session.request).toBe(request);
        expect(real.run.session.hits).toEqual(searchHits(before));
        expect(real.run.session.hitsQuery).toBe(searchHitsQuery(before));
      }
    }
    invariant(real.run);
    updateSessionKind(model, real.run);
  }
  toString() {
    return "begin-current";
  }
}

class FinishCommand implements fc.Command<Model, Real> {
  constructor(readonly hits: SearchHit[], readonly mismatch: boolean) {}
  check(model: Readonly<Model>): boolean {
    return model.sessionKind === "loading";
  }
  run(model: Model, real: Real) {
    const before = real.run;
    const request = before.session.kind === "loading" ? before.session.request : model.request;
    const responseFor = this.mismatch ? `${request} stale` : request;
    const next = finishFetch(before, responseFor, this.hits);
    if (this.mismatch) {
      expect(next).toBeNull();
      expect(real.run).toBe(before);
    } else {
      expect(next).not.toBeNull();
      real.run = next!;
      expect(real.run.session).toEqual({ kind: "ready", hits: this.hits, hitsQuery: request });
      expect(real.run.activeIndex).toBe(-1);
    }
    invariant(real.run);
    updateSessionKind(model, real.run);
  }
  toString() {
    return `finish(${this.hits.length}, mismatch=${this.mismatch})`;
  }
}

class FailCommand implements fc.Command<Model, Real> {
  constructor(readonly mismatch: boolean) {}
  check(model: Readonly<Model>): boolean {
    return model.sessionKind === "loading";
  }
  run(model: Model, real: Real) {
    const before = real.run;
    const request = before.session.kind === "loading" ? before.session.request : model.request;
    const responseFor = this.mismatch ? `${request} stale` : request;
    const next = failFetch(before, responseFor);
    if (this.mismatch) {
      expect(next).toBeNull();
      expect(real.run).toBe(before);
    } else {
      expect(next).not.toBeNull();
      real.run = next!;
      expect(real.run.session).toEqual({ kind: "error", hitsQuery: request });
    }
    invariant(real.run);
    updateSessionKind(model, real.run);
  }
  toString() {
    return `fail(mismatch=${this.mismatch})`;
  }
}

class ClearSelectCommand implements fc.Command<Model, Real> {
  check(): boolean {
    return true;
  }
  run(model: Model, real: Real) {
    const before = real.run;
    real.run = clearAfterSelect(before);
    expect(real.run.query).toBe("");
    expect(real.run.attempt).toBe(before.attempt);
    expect(real.run.session.kind).toBe("idle");
    expect(real.run.activeIndex).toBe(-1);
    invariant(real.run);
    model.query = "";
    updateSessionKind(model, real.run);
  }
  toString() {
    return "clear-after-select";
  }
}

class MoveActiveCommand implements fc.Command<Model, Real> {
  constructor(readonly index: number) {}
  check(): boolean {
    return true;
  }
  run(model: Model, real: Real) {
    real.run = moveActive(real.run, this.index);
    expect(real.run.activeIndex).toBe(this.index);
    invariant(real.run);
    updateSessionKind(model, real.run);
  }
  toString() {
    return `move(${this.index})`;
  }
}

const commandArb = fc.oneof(
  queryArb.map((query) => new TypeCommand(query)),
  fc.constant(new ArmCommand()),
  fc.constant(new DismissCommand()),
  fc.constant(new BeginCommand()),
  fc.record({ hits: hitsArb, mismatch: fc.boolean() }).map(
    ({ hits, mismatch }) => new FinishCommand(hits, mismatch),
  ),
  fc.boolean().map((mismatch) => new FailCommand(mismatch)),
  fc.constant(new ClearSelectCommand()),
  fc.integer({ min: -2, max: 12 }).map((index) => new MoveActiveCommand(index)),
);

describe("30c63c2: SearchRun owns dismiss and fetch in one state", () => {
  it("dismissal, stale responses, retries, and hits stay consistent over arbitrary command sequences", () => {
    fc.assert(
      fc.property(fc.commands([commandArb], { maxCommands: 36 }), (commands) => {
        const real: Real = { run: BOOT_SEARCH_RUN };
        fc.modelRun(
          () => ({ model: { query: "", sessionKind: "idle", request: "" }, real }),
          commands,
        );
        invariant(real.run);
      }),
      { numRuns: 25 },
    );
  });
});

describe("30c63c2: a dismissed request cannot refetch or reopen", () => {
  it("holds for arbitrary query text until typing or an explicit retry", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 2, maxLength: 24 }).filter((query) => query.trim().length >= 2),
        hitsArb,
        queryArb,
        fc.boolean(),
        (query, hits, nextQuery, retry) => {
          let run = typeQuery(BOOT_SEARCH_RUN, query);
          const request = query.trim();
          run = beginFetch(run, request)!;
          expect(run.session.kind).toBe("loading");
          run = dismissSearch(run);
          expect(searchPhase(run)).toBe("idle");
          expect(searchListOpen(run)).toBe(false);
          expect(beginFetch(run, request)).toBeNull();
          expect(finishFetch(run, request, hits)).toBeNull();
          expect(failFetch(run, request)).toBeNull();
          if (retry) {
            run = armFetch(run);
            expect(beginFetch(run, request)?.session.kind).toBe("loading");
          } else {
            run = typeQuery(run, nextQuery);
            if (nextQuery.trim().length >= 2) {
              expect(run.session.kind).toBe("idle");
            }
          }
          invariant(run);
        },
      ),
      { numRuns: 30 },
    );
  });
});
