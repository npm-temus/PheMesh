import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The real `Link` still renders (so the tiles are real anchors); only its
 * status hook is replaced, because the Pages-router build vitest resolves
 * always reports `pending: false`.
 */
const link = vi.hoisted(() => ({ pending: false }));
vi.mock("next/link", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/link")>();
  return { ...actual, default: actual.default, useLinkStatus: () => ({ pending: link.pending }) };
});

import { AncestryTiles, AncestryTilesSkeleton } from "@/features/phenotype-page/ancestry-tiles";
import { locus, strata } from "@/features/phenotype-page/test-fixtures";
import { type Ancestry } from "@/lib/constants";
import { SAMPLE_ANCESTRY_IDS as ANCESTRIES, SAMPLE_LOOKUP } from "@/lib/ancestry-fixtures";

const hrefFor = (ancestry: Ancestry) => `/pheno/fan31_bmi?ancestry=${ancestry}`;

const NO_RESULT = { tested: null, genomeWide: 0, candidate: 0, lambda: null, lead: null } as const;
const NULL_STRATUM = { ...NO_RESULT, status: "null" } as const;
const MISSING_STRATUM = { ...NO_RESULT, status: "missing" } as const;

function mount(overrides: Parameters<typeof strata>[0] = {}, active: Ancestry = "all-mega") {
  return render(<AncestryTiles strata={strata(overrides)} active={active} hrefFor={hrefFor} />);
}

const tileLink = (ancestry: Ancestry) => screen.getByRole("link", { name: new RegExp(SAMPLE_LOOKUP.label(ancestry)) });
/** A tile that is not a link: shown with plain status text, never invalid aria-disabled on a generic span. */
const disabledTile = (ancestry: Ancestry) => screen.getByText(SAMPLE_LOOKUP.label(ancestry)).closest<HTMLElement>("[data-status]")!;
const spinners = (root: HTMLElement) => root.querySelectorAll('[data-slot="tile-pending"]');

beforeEach(() => { link.pending = false; });

