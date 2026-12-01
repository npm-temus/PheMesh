import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ExportsEnabledProvider } from "@/components/ExportsEnabledProvider";
import { RegionToolbar } from "@/features/regional-page/region-toolbar";

/**
 * THE TOOLBAR AND THE EXPORTS SWITCH.
 *
 * `EXPORTS_ENABLED=false` removes every download control from the site, and it does so by way of the
 * shared `ExportMenu`: a control that is not that menu is a hole in the switch nothing else would
 * notice, because the endpoints it guards are not the ones this plot's downloads use (they are built
 * in the browser). So this pins that the regional toolbar's Download menu IS the shared one, and that
 * the rest of the toolbar -- the way back, the moves, the zoom -- is untouched when it goes.
 */
function mount(enabled: boolean) {
  const onPan = vi.fn();
  render(
    <ExportsEnabledProvider enabled={enabled}>
      <RegionToolbar
        backHref="/pheno/hba1c"
        backLabel="Manhattan plot"
        canPanLeft
        canZoomIn
        canZoomOut
        canReset={false}
        onPan={onPan}
        onZoom={vi.fn()}
        onReset={vi.fn()}
        pop="SAS"
        onPop={vi.fn()}
        genesFilter="coding"
        onGenesFilter={vi.fn()}
        geneCounts={{ shown: 3, total: 5 }}
        labelCatalog={false}
        onLabelCatalog={vi.fn()}
        catalogAvailable
        legendShown
        onLegend={vi.fn()}
        exportItems={[{ label: "PNG image", onSelect: vi.fn() }]}
      />
    </ExportsEnabledProvider>,
  );
  return { onPan };
}

