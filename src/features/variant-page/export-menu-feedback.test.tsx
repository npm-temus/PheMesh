import axe from "axe-core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExportMenu } from "@/features/variant-page/export-menu";
import { announceVisualizationExport } from "@/features/visualizations-next/export/download-client";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("ExportMenu keyboard handling and visible export error feedback", () => {
  it("stops Escape propagation to document listeners when closing the menu", async () => {
    const user = userEvent.setup();
    const onDocumentKeyDown = vi.fn();
    document.addEventListener("keydown", onDocumentKeyDown);
    try {
      render(
        <ExportMenu
          items={[
            { label: "Results · CSV", onSelect: vi.fn() },
            { label: "Results · TSV", onSelect: vi.fn() },
          ]}
        />,
      );
      await user.click(screen.getByRole("button", { name: "Export" }));
      expect(screen.getByRole("menu", { name: "Export" })).toBeInTheDocument();

      await user.keyboard("{Escape}");
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Export" })).toHaveFocus();
      expect(onDocumentKeyDown).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener("keydown", onDocumentKeyDown);
    }
  });

  it("focuses the last menuitem on ArrowUp when focus is outside menuitems", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <ExportMenu
        items={[
          { label: "Results · CSV", onSelect: vi.fn() },
          { label: "Results · TSV", onSelect: vi.fn() },
          { label: "Results · JSON", onSelect: vi.fn() },
        ]}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Export" }));
    const menu = screen.getByRole("menu", { name: "Export" });
    const entries = screen.getAllByRole("menuitem");

    // Blur away from menuitems so activeElement is outside entries (index === -1).
    entries[0].blur();
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(entries[2]).toHaveFocus();

    // Also works when there is only one menuitem.
    rerender(<ExportMenu items={[{ label: "Only · CSV", onSelect: vi.fn() }]} />);
    const single = screen.getByRole("menuitem", { name: "Only · CSV" });
    single.blur();
    fireEvent.keyDown(screen.getByRole("menu", { name: "Export" }), { key: "ArrowUp" });
    expect(single).toHaveFocus();
  });

  it("renders a visible dismissible export error alert with no duplicate alerts and clears on retry or dismiss", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <ExportMenu
        items={[
          {
            label: "Failing · CSV",
            onSelect: () => {
              announceVisualizationExport(
                "Export failed: The export service is busy. Wait a moment and try again.",
                document,
                { politeness: "assertive", isError: true },
              );
            },
          },
          {
            label: "Succeeding · TSV",
            onSelect: () => {
              announceVisualizationExport("Export complete: variant.tsv.", document);
            },
          },
        ]}
      />,
    );

    const trigger = screen.getByRole("button", { name: "Export" });
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "Failing · CSV" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Export failed: The export service is busy. Wait a moment and try again.");
    expect(screen.getAllByRole("alert")).toHaveLength(1);

    const axeResult = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(axeResult.violations).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Dismiss export error" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "Failing · CSV" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();

    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "Succeeding · TSV" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("keeps active export ownership across export-cancelled so a second export's failure still shows an inline alert", async () => {
    const user = userEvent.setup();
    let failSecond!: () => void;
    render(
      <ExportMenu
        items={[
          {
            label: "First · CSV",
            onSelect: () => {
              announceVisualizationExport("Preparing export: first.csv.", document);
            },
          },
          {
            label: "Second · TSV",
            onSelect: () => {
              announceVisualizationExport("Export cancelled: first.csv.", document);
              announceVisualizationExport("Preparing export: second.tsv.", document);
              failSecond = () => {
                announceVisualizationExport(
                  "Export failed: Second download rejected.",
                  document,
                  { politeness: "assertive", isError: true },
                );
              };
            },
          },
        ]}
      />,
    );

    const trigger = screen.getByRole("button", { name: "Export" });
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "First · CSV" }));
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "Second · TSV" }));

    failSecond();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Export failed: Second download rejected.");
  });
});