describe("AncestryTiles", () => {
  it("lists the four strata in the data's order, in a navigation named Ancestry", () => {
    mount();
    const nav = screen.getByRole("navigation", { name: "Ancestry" });
    const labels = within(nav).getAllByRole("link").map((anchor) => anchor.textContent);
    expect(labels).toHaveLength(ANCESTRIES.length);
    ANCESTRIES.forEach((ancestry, index) => expect(labels[index]).toContain(SAMPLE_LOOKUP.label(ancestry)));
  });

  it("renders every analysed stratum as a link to the address it was given", () => {
    mount();
    for (const ancestry of ANCESTRIES) expect(tileLink(ancestry)).toHaveAttribute("href", hrefFor(ancestry));
  });

  it("marks the stratum on screen with aria-current and a Viewing tag, and no other", () => {
    mount({}, "pakistan");
    const active = tileLink("pakistan");
    expect(active).toHaveAttribute("aria-current", "page");
    expect(within(active).getByText("Viewing")).toBeInTheDocument();
    for (const other of ANCESTRIES.filter((ancestry) => ancestry !== "pakistan")) {
      expect(tileLink(other)).not.toHaveAttribute("aria-current");
      expect(within(tileLink(other)).queryByText("Viewing")).not.toBeInTheDocument();
    }
    expect(screen.getAllByText("Viewing")).toHaveLength(1);
  });

  it("shows a stratum with no association as non-interactive status text, not a link or invalid aria-disabled span", () => {
    mount({ bangladesh: NULL_STRATUM });
    expect(screen.queryByRole("link", { name: /Bangladesh/ })).not.toBeInTheDocument();
    const tile = disabledTile("bangladesh");
    expect(tile).not.toHaveAttribute("aria-disabled");
    expect(tile).not.toHaveAttribute("href");
    expect(tile).toHaveTextContent("Unavailable");
    expect(tile).toHaveTextContent("No association returned");
    expect(screen.getAllByRole("link")).toHaveLength(ANCESTRIES.length - 1);
  });

  it("shows a stratum that was never run as non-interactive status text too, with different words", () => {
    mount({ srilanka: MISSING_STRATUM });
    expect(screen.queryByRole("link", { name: /Sri Lanka/ })).not.toBeInTheDocument();
    const tile = disabledTile("srilanka");
    expect(tile).not.toHaveAttribute("aria-disabled");
    expect(tile).toHaveTextContent("Unavailable");
    expect(tile).toHaveTextContent("Not analyzed in this release");
    expect(tile).not.toHaveTextContent("No association returned");
  });

  it("still reports how many variants a stratum with no association tested", () => {
    mount({ bangladesh: { ...NULL_STRATUM, tested: 500 } });
    expect(disabledTile("bangladesh")).toHaveTextContent("500 variants tested");
    expect(disabledTile("bangladesh")).toHaveTextContent("No association returned");
  });

  it("shows a best p of zero as the superscript bound it is, never as 0 and never in words", () => {
    mount({ pakistan: { lead: locus({ id: "11:5226943:C:T", p: 0 }) } });
    const text = tileLink("pakistan").textContent ?? "";
    expect(text).toContain("Best p");
    expect(text).toContain("less than 10 to the power of minus 308");
    expect(text.replace(/\s/g, " ")).toContain("< 10−308");
    expect(text).not.toContain("Best p 0");
    expect(text).not.toMatch(/floor/i);
  });

  it("shows an ordinary best p in superscript scientific notation with a typographic minus", () => {
    mount();
    const text = tileLink("all-mega").textContent ?? "";
    expect(text).toContain("Best p");
    expect(text).toContain("1.09 times 10 to the power of minus 19");
    expect(text).toContain("1.09×10−19");
  });

  it("shows lambda to three decimals, and omits it when there is none", () => {
    mount({ "all-mega": { lambda: 1.0456 }, bangladesh: { lambda: 0.98 }, pakistan: { lambda: null } });
    expect(tileLink("all-mega")).toHaveTextContent("λ 1.046");
    expect(tileLink("bangladesh")).toHaveTextContent("λ 0.980");
    expect(tileLink("pakistan")).not.toHaveTextContent("λ");
  });

  it("groups the digits of the counts and singularizes a single genome-wide locus", () => {
    mount({ "all-mega": { tested: 1_234_567, genomeWide: 12_345 }, bangladesh: { genomeWide: 1 }, pakistan: { genomeWide: 0 } });
    expect(tileLink("all-mega")).toHaveTextContent("12,345 genome-wide loci");
    expect(tileLink("all-mega")).toHaveTextContent("1,234,567 variants tested");
    expect(tileLink("bangladesh")).toHaveTextContent("1 genome-wide locus");
    expect(tileLink("bangladesh")).not.toHaveTextContent("1 genome-wide loci");
    expect(tileLink("pakistan")).toHaveTextContent("0 genome-wide loci");
  });

  it("omits variants tested when unsupplied (matching λ) and reports No loci when no lead exists", () => {
    mount({ pakistan: { tested: null }, srilanka: { lead: null } });
    expect(tileLink("pakistan")).not.toHaveTextContent(/variants tested/i);
    expect(tileLink("pakistan")).toHaveTextContent("1.09×10−19");
    expect(tileLink("srilanka")).toHaveTextContent("No loci");
  });

  it("emphasises the active tile's locus count in brand purple while keeping inactive tiles neutral", () => {
    mount({ bangladesh: { genomeWide: 0 } }, "all-mega");
    expect(within(tileLink("all-mega")).getByText("3")).toHaveClass("text-[#584199]");
    expect(within(tileLink("pakistan")).getByText("3")).toHaveClass("text-foreground");
    expect(within(tileLink("bangladesh")).getByText("0")).toHaveClass("text-[#4b5563]");
  });

  it("keeps the colour dot bound to the stratum label even for long compound names", () => {
    const compound = strata().map((stratum, index) => ({
      ...stratum,
      ancestry: `clsa-${index}`,
      label: index === 0 ? "European ancestry · All sexes" : stratum.label,
    }));
    render(<AncestryTiles strata={compound} active="clsa-0" hrefFor={hrefFor} />);
    const link = screen.getByRole("link", { name: /European ancestry · All sexes/ });
    const dot = link.querySelector("span[aria-hidden='true']");
    expect(dot?.parentElement).toHaveClass("flex", "items-start");
    expect(dot?.parentElement).not.toHaveClass("flex-wrap");
    expect(dot?.parentElement).toHaveTextContent("European ancestry · All sexes");
  });
});