describe("RegionToolbar", () => {
  it("offers the Download menu while exports are on", () => {
    mount(true);
    expect(screen.getByRole("button", { name: /Download/ })).toBeInTheDocument();
  });

  it("offers it without any provider at all, as the app behaved before the switch existed", () => {
    render(
      <RegionToolbar
        backHref="/pheno/hba1c"
        backLabel="Manhattan plot"
        canPanLeft
        canZoomIn
        canZoomOut
        canReset={false}
        onPan={vi.fn()}
        onZoom={vi.fn()}
        onReset={vi.fn()}
        pop="SAS"
        onPop={vi.fn()}
        genesFilter="coding"
        onGenesFilter={vi.fn()}
        geneCounts={null}
        labelCatalog={false}
        onLabelCatalog={vi.fn()}
        catalogAvailable={false}
        legendShown
        onLegend={vi.fn()}
        exportItems={[{ label: "PNG image", onSelect: vi.fn() }]}
      />,
    );
    expect(screen.getByRole("button", { name: /Download/ })).toBeInTheDocument();
  });

  it("removes the Download menu when exports are switched off", () => {
    mount(false);
    expect(screen.queryByRole("button", { name: /Download/ })).toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("keeps a move that is not available focusable and inert, instead of disabling it from under the keyboard", () => {
    const onPan = vi.fn();
    render(
      <RegionToolbar
        backHref="/pheno/hba1c"
        backLabel="Manhattan plot"
        canPanLeft={false}
        canZoomIn
        canZoomOut
        canReset={false}
        onPan={onPan}
        onZoom={vi.fn()}
        onReset={vi.fn()}
        pop="SAS"
        onPop={vi.fn()}
        genesFilter="coding"
        onGenesFilter={vi.fn()}
        geneCounts={null}
        labelCatalog={false}
        onLabelCatalog={vi.fn()}
        catalogAvailable={false}
        legendShown
        onLegend={vi.fn()}
        exportItems={[]}
      />,
    );
    const left = screen.getByRole("button", { name: "Shift left a quarter of the window" });
    expect(left).toHaveAttribute("aria-disabled", "true");
    expect(left).not.toBeDisabled();
    left.focus();
    fireEvent.click(left);
    expect(onPan).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(left);
    const reset = screen.getByRole("button", { name: "Reset view" });
    expect(reset).toHaveAttribute("aria-disabled", "true");
    // The ones that are available are not marked unavailable.
    expect(screen.getByRole("button", { name: "Zoom in 2×" })).not.toHaveAttribute("aria-disabled");
  });

  it("keeps everything else working when exports are switched off", () => {
    const { onPan } = mount(false);
    expect(screen.getByRole("link", { name: /Manhattan plot/ })).toHaveAttribute("href", "/pheno/hba1c");
    fireEvent.click(screen.getByRole("button", { name: "Shift right a quarter of the window" }));
    expect(onPan).toHaveBeenCalledWith(0.25);
    expect(screen.getByRole("combobox", { name: "LD population" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Genes to show" })).toBeInTheDocument();
  });

  it("marks both right-pan buttons unavailable when canPanRight is false, and notes PNG or SVG in the download menu", () => {
    const onPan = vi.fn();
    render(
      <RegionToolbar
        backHref="/pheno/hba1c"
        backLabel="Manhattan plot"
        canPanLeft
        canPanRight={false}
        canZoomIn
        canZoomOut
        canReset={false}
        onPan={onPan}
        onZoom={vi.fn()}
        onReset={vi.fn()}
        pop="SAS"
        onPop={vi.fn()}
        genesFilter="coding"
        onGenesFilter={vi.fn()}
        geneCounts={null}
        labelCatalog={false}
        onLabelCatalog={vi.fn()}
        catalogAvailable={false}
        legendShown
        onLegend={vi.fn()}
        exportItems={[{ label: "Plot · PNG (2×)", onSelect: vi.fn() }]}
      />,
    );
    for (const label of ["Shift right a quarter of the window", "Shift right three quarters of the window"]) {
      const button = screen.getByRole("button", { name: label });
      expect(button).toHaveAttribute("aria-disabled", "true");
      fireEvent.click(button);
    }
    expect(onPan).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Download/ }));
    expect(screen.getByText(/PNG or SVG/i)).toBeInTheDocument();
  });

  it("omits the back link cleanly when backHref and backLabel are not supplied", () => {
    const onPan = vi.fn();
    render(
      <RegionToolbar
        canPanLeft
        canZoomIn
        canZoomOut
        canReset
        onPan={onPan}
        onZoom={vi.fn()}
        onReset={vi.fn()}
        pop="EUR"
        onPop={vi.fn()}
        genesFilter="coding"
        onGenesFilter={vi.fn()}
        geneCounts={{ shown: 2, total: 4 }}
        labelCatalog={false}
        onLabelCatalog={vi.fn()}
        catalogAvailable
        legendShown
        onLegend={vi.fn()}
        exportItems={[{ label: "Plot · PNG (2×)", onSelect: vi.fn() }]}
      />,
    );
    expect(screen.queryByRole("link")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Shift right a quarter of the window" }));
    expect(onPan).toHaveBeenCalledWith(0.25);
    expect(screen.getByRole("button", { name: "Reset view" })).not.toHaveAttribute("aria-disabled");
    expect(screen.getByRole("combobox", { name: "LD population" })).toHaveValue("EUR");
    expect(screen.getByRole("combobox", { name: "Genes to show" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Color key" })).toBeChecked();
    expect(screen.getByRole("button", { name: /Download/ })).toBeInTheDocument();
  });
});

describe("RegionToolbar's colour key control", () => {
  const baseProps = {
    backHref: "/pheno/hba1c",
    backLabel: "Manhattan plot",
    canPanLeft: true,
    canZoomIn: true,
    canZoomOut: true,
    canReset: false,
    onPan: vi.fn(),
    onZoom: vi.fn(),
    onReset: vi.fn(),
    pop: "ALL" as const,
    onPop: vi.fn(),
    genesFilter: "coding" as const,
    onGenesFilter: vi.fn(),
    geneCounts: null,
    labelCatalog: false,
    onLabelCatalog: vi.fn(),
    catalogAvailable: true,
    legendShown: true,
    onLegend: vi.fn(),
    exportItems: [],
  };

  it("starts checked, reports the change, and follows what it is told", () => {
    const onLegend = vi.fn();
    const { rerender } = render(<RegionToolbar {...baseProps} onLegend={onLegend} />);
    const box = screen.getByRole("checkbox", { name: "Color key" });
    expect(box).toBeChecked();
    fireEvent.click(box);
    expect(onLegend).toHaveBeenCalledWith(false);
    rerender(<RegionToolbar {...baseProps} legendShown={false} onLegend={onLegend} />);
    expect(screen.getByRole("checkbox", { name: "Color key" })).not.toBeChecked();
  });
});
