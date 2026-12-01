import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prefersReducedMotion, scriptScrollBehavior } from "./motion";

const originalMatchMedia = window.matchMedia;

function mockMotion(reduced: boolean) {
  const matchMedia = vi.fn((query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)" ? reduced : false,
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return false;
    },
  }));
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: matchMedia,
  });
  return matchMedia;
}

describe("5ad6912: scripted scrolling honors reduced motion", () => {
  it("maps every reduced-motion state to auto and every other state to smooth", () => {
    fc.assert(
      fc.property(fc.boolean(), (reduced) => {
        mockMotion(reduced);
        expect(prefersReducedMotion()).toBe(reduced);
        expect(scriptScrollBehavior()).toBe(reduced ? "auto" : "smooth");
      }),
      { numRuns: 60 },
    );
  });

  it("without a matchMedia implementation motion does not count as reduced", () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: undefined,
    });
    expect(prefersReducedMotion()).toBe(false);
    expect(scriptScrollBehavior()).toBe("smooth");
  });
});

afterEach(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: originalMatchMedia,
  });
  vi.restoreAllMocks();
});
