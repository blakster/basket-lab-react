import fc from "fast-check";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./dialog";

const originalMatchMedia = window.matchMedia;

function phoneMatchMedia(query: string) {
  return {
    matches: query.includes("47.99rem"),
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return false;
    },
  };
}

function SheetHarness() {
  const [open, setOpen] = useState(true);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Sheet</DialogTitle>
          <DialogDescription>Drag target</DialogDescription>
        </DialogHeader>
        <button type="button">Inside</button>
      </DialogContent>
    </Dialog>
  );
}

function openSheet() {
  const view = render(<SheetHarness />);
  const content = document.querySelector<HTMLElement>('[data-slot="dialog-content"]')!;
  const header = document.querySelector<HTMLElement>('[data-slot="dialog-header"]')!;
  Object.defineProperty(content, "offsetHeight", { configurable: true, value: 500 });
  return { ...view, content, header };
}

function pointer(
  target: HTMLElement,
  type: "pointerdown" | "pointermove" | "pointerup",
  pointerId: number,
  clientY: number,
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientY,
  });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  fireEvent(target, event);
}

function drag(
  target: HTMLElement,
  pointerId: number,
  startY: number,
  endY: number,
  moveDelay: number,
) {
  pointer(target, "pointerdown", pointerId, startY);
  act(() => {
    vi.advanceTimersByTime(moveDelay);
  });
  pointer(target, "pointermove", pointerId, endY);
  pointer(target, "pointerup", pointerId, endY);
}

describe("4ed3f8f: sheet dismissal needs distance or a real downward flick", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: phoneMatchMedia,
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
  });

  it("small downward slips and upward pulls never close the sheet", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 5, max: 15 }),
        fc.integer({ min: 5, max: 80 }),
        fc.integer({ min: 80, max: 180 }),
        (downward, upward, delay) => {
          const { content, header, unmount } = openSheet();
          try {
            drag(header, 1, 200, 200 + downward, delay);
            expect(screen.getByRole("dialog")).toBeInTheDocument();
            expect(content.style.translate).not.toContain("548px");
            drag(header, 2, 200, 200 - upward, delay);
            expect(screen.getByRole("dialog")).toBeInTheDocument();
          } finally {
            unmount();
            cleanup();
          }
        },
      ),
      { numRuns: 3 },
    );
  });
});

describe("167395d: an old sheet-reset timer cannot cancel a newer drag", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: phoneMatchMedia,
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
  });

  it("keeps the newer drag offset after the first reset timer would have fired", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 6, max: 15 }),
        fc.integer({ min: 6, max: 15 }),
        fc.integer({ min: 0, max: 250 }),
        (firstDy, secondDy, gap) => {
          const { content, header, unmount } = openSheet();
          try {
            pointer(header, "pointerdown", 1, 200);
            pointer(header, "pointermove", 1, 200 + firstDy);
            pointer(header, "pointerup", 1, 200 + firstDy);
            expect(content.style.translate).toBe("0 0px");

            act(() => {
              vi.advanceTimersByTime(gap);
            });
            pointer(header, "pointerdown", 2, 200);
            pointer(header, "pointermove", 2, 200 + secondDy);
            const activeTranslate = content.style.translate;
            expect(activeTranslate).toBe(`0 ${secondDy.toFixed(1)}px`);

            act(() => {
              vi.advanceTimersByTime(401);
            });
            expect(content.style.translate).toBe(activeTranslate);
            pointer(header, "pointerup", 2, 200 + secondDy);
          } finally {
            unmount();
            cleanup();
          }
        },
      ),
      { numRuns: 3 },
    );
  });
});