describe("AncestryTiles layout", () => {
  it("reads name, tag, count, then what the count is measured against, whatever the layout does with them", () => {
    mount({ "all-mega": { genomeWide: 141, tested: 3_817_366, lambda: 1.048 } });
    const text = tileLink("all-mega").textContent ?? "";
    const order = ["All-mega", "Viewing", "141", "genome-wide loci", "3,817,366 variants tested", "Best p", "λ 1.048"].map((part) => text.indexOf(part));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("makes every tile, links and the disabled one alike, a size container, so the layout follows the tile's width and not the viewport's", () => {
    mount({ srilanka: MISSING_STRATUM });
    for (const ancestry of ["all-mega", "bangladesh", "pakistan"] as const) expect(tileLink(ancestry)).toHaveClass("@container");
    expect(disabledTile("srilanka")).toHaveClass("@container");
  });

  it("keeps variants tested apart from best p and λ, so a line breaks between those groups and never strands λ", () => {
    mount();
    const group = within(tileLink("all-mega")).getByText(/^Best p$/).parentElement!;
    expect(group).toHaveTextContent("λ 1.000");
    expect(group).not.toHaveTextContent("variants tested");
  });

  it("fills the count's place on a disabled tile with a dash that assistive technology skips", () => {
    mount({ bangladesh: NULL_STRATUM });
    expect(within(disabledTile("bangladesh")).getByText("—")).toHaveAttribute("aria-hidden", "true");
    expect(within(disabledTile("bangladesh")).queryByText("genome-wide loci")).not.toBeInTheDocument();
  });
});

describe("a tile's pending spinner", () => {
  it("shows nothing while no navigation is pending", () => {
    const { container } = mount();
    expect(spinners(container)).toHaveLength(0);
  });

  it("appears inside each stratum that is not on screen, and nowhere else", () => {
    link.pending = true;
    const { container } = mount({ srilanka: MISSING_STRATUM }, "all-mega");
    expect(spinners(container)).toHaveLength(2); // bangladesh and pakistan
    expect(spinners(tileLink("bangladesh"))).toHaveLength(1);
    expect(spinners(tileLink("pakistan"))).toHaveLength(1);
    expect(spinners(tileLink("all-mega"))).toHaveLength(0); // its slot holds the Viewing tag
    expect(spinners(disabledTile("srilanka"))).toHaveLength(0); // not a link, so nothing to wait for
  });

  it("is hidden from assistive technology, so it changes nothing a screen reader reads", () => {
    const idle = mount();
    const before = tileLink("bangladesh").textContent;
    idle.unmount();
    link.pending = true;
    mount();
    expect(spinners(tileLink("bangladesh"))[0]).toHaveAttribute("aria-hidden", "true");
    expect(tileLink("bangladesh").textContent).toBe(before);
  });
});

describe("AncestryTilesSkeleton", () => {
  it("is four empty cells hidden from assistive technology", () => {
    const { container } = render(<AncestryTilesSkeleton />);
    const grid = container.firstElementChild as HTMLElement;
    expect(grid).toHaveAttribute("aria-hidden", "true");
    expect(grid.children).toHaveLength(ANCESTRIES.length);
    expect(grid).toHaveTextContent("");
  });

  it("measures its width as a tile does, a size container with the tile's padding", () => {
    const { container: skeleton } = render(<AncestryTilesSkeleton />);
    const { container: tiles } = mount();
    const cell = skeleton.firstElementChild!.firstElementChild as HTMLElement;
    // Both the base padding and the one a wider viewport swaps in: the container's width is the content box.
    const padding = (element: Element) =>
      element.className.split(/\s+/).filter((token) => /^(?:min-\[\d+px\]:)?p[xy]-[\d.]+$/.test(token)).sort();
    expect(cell).toHaveClass("@container");
    expect(padding(cell).length).toBeGreaterThan(0);
    expect(padding(cell)).toEqual(padding(tiles.querySelector("a")!));
  });

  it("reserves the consistent three-band height and compacts once stats fit on one line", () => {
    const { container: skeleton } = render(<AncestryTilesSkeleton />);
    const skeletonCell = skeleton.firstElementChild!.firstElementChild!;
    expect(skeletonCell.firstElementChild).toHaveClass("h-[86px]", "@min-[18rem]:h-[70px]");
  });
});

describe("AncestryTiles for a release with another number of strata", () => {
  const some = (count: number) => strata().slice(0, count);
  const grid = () =>
    screen.queryByRole("navigation", { name: "Ancestry" }) ??
    screen.getByRole("region", { name: "Ancestry" });
  const tiles = () => Array.from(grid().children) as HTMLElement[];

  it("uses balanced wide-screen grids for every stratum count (including 3×2 for 6 CLSA strata)", () => {
    const cases = [
      [1, "min-[900px]:grid-cols-1"],
      [2, "min-[900px]:grid-cols-2"],
      [3, "min-[900px]:grid-cols-3"],
      [4, "min-[900px]:grid-cols-4"],
      [5, "min-[900px]:grid-cols-6"],
      [6, "min-[900px]:grid-cols-3"],
      [7, "min-[900px]:grid-cols-12"],
      [8, "min-[900px]:grid-cols-4"],
      [9, "min-[900px]:grid-cols-3"],
    ] as const;
    for (const [count, wide] of cases) {
      const entries = Array.from({ length: count }, (_, index) => {
        const base = strata()[index % ANCESTRIES.length];
        return { ...base, ancestry: index < ANCESTRIES.length ? base.ancestry : `${base.ancestry}-${index}` };
      });
      const { unmount } = render(<AncestryTiles strata={entries} active="all-mega" hrefFor={hrefFor} />);
      expect(grid(), `${count} strata`).toHaveClass(wide);
      unmount();
    }
  });

  it("keeps the sample's four exactly as two across on narrow screens and four across on wide screens", () => {
    mount();
    expect(grid()).toHaveClass("grid", "grid-cols-2", "gap-px", "min-[900px]:grid-cols-4");
  });

  it("lets the last of an odd number of tiles fill its row, so the grid's grey does not show through beside it", () => {
    render(<AncestryTiles strata={some(3)} active="all-mega" hrefFor={hrefFor} />);
    const [first, second, third] = tiles();
    expect(third).toHaveClass("col-span-2", "min-[900px]:col-span-1");
    expect(first).not.toHaveClass("col-span-2");
    expect(second).not.toHaveClass("col-span-2");
  });

  it("gives an even number no spanning tile, and renders a compact horizontal single-cohort bar without a Viewing pill for one stratum", () => {
    const { unmount } = render(<AncestryTiles strata={some(2)} active="all-mega" hrefFor={hrefFor} />);
    for (const tile of tiles()) expect(tile).not.toHaveClass("col-span-2");
    unmount();
    const single = [{
      ...some(1)[0],
      label: "Study cohort",
      genomeWide: 7,
      tested: 56_959_330,
      lambda: 0.867,
      lead: locus({ id: "6:31321100:T:C", p: 0 }),
    }];
    render(<AncestryTiles strata={single} active="all-mega" hrefFor={hrefFor} />);
    expect(screen.queryByRole("navigation", { name: "Ancestry" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Ancestry" })).toHaveClass("grid-cols-1");
    expect(tiles()[0]).not.toHaveClass("col-span-2");
    expect(tiles()[0]).toHaveClass("flex", "flex-wrap", "items-center");
    expect(screen.queryByText("Viewing")).not.toBeInTheDocument();
    expect(grid()).toHaveTextContent("Study cohort");
    expect(grid()).toHaveTextContent("7 genome-wide loci");
    expect(grid()).toHaveTextContent("56,959,330 variants tested");
    expect(grid().textContent?.replace(/\s/g, " ")).toContain("< 10−308");
    expect(grid()).toHaveTextContent("λ 0.867");
  });

  it("gives 6 (CLSA) strata equal 3×2 tiles with no stretched orphans, and balances 5 and 7 strata symmetrically", () => {
    const makeEntries = (count: number) =>
      strata().concat(strata().map((stratum) => ({ ...stratum, ancestry: `${stratum.ancestry}-additional` }))).slice(0, count);

    const five = render(<AncestryTiles strata={makeEntries(5)} active="all-mega" hrefFor={hrefFor} />);
    expect(tiles()[0]).toHaveClass("min-[900px]:col-span-2");
    expect(tiles()[2]).toHaveClass("min-[900px]:col-span-2");
    expect(tiles()[3]).toHaveClass("min-[900px]:col-span-3");
    expect(tiles()[4]).toHaveClass("col-span-2", "min-[900px]:col-span-3");
    five.unmount();

    const six = render(<AncestryTiles strata={makeEntries(6)} active="all-mega" hrefFor={hrefFor} />);
    expect(grid()).toHaveClass("min-[900px]:grid-cols-3");
    for (const tile of tiles()) {
      expect(tile).not.toHaveClass("col-span-2");
      expect(tile).not.toHaveClass("min-[900px]:col-span-2");
    }
    six.unmount();

    const seven = render(<AncestryTiles strata={makeEntries(7)} active="all-mega" hrefFor={hrefFor} />);
    expect(tiles()[0]).toHaveClass("min-[900px]:col-span-3");
    expect(tiles()[3]).toHaveClass("min-[900px]:col-span-3");
    expect(tiles()[4]).toHaveClass("min-[900px]:col-span-4");
    expect(tiles()[6]).toHaveClass("col-span-2", "min-[900px]:col-span-4");
    seven.unmount();
  });

  it("names and colours each tile from its own stratum, so another release's strata need no list here", () => {
    const other = strata().map((stratum, index) => ({ ...stratum, ancestry: `x${index}`, label: `Label ${index}`, color: "#112233" }));
    render(<AncestryTiles strata={other} active="x1" hrefFor={hrefFor} />);
    expect(screen.getAllByRole("link").map((anchor) => anchor.textContent?.slice(0, 7))).toEqual(["Label 0", "Label 1", "Label 2", "Label 3"]);
    expect(screen.getByRole("link", { name: /Label 1/ })).toHaveAttribute("aria-current", "page");
    expect(grid().querySelector("[style*='#112233']")).not.toBeNull();
  });
});
