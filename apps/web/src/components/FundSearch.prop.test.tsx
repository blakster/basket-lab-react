import fc from "fast-check";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SearchHit } from "../types";
import { FundSearch } from "./FundSearch";

const { searchMock, reportStatus } = vi.hoisted(() => ({
  searchMock: vi.fn(),
  reportStatus: vi.fn(),
}));

vi.mock("../lib/api/search", () => ({ searchFunds: searchMock }));
vi.mock("../state/LabContext", () => ({ useLab: () => ({ reportStatus }) }));

const hitArb = fc.record({
  schemeCode: fc.string({ minLength: 1, maxLength: 8 }),
  schemeName: fc.string({ minLength: 1, maxLength: 20 }),
  isin: fc.constant(null),
});

const hitsArb = fc
  .array(hitArb, { maxLength: 7 })
  .map((hits) => {
    const seen = new Set<string>();
    return hits.filter((hit) => {
      if (seen.has(hit.schemeCode)) return false;
      seen.add(hit.schemeCode);
      return true;
    }) as SearchHit[];
  });

async function debounce() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
}

describe("1b1164a/a727c92: fund search is a real non-focus-stealing combobox", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    searchMock.mockReset();
    reportStatus.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("keeps combobox aria, list semantics, and mouse/keyboard scroll ownership over generated result sets", async () => {
    await fc.assert(
      fc.asyncProperty(
        hitsArb,
        fc.string({ minLength: 2, maxLength: 16 }).filter((query) => query.trim().length >= 2),
        async (hits, query) => {
          searchMock.mockReset();
          searchMock.mockResolvedValueOnce(hits);
          const scrollSpy = vi.fn();
          Element.prototype.scrollIntoView = scrollSpy;
          const { unmount } = render(<FundSearch onSelect={vi.fn()} />);
          try {
            const input = screen.getByRole("combobox");
            expect(input).toHaveAttribute("aria-autocomplete", "list");
            expect(input).toHaveAttribute("aria-controls");
            fireEvent.change(input, { target: { value: query } });
            await debounce();

            const list = screen.getByRole("listbox", { hidden: true });
            expect(input.getAttribute("aria-controls")).toBe(list.id);
            const options = screen.queryAllByRole("option");
            expect(options).toHaveLength(hits.length);
            if (hits.length) {
              expect(input).toHaveAttribute("aria-expanded", "true");
              expect(list).not.toHaveAttribute("hidden");
              for (const option of options) {
                expect(option).not.toHaveAttribute("tabindex");
              }
              fireEvent.mouseEnter(options[0]!);
              expect(scrollSpy).not.toHaveBeenCalled();
              fireEvent.keyDown(input, { key: "ArrowDown" });
              if (hits.length > 1) expect(scrollSpy).toHaveBeenCalled();
              const active = input.getAttribute("aria-activedescendant");
              expect(active).toBeTruthy();
              expect(document.getElementById(active!)).not.toBeNull();
            } else {
              expect(input).toHaveAttribute("aria-expanded", "false");
              expect(list).toHaveAttribute("hidden");
              expect(input).not.toHaveAttribute("aria-activedescendant");
            }
          } finally {
            unmount();
            cleanup();
          }
        },
      ),
      { numRuns: 4 },
    );
  });
});
