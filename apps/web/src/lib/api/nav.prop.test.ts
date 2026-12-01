// @vitest-environment node
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import type { NavPoint } from "../../types";
import { fetchNav } from "./nav";

function isoDay(offset: number): string {
  return new Date(Date.UTC(2023, 0, 1 + offset)).toISOString().slice(0, 10);
}

function ddmmyyyy(offset: number): string {
  const iso = isoDay(offset);
  return `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;
}

const codeArb = fc.integer({ min: 100000, max: 199999 }).map(String);
const codesArb = fc
  .array(codeArb, { minLength: 1, maxLength: 6 })
  .map((codes) => [...new Set(codes)]);

function rawRowArb(offsetBase = 0) {
  const valid = fc.record({
    date: fc.integer({ min: offsetBase, max: offsetBase + 40 }).map(isoDay),
    nav: fc.oneof(
      fc.double({ min: 0.01, max: 1_000, noNaN: true }),
      fc.double({ min: 0.01, max: 1_000, noNaN: true }).map(String),
    ),
  });
  const invalid = fc.oneof(
    fc.constant(null),
    fc.constant({}),
    fc.constant({ date: "", nav: 10 }),
    fc.integer({ min: offsetBase, max: offsetBase + 40 }).map((offset) => ({
      date: isoDay(offset),
      nav: "not-a-number",
    })),
    fc.constant("corrupt"),
  );
  return fc.oneof({ weight: 4, arbitrary: valid }, { weight: 1, arbitrary: invalid });
}

function validRows(rows: unknown[]): NavPoint[] {
  return rows
    .flatMap((row) => {
      if (row == null || typeof row !== "object") return [];
      const candidate = row as { date?: unknown; nav?: unknown };
      if (typeof candidate.date !== "string" || !candidate.date) return [];
      const nav =
        typeof candidate.nav === "number" ? candidate.nav : Number(candidate.nav);
      return Number.isFinite(nav) ? [{ date: candidate.date, nav }] : [];
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

function response(body: unknown, ok = true): Response {
  return { ok, status: ok ? 200 : 500, json: async () => body } as Response;
}

describe("82ebba9: TigZig array NAV payloads parse per scheme", () => {
  it("keeps every requested code, sorts valid rows, and survives corrupt rows", async () => {
    await fc.assert(
      fc.asyncProperty(
        codesArb,
        fc.array(fc.array(rawRowArb(), { minLength: 1, maxLength: 10 }), {
          minLength: 6,
          maxLength: 6,
        }),
        async (codes, rowSets) => {
          const schemes = codes.map((code, index) => ({
            scheme_code: index % 2 === 0 ? code : Number(code),
            data: rowSets[index]!,
          }));
          const urls: string[] = [];
          const fetchFn = vi.fn(async (url: string | URL | Request) => {
            urls.push(String(url));
            return response({ schemes });
          });
          const actual = await fetchNav(
            codes,
            isoDay(0),
            isoDay(40),
            fetchFn as unknown as typeof fetch,
          );
          expect(Object.keys(actual).sort()).toEqual([...codes].sort());
          for (const [index, code] of codes.entries()) {
            expect(actual[code]).toEqual(validRows(rowSets[index]!));
          }
          expect(urls.every((url) => url.includes("api.tigzig.com"))).toBe(true);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("accepts both numeric and string scheme codes without depending on array order", async () => {
    await fc.assert(
      fc.asyncProperty(codesArb, fc.boolean(), async (codes, reverse) => {
        const rows = codes.map((code, index) => ({
          scheme_code: index % 2 === 0 ? Number(code) : code,
          data: [{ date: isoDay(index), nav: index + 10 }],
        }));
        if (reverse) rows.reverse();
        const fetchFn = vi.fn(async () => response({ schemes: rows }));
        const actual = await fetchNav(
          codes,
          isoDay(0),
          isoDay(40),
          fetchFn as unknown as typeof fetch,
        );
        for (const [index, code] of codes.entries()) {
          expect(actual[code]).toEqual([{ date: isoDay(index), nav: index + 10 }]);
        }
      }),
      { numRuns: 40 },
    );
  });
});

describe("NAV fallback parsing", () => {
  it("MFAPI rows convert DD-MM-YYYY, filter outside the window, and skip corrupt rows", async () => {
    await fc.assert(
      fc.asyncProperty(
        codeArb,
        fc.array(
          fc.oneof(
            fc.integer({ min: 0, max: 80 }).map((offset) => ({
              date: ddmmyyyy(offset),
              nav: String(10 + offset),
            })),
            fc.constant(null),
            fc.constant({ date: "bad", nav: "bad" }),
          ),
          { maxLength: 16 },
        ),
        fc.integer({ min: 10, max: 30 }),
        fc.integer({ min: 10, max: 30 }),
        async (code, rows, startOffset, width) => {
          const since = isoDay(startOffset);
          const to = isoDay(startOffset + width);
          const fetchFn = vi.fn(async (url: string | URL | Request) => {
            if (String(url).includes("tigzig")) return response({}, false);
            return response({ data: rows });
          });
          const actual = await fetchNav(
            [code],
            since,
            to,
            fetchFn as unknown as typeof fetch,
          );
          const expected = rows.flatMap((row) => {
            if (row == null || typeof row !== "object") return [];
            const candidate = row as { date?: unknown; nav?: unknown };
            if (typeof candidate.date !== "string" || !/^\d{2}-\d{2}-\d{4}$/.test(candidate.date)) {
              return [];
            }
            const iso = `${candidate.date.slice(6, 10)}-${candidate.date.slice(3, 5)}-${candidate.date.slice(0, 2)}`;
            const nav = Number(candidate.nav);
            if (!Number.isFinite(nav) || iso < since || iso > to) return [];
            return [{ date: iso, nav }];
          });
          expected.sort((a, b) => a.date.localeCompare(b.date));
          expect(actual[code]).toEqual(expected);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("every requested code has an entry across arbitrary chunk boundaries", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(codeArb, { maxLength: 125 }).map((codes) => [...new Set(codes)]),
        async (codes) => {
          const fetchFn = vi.fn(async (url: string | URL | Request) => {
            const schemes = new URL(String(url)).searchParams.get("schemes")!.split(",");
            return response({
              schemes: schemes.map((code) => ({
                scheme_code: code,
                data: [{ date: isoDay(1), nav: 1 }],
              })),
            });
          });
          const actual = await fetchNav(
            codes,
            isoDay(0),
            isoDay(40),
            fetchFn as unknown as typeof fetch,
          );
          expect(Object.keys(actual).sort()).toEqual([...codes].sort());
          for (const code of codes) {
            expect(actual[code]).toEqual([{ date: isoDay(1), nav: 1 }]);
          }
          for (const call of fetchFn.mock.calls) {
            const schemes = new URL(String(call[0])).searchParams.get("schemes")!.split(",");
            expect(schemes.length).toBeLessThanOrEqual(50);
          }
        },
      ),
      { numRuns: 25 },
    );
  });
});
