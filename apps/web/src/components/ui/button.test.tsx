import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "./button";

afterEach(cleanup);

describe("Button", () => {
  it("defaults to a non-submit button", () => {
    render(<Button>Save</Button>);

    expect(screen.getByRole("button", { name: "Save" })).toHaveAttribute(
      "type",
      "button",
    );
  });

  it("preserves an explicit submit type", () => {
    render(<Button type="submit">Save</Button>);

    expect(screen.getByRole("button", { name: "Save" })).toHaveAttribute(
      "type",
      "submit",
    );
  });

  it("accepts aria-labelledby as the icon button name", () => {
    render(
      <>
        <span id="theme-label">Night edition</span>
        <Button size="icon" aria-label="" aria-labelledby="theme-label" />
      </>,
    );

    expect(
      screen.getByRole("button", { name: "Night edition" }),
    ).toBeInTheDocument();
  });

  it("rejects icon buttons without a non-empty accessible name", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    // react-doctor-disable-next-line
    expect(() => render(<Button size="icon" aria-label="" />)).toThrow(
      "Icon buttons need a non-empty accessible name",
    );
    consoleError.mockRestore();
  });
});
