// @vitest-environment node
import fc from "fast-check";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const indexCss = readFileSync("src/index.css", "utf8");
const surfacesCss = readFileSync("src/lab-surfaces.css", "utf8");
const dialogSource = readFileSync("src/components/ui/dialog.tsx", "utf8");
const htmlSource = readFileSync("index.html", "utf8");

function blocksAt(css: string, marker: string): string[] {
  const blocks: string[] = [];
  let from = 0;
  for (;;) {
    const markerIndex = css.indexOf(marker, from);
    if (markerIndex === -1) return blocks;
    const open = css.indexOf("{", markerIndex);
    if (open === -1) return blocks;
    let depth = 0;
    for (let index = open; index < css.length; index++) {
      if (css[index] === "{") depth += 1;
      if (css[index] === "}") depth -= 1;
      if (depth === 0) {
        blocks.push(css.slice(open + 1, index));
        from = index + 1;
        break;
      }
    }
    if (blocks.length && from <= markerIndex) return blocks;
  }
}

function ruleIn(block: string, selectorPart: string): string {
  const escaped = selectorPart.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`${escaped}[^{}]*\\{([^{}]*)\\}`, "m").exec(block);
  return match?.[1] ?? "";
}

describe("4516461: coarse-pointer hit areas stay at least 44px", () => {
  it("every coarse target class carries a real 44px box", () => {
    const coarse = blocksAt(indexCss, "@media (pointer: coarse)").join("\n");
    const surfaceCoarse = blocksAt(surfacesCss, "@media (pointer: coarse)").join("\n");
    fc.assert(
      fc.property(
        fc.constantFrom(
          { css: coarse, selector: ".touch-target:not([data-slot=\"checkbox\"])", props: ["min-width: 44px", "min-height: 44px"] },
          { css: coarse, selector: "button.basket-check,", props: ["width: 44px", "height: 44px", "min-height: 44px"] },
          { css: surfaceCoarse, selector: ".app-header-meta button.theme-toggle", props: ["min-height: 44px", "height: 44px", "width: 44px"] },
        ),
        ({ css, selector, props }) => {
          const rule = ruleIn(css, selector);
          for (const prop of props) expect(rule).toContain(prop);
        },
      ),
    );
  });
});

describe("42e3942: forced-colors basket toggles stay visible", () => {
  it("unchecked and checked states each have a system-color outline or fill", () => {
    const forced = blocksAt(indexCss, "@media (forced-colors: active)").join("\n");
    fc.assert(
      fc.property(
        fc.constantFrom("unchecked", "checked"),
        (state) => {
          if (state === "unchecked") {
            const direct = ruleIn(forced, 'button.basket-check[data-slot="checkbox"]');
            const pseudo = ruleIn(forced, 'button.basket-check[data-slot="checkbox"]::before');
            expect(`${direct}\n${pseudo}`).toMatch(/border[^;]*ButtonText/);
          } else {
            const direct = ruleIn(forced, 'button.basket-check[data-state="checked"]');
            const pseudo = ruleIn(forced, 'button.basket-check[data-state="checked"]::before');
            expect(`${direct}\n${pseudo}`).toMatch(/background[^;]*ButtonText/);
          }
        },
      ),
    );
  });
});

describe("a4abfd4/4ed3f8f: mobile sheets keep native scroll and pinch semantics", () => {
  it("sheet bodies allow pan-y pinch-zoom and the viewport does not disable zoom", () => {
    const mobileBlocks = blocksAt(surfacesCss, "@media screen and (max-width: 47.99rem)").join("\n");
    const bodyRule = ruleIn(mobileBlocks, ".dialog-content > .dialog-sheet-body");
    expect(bodyRule).toContain("touch-action: pan-y pinch-zoom");
    expect(dialogSource).toContain("max-md:touch-pan-y");
    expect(htmlSource).toContain("viewport-fit=cover");
    expect(htmlSource).not.toMatch(/user-scalable\s*=\s*no/i);
    expect(htmlSource).not.toMatch(/maximum-scale\s*=\s*1(?:\.0)?(?:[,\"]|\s)/i);
  });
});

describe("f89d7a7: tactile primitives do not animate a separate scale channel", () => {
  it("every primitive source avoids active scale classes and scale transitions", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          "src/components/ui/button.tsx",
          "src/components/ui/checkbox.tsx",
          "src/components/ui/dialog.tsx",
          "src/components/ui/tabs.tsx",
          "src/components/ui/toggle.tsx",
        ),
        (path) => {
          const source = readFileSync(path, "utf8");
          expect(source).not.toMatch(/active:[^"`]*scale-\[/);
          expect(source).not.toMatch(/transition-\[[^\]`"]*,scale\]/);
        },
      ),
    );
  });
});
