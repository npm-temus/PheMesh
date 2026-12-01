import axe from "axe-core";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Button } from "./Button";
import { Checkbox } from "./Checkbox";
import { LoadingSpinner } from "./LoadingSpinner";
import { focusRing } from "@/lib/utils";

async function axeViolations(container: HTMLElement) {
  const result = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
}

describe("Button", () => {
  it("defaults to type=button and merges disabled cursor cleanly", () => {
    const { rerender } = render(<Button>Save</Button>);
    const btn = screen.getByRole("button", { name: "Save" });
    expect(btn).toHaveAttribute("type", "button");
    expect(btn.className).toContain("cursor-pointer");
    expect(btn.className).not.toContain("cursor-not-allowed");

    rerender(<Button disabled>Save</Button>);
    expect(btn).toBeDisabled();
    expect(btn.className).toContain("cursor-not-allowed");
    expect(btn.className).not.toContain("cursor-pointer");
  });

  it("allows explicit type=submit", () => {
    render(<Button type="submit">Submit</Button>);
    expect(screen.getByRole("button", { name: "Submit" })).toHaveAttribute("type", "submit");
  });
});

describe("Checkbox", () => {
  it("renders a single label with an accessible focus ring and hidden checkmark SVG", async () => {
    const onChange = vi.fn();
    const { container } = render(<Checkbox label="Significant only" checked={false} onChange={onChange} />);

    expect(container.querySelectorAll("label")).toHaveLength(1);
    const input = screen.getByRole("checkbox", { name: "Significant only" });
    expect(input).toBeInTheDocument();

    const box = container.querySelector('span[aria-hidden="true"]')!;
    expect(box.className).toContain("border-[#b8bec9]");
    expect(box.className).not.toContain("border-hand-thin");
    expect(box.className).toContain("peer-focus-visible:ring-[#584199]");
    expect(box.className).not.toContain("ring-accent-secondary/30");
    expect(box.className).toContain("peer-focus-visible:outline-2");
    expect(box.className).toContain("peer-focus-visible:outline-transparent");
    expect(box.className).toContain("forced-colors:peer-focus-visible:outline-[Highlight]");

    const svg = container.querySelector("svg")!;
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveAttribute("focusable", "false");

    fireEvent.click(screen.getByText("Significant only"));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(await axeViolations(container)).toEqual([]);
  });

  it("associates an optional description via aria-describedby without altering the accessible name", async () => {
    const { container } = render(
      <Checkbox
        label="Genome-wide significant only"
        description="p ≤ 5×10⁻⁸"
        checked={false}
        onChange={() => {}}
      />,
    );
    const input = screen.getByRole("checkbox", { name: "Genome-wide significant only" });
    expect(input).toHaveAccessibleDescription("p ≤ 5×10⁻⁸");
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe("focus contrast and forced-colors primitives", () => {
  it("keeps transparent outlines on focusRing for Windows High Contrast", () => {
    expect(focusRing).toContain("focus-visible:outline-2");
    expect(focusRing).toContain("focus-visible:outline-transparent");
    expect(focusRing).not.toContain("focus-visible:outline-none");
  });
});

describe("LoadingSpinner", () => {
  it("is decorative: never a status, and hidden from assistive technology", () => {
    const { container } = render(<LoadingSpinner size="sm" />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    const svg = container.querySelector("svg")!;
    expect(svg).not.toHaveAttribute("role");
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveAttribute("focusable", "false");
  });
});
