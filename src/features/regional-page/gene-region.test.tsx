import { act, fireEvent, render, screen } from "@testing-library/react";
import { useEffect, useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GeneRegion } from "@/features/regional-page/gene-region";
import type { GeneRegional } from "@/features/regional-page/gene-section";

const navigation = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: navigation.replace }) }));

/* The explorer is its own file's business. Here it is a stub that counts how many times it was MOUNTED, which is what a change of
   key does, and that renders the series menu it is handed inside itself, as the real one does in its toolbar. */
const probe = vi.hoisted(() => ({ mounts: 0 }));
vi.mock("@/features/regional-page/region-explorer", () => ({
  RegionExplorer: function StubExplorer(props: { seriesControl?: ReactNode; trait: string; ancestry: string; initialFocus: string | null }) {
    useEffect(() => {
      probe.mounts += 1;
    }, []);
    return <div data-testid="explorer" data-series={`${props.trait}|${props.ancestry}`} data-focus={props.initialFocus ?? ""}>{props.seriesControl}</div>;
  },
}));

/**
 * THE GENE PAGE'S PLOT FOLLOWS THE ADDRESS.
 *
 * A change of series is a server navigation: the page above is handed new props, and the explorer, keyed by what it was opened on,
 * remounts on them. Two things that went wrong: a change of the address that kept the series (a new window, a new focus) was
 * ignored, so the explorer kept its old view and selection; and the menu being replaced left a keyboard user on the page's body.
 */
type Ancestry = "bangladesh" | "all-mega";
const regionalFor = (ancestry: Ancestry, over: Partial<Extract<GeneRegional, { status: "ready" }>> = {}): Extract<GeneRegional, { status: "ready" }> => ({
  status: "ready",
  trait: "hba1c",
  traitLabel: "HbA1c",
  ancestry,
  window: { chrom: "11", start: 5_125_465, end: 5_329_395 },
  cut: null,
  initialRows: { status: "ready", trait: "hba1c", ancestry, window: { chrom: "11", start: 5_125_465, end: 5_329_395 }, count: 0, rows: [], releaseId: "r" },
  initialFocus: null,
  highlight: { name: "HBB", start: 5_225_465, end: 5_229_395 },
  options: [
    { trait: "hba1c", ancestry: "bangladesh", label: "HbA1c · Bangladesh" },
    { trait: "hba1c", ancestry: "all-mega", label: "HbA1c · All-mega" },
  ],
  ...over,
});

let apply: (next: Extract<GeneRegional, { status: "ready" }>) => void = () => {};
function Harness({ first }: { first: Extract<GeneRegional, { status: "ready" }> }) {
  const [regional, setRegional] = useState(first);
  useEffect(() => {
    apply = setRegional;
  }, []);
  return <GeneRegion canonicalGeneName="HBB" regional={regional} />;
}

beforeEach(() => {
  probe.mounts = 0;
  navigation.replace.mockReset();
});

describe("GeneRegion", () => {
  it("opens the explorer once, and leaves it alone while the series, window and variant are the same", () => {
    const { rerender } = render(<GeneRegion canonicalGeneName="HBB" regional={regionalFor("bangladesh")} />);
    rerender(<GeneRegion canonicalGeneName="HBB" regional={regionalFor("bangladesh")} />);
    expect(probe.mounts).toBe(1);
  });

  it("opens a new explorer for another series, window or variant, because the old one's view and selection belong to the old", () => {
    const { rerender } = render(<GeneRegion canonicalGeneName="HBB" regional={regionalFor("bangladesh")} />);
    rerender(<GeneRegion canonicalGeneName="HBB" regional={regionalFor("all-mega")} />);
    expect(probe.mounts).toBe(2);
    // The same series, but the address named another window...
    rerender(<GeneRegion canonicalGeneName="HBB" regional={regionalFor("all-mega", { window: { chrom: "11", start: 5_300_000, end: 5_500_000 } })} />);
    expect(probe.mounts).toBe(3);
    // ...and another variant.
    rerender(<GeneRegion canonicalGeneName="HBB" regional={regionalFor("all-mega", { window: { chrom: "11", start: 5_300_000, end: 5_500_000 }, initialFocus: "11:5400000:C:T" })} />);
    expect(probe.mounts).toBe(4);
    expect(screen.getByTestId("explorer")).toHaveAttribute("data-focus", "11:5400000:C:T");
  });

  it("puts the series in the address, keeping the gene, and does not name a variant that belongs to the series it left", () => {
    render(<GeneRegion canonicalGeneName="HBB" regional={regionalFor("bangladesh", { initialFocus: "11:5226943:C:T" })} />);
    fireEvent.change(screen.getByRole("combobox", { name: "Phenotype and ancestry plotted" }), { target: { value: "1" } });
    expect(navigation.replace).toHaveBeenCalledTimes(1);
    const [href, options] = navigation.replace.mock.calls[0];
    const url = new URL(href, "http://localhost");
    expect(url.pathname).toBe("/gene/HBB");
    expect(Object.fromEntries(url.searchParams)).toEqual({ trait: "hba1c", ancestry: "all-mega" });
    expect(options).toEqual({ scroll: false });
  });

  it("puts focus on the new menu when a change of series has landed, instead of leaving it on the page's body", () => {
    navigation.replace.mockImplementation((href: string) => {
      const ancestry = new URL(href, "http://localhost").searchParams.get("ancestry") as Ancestry;
      apply(regionalFor(ancestry));
    });
    render(<Harness first={regionalFor("bangladesh")} />);
    const before = screen.getByRole("combobox", { name: "Phenotype and ancestry plotted" });
    before.focus();
    expect(document.activeElement).toBe(before);
    act(() => {
      fireEvent.change(before, { target: { value: "1" } });
    });
    const after = screen.getByRole("combobox", { name: "Phenotype and ancestry plotted" });
    // The explorer remounted, so this is another element; it is the one holding focus.
    expect(after).not.toBe(before);
    expect(probe.mounts).toBe(2);
    expect(document.activeElement).toBe(after);
    expect(after).toHaveDisplayValue("HbA1c · All-mega");
  });

  it("does not take focus for a menu the reader did not use, when the address changes some other way", () => {
    render(<Harness first={regionalFor("bangladesh")} />);
    const elsewhere = document.createElement("button");
    document.body.appendChild(elsewhere);
    elsewhere.focus();
    act(() => apply(regionalFor("bangladesh", { initialFocus: "11:5400000:C:T" })));
    expect(probe.mounts).toBe(2);
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });
});
