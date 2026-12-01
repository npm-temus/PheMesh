import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ConsequenceFilterControls } from "./consequence-filter-controls";

describe("consequence controls", () => {
  it("shows the default and explains disabled filters when annotations are absent", async () => {
    const apply = vi.fn();
    render(<ConsequenceFilterControls category="all" available={false} apply={apply} />);
    const group = screen.getByRole("group", { name: "Consequence" });
    expect(group).toHaveAccessibleDescription(/Consequence annotations unavailable/);
    expect(within(group).getByRole("radio", { name: "All" })).toBeChecked();
    for (const name of ["High-impact / pLoF", "Non-synonymous (incl. pLoF)"]) {
      const radio = within(group).getByRole("radio", { name });
      expect(radio).toBeDisabled();
      await userEvent.setup().click(radio);
    }
    expect(apply).not.toHaveBeenCalled();
  });

  it("applies by keyboard and restores committed URL selection", async () => {
    const user = userEvent.setup();
    const apply = vi.fn();
    const view = render(<ConsequenceFilterControls category="all" available apply={apply} />);
    await user.tab();
    expect(screen.getByRole("radio", { name: "All" })).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(apply).toHaveBeenLastCalledWith("lof");
    view.rerender(<ConsequenceFilterControls category="lof" available apply={apply} />);
    expect(screen.getByRole("radio", { name: "High-impact / pLoF" })).toBeChecked();
    view.rerender(<ConsequenceFilterControls category="nonsyn" available apply={apply} />);
    expect(screen.getByRole("radio", { name: "Non-synonymous (incl. pLoF)" })).toBeChecked();
  });

  it("disables every option while applying", () => {
    render(<ConsequenceFilterControls category="lof" available apply={vi.fn()} pending />);
    for (const radio of screen.getAllByRole("radio")) expect(radio).toBeDisabled();
  });

  it("wraps radio options without clipping and avoids duplicating aria-describedby on individual radios", () => {
    const { container } = render(<ConsequenceFilterControls category="all" available apply={vi.fn()} />);
    const group = screen.getByRole("group", { name: "Consequence" });
    expect(group).toHaveAttribute("aria-describedby");
    for (const radio of within(group).getAllByRole("radio")) {
      expect(radio).not.toHaveAttribute("aria-describedby");
    }
    const radioStrip = container.querySelector("label")!.parentElement!;
    expect(radioStrip).toHaveClass("flex-wrap");
    expect(radioStrip).not.toHaveClass("overflow-hidden");
  });
});
