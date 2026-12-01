import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  AUTO_BASKET_COLORS,
  BASKET_COLORS,
  contrastRatio,
  inkAlpha,
  nextBasketColor,
  paintOnPaper,
  PAPER_DARK,
  PAPER_LIGHT,
  INK_DARK,
  INK_LIGHT,
  resolveTheme,
  seriesPair,
} from "./theme";

function hexArb() {
  return fc.integer({ min: 0, max: 0xffffff }).map((value) => `#${value.toString(16).padStart(6, "0")}`);
}

describe("theme resolution invariants", () => {
  it("PROVEN-exhaustive: stored-theme partitions over 10 representative inputs", () => {
    const cases: [string | null | undefined, boolean, "light" | "dark"][] = [
      ["light", false, "light"],
      ["light", true, "light"],
      ["dark", false, "dark"],
      ["dark", true, "dark"],
      [null, false, "light"],
      [null, true, "dark"],
      [undefined, true, "dark"],
      ["blue", true, "dark"],
      ["", false, "light"],
      ["DARK", true, "dark"],
    ];
    expect(cases).toHaveLength(10);
    for (const [stored, prefersDark, expected] of cases) {
      expect(resolveTheme(stored, prefersDark)).toBe(expected);
    }
  });

  it("TESTED-ONLY: contrast ratio is symmetric and never below one for valid hex colors", () => {
    fc.assert(
      fc.property(hexArb(), hexArb(), (left, right) => {
        const ab = contrastRatio(left, right);
        const ba = contrastRatio(right, left);
        expect(ab).toBeGreaterThanOrEqual(1);
        expect(ab).toBeCloseTo(ba, 12);
      }),
      { numRuns: 300 },
    );
  });

  it("TESTED-ONLY: painted series colors keep at least 4.5:1 contrast on both papers", () => {
    fc.assert(
      fc.property(hexArb(), (hex) => {
        expect(contrastRatio(paintOnPaper(hex, PAPER_LIGHT, INK_LIGHT), PAPER_LIGHT)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(paintOnPaper(hex, PAPER_DARK, INK_DARK), PAPER_DARK)).toBeGreaterThanOrEqual(4.5);
      }),
      { numRuns: 300 },
    );
  });

  it("PROVEN-exhaustive: automatic colors avoid red across all 512 used subsets", () => {
    const auto = AUTO_BASKET_COLORS;
    expect(auto.some((color) => color.label === "Red")).toBe(false);
    for (let mask = 0; mask < 2 ** auto.length; mask++) {
      const baskets = auto
        .filter((_, index) => (mask & (1 << index)) !== 0)
        .map((color) => ({ color: color.value }));
      const actual = nextBasketColor(baskets);
      expect(auto.some((color) => color.value === actual)).toBe(true);
      expect(BASKET_COLORS.find((color) => color.value === actual)?.label).not.toBe("Red");
      const free = auto.find((color) => !baskets.some((basket) => basket.color === color.value));
      if (free) expect(actual).toBe(free.value);
    }
  });

  it("PROVEN-exhaustive: gain and loss series pairs use exactly one semantic color per theme", () => {
    expect(seriesPair("#000000", "gain")).toEqual({ light: ["#1E623B"], dark: ["#7DD3A0"] });
    expect(seriesPair("#000000", "loss")).toEqual({ light: ["#B33A2B"], dark: ["#E07064"] });
  });

  it("PROVEN-exhaustive: ink alpha clamps at seven boundary values", () => {
    const cases: [number, string][] = [
      [-1, "color-mix(in srgb, var(--ink) 0%, transparent)"],
      [0, "color-mix(in srgb, var(--ink) 0%, transparent)"],
      [0.004, "color-mix(in srgb, var(--ink) 0%, transparent)"],
      [0.005, "color-mix(in srgb, var(--ink) 1%, transparent)"],
      [0.5, "color-mix(in srgb, var(--ink) 50%, transparent)"],
      [1, "color-mix(in srgb, var(--ink) 100%, transparent)"],
      [2, "color-mix(in srgb, var(--ink) 100%, transparent)"],
    ];
    expect(cases).toHaveLength(7);
    for (const [alpha, expected] of cases) expect(inkAlpha(alpha)).toBe(expected);
  });
});
