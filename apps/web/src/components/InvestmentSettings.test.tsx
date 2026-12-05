import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LabSettings } from "../types";
import { InvestmentSettings } from "./InvestmentSettings";

const { labState } = vi.hoisted(() => ({
  labState: {
    settings: {
      mode: "lumpsum",
      amount: 100_000,
      period: "3Y",
      customStart: null,
      customEnd: null,
    } as LabSettings,
    setSettings: vi.fn(),
  },
}));

vi.mock("../state/LabContext", () => ({
  useLab: () => labState,
}));

describe("InvestmentSettings amount", () => {
  afterEach(() => {
    cleanup();
    labState.settings = {
      mode: "lumpsum",
      amount: 100_000,
      period: "3Y",
      customStart: null,
      customEnd: null,
    };
    labState.setSettings.mockReset();
    labState.setSettings.mockImplementation((next: LabSettings) => {
      labState.settings = next;
    });
  });

  it("shows the amount with Indian commas", () => {
    labState.setSettings.mockImplementation((next: LabSettings) => {
      labState.settings = next;
    });
    render(<InvestmentSettings />);
    const input = screen.getByRole("textbox", { name: "Amount" }) as HTMLInputElement;
    expect(input.value).toBe("1,00,000");
  });

  it("formats Indian commas on blur", () => {
    labState.setSettings.mockImplementation((next: LabSettings) => {
      labState.settings = next;
    });
    render(<InvestmentSettings />);
    const input = screen.getByRole("textbox", { name: "Amount" }) as HTMLInputElement;
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "500000" } });
    fireEvent.blur(input);
    expect(input.value).toBe("5,00,000");
    expect(labState.setSettings).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 500000 }),
    );
  });

  it("updates rebalance frequency and omits the rebalance key when Buy & hold is selected", () => {
    const { rerender } = render(<InvestmentSettings />);

    for (const [label, expected] of [
      ["Annual", "annual"],
      ["Semi-annual", "semi-annual"],
      ["Quarterly", "quarterly"],
      ["±5% drift", "drift-5"],
    ] as const) {
      fireEvent.click(screen.getByRole("radio", { name: label }));
      expect(labState.setSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ rebalance: expected }),
      );
      rerender(<InvestmentSettings />);
    }

    fireEvent.click(screen.getByRole("radio", { name: "Buy & hold" }));
    const lastPayload = labState.setSettings.mock.calls.at(-1)?.[0] as LabSettings;
    expect(lastPayload.mode).toBe("lumpsum");
    expect("rebalance" in lastPayload).toBe(false);
  });
});
