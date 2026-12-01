import fc from "fast-check";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button, buttonVariants } from "./button";

const variants = ["default", "destructive", "outline", "secondary", "ghost", "link"] as const;
const plainSizes = ["default", "xs", "sm", "lg"] as const;
const iconSizes = ["icon", "icon-xs", "icon-sm", "icon-lg"] as const;
const sizes = [...plainSizes, ...iconSizes] as const;

function buttonProps(input: {
  variant: (typeof variants)[number];
  size: (typeof sizes)[number];
  className?: string;
  type?: "button" | "submit" | "reset";
  label?: string;
}) {
  const props: Record<string, unknown> = {
    variant: input.variant,
    size: input.size,
    className: input.className,
    type: input.type,
  };
  if (input.label !== undefined) props["aria-label"] = input.label;
  return props as Parameters<typeof Button>[0];
}

describe("2bdfb50: Button has one native non-submit-by-default contract", () => {
  it("every variant and size renders a native button and defaults type to button", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: variants.length - 1 }),
        fc.integer({ min: 0, max: sizes.length - 1 }),
        fc.string({ maxLength: 20 }),
        fc.boolean(),
        (variantIndex, sizeIndex, className, disabled) => {
          const variant = variants[variantIndex]!;
          const size = sizes[sizeIndex]!;
          const props = buttonProps({
            variant,
            size,
            className,
            label: iconSizes.includes(size as (typeof iconSizes)[number]) ? "Action" : undefined,
          });
          props.disabled = disabled;
          const { container, unmount } = render(<Button {...props}>Label</Button>);
          const button = container.querySelector("button");
          expect(button).not.toBeNull();
          expect(button).toHaveAttribute("type", "button");
          expect(button).toHaveAttribute("data-variant", variant);
          expect(button).toHaveAttribute("data-size", size);
          unmount();
        },
      ),
      { numRuns: 6 },
    );
  });

  it("an explicit type survives every variant and size", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: variants.length - 1 }),
        fc.integer({ min: 0, max: sizes.length - 1 }),
        fc.constantFrom("button", "submit", "reset") as fc.Arbitrary<
          "button" | "submit" | "reset"
        >,
        (variantIndex, sizeIndex, type) => {
          const size = sizes[sizeIndex]!;
          const props = buttonProps({
            variant: variants[variantIndex]!,
            size,
            type,
            label: iconSizes.includes(size as (typeof iconSizes)[number]) ? "Action" : undefined,
          });
          const { container, unmount } = render(<Button {...props}>Label</Button>);
          expect(container.querySelector("button")).toHaveAttribute("type", type);
          unmount();
        },
      ),
      { numRuns: 6 },
    );
  });
});

describe("f4e850c: icon buttons need a usable accessible name", () => {
  it("every icon size rejects missing or whitespace-only names", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: iconSizes.length - 1 }),
        fc.constantFrom("", " ", "\t", "  \n  "),
        (sizeIndex, label) => {
          const props = buttonProps({
            variant: "outline",
            size: iconSizes[sizeIndex]!,
            label,
          });
          const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
          expect(() => render(<Button {...props}>×</Button>)).toThrow(
            "Icon buttons need a non-empty accessible name",
          );
          consoleError.mockRestore();
          cleanup();
        },
      ),
      { numRuns: 4 },
    );
  });

  it("any non-empty aria-label or aria-labelledby is enough for every icon size", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: iconSizes.length - 1 }),
        fc.string({ minLength: 1, maxLength: 20 }).filter((label) => label.trim().length > 0),
        fc.boolean(),
        (sizeIndex, label, useLabelledBy) => {
          const props = buttonProps({
            variant: "outline",
            size: iconSizes[sizeIndex]!,
          });
          if (useLabelledBy) props["aria-labelledby"] = label;
          else props["aria-label"] = label;
          const { container, unmount } = render(<Button {...props}>×</Button>);
          expect(container.querySelector("button")).not.toBeNull();
          unmount();
        },
      ),
      { numRuns: 6 },
    );
  });
});

describe("f89d7a7: tactile controls do not animate a separate scale channel", () => {
  it("no variant or size class list contains active scale or a scale transition", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: variants.length - 1 }),
        fc.integer({ min: 0, max: sizes.length - 1 }),
        (variantIndex, sizeIndex) => {
          const classes = buttonVariants({
            variant: variants[variantIndex]!,
            size: sizes[sizeIndex]!,
          });
          expect(classes).not.toMatch(/scale-\[/);
          expect(classes).not.toMatch(/transition-\[[^\]]*,scale/);
        },
      ),
      { numRuns: 6 },
    );
  });
});

afterEach(() => {
  cleanup();
});
