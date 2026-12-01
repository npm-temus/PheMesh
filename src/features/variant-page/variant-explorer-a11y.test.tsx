import axe from "axe-core";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeVariantPayload } from "@/features/variant-page/dataset";
import { plotDims } from "@/features/variant-page/landscape-geometry";
import { makeRow, singleAncestryRows, smallRows, syntheticRows, type StatSpec } from "@/features/variant-page/test-fixtures";
import { VariantExplorer } from "@/features/variant-page/variant-explorer";
import type { PhewasRequestedState } from "@/features/visualizations-next/phewas/contracts";
import type { PhewasTraitRow } from "@/lib/pheweb/phewas";
import { SAMPLE_ANCESTRIES } from "@/lib/ancestry-fixtures";

/* Every test mounts the whole explorer, and axe walks all of it: the slowest take a second or more on an idle
   machine, so the default 5 s is not enough when the whole suite runs at once. */
vi.setConfig({ testTimeout: 20_000 });

const RELEASE = { releaseId: "rel-test-1", sourceVersion: "pheweb-series-row-v1" } as const;
/** Rows above the data in the matrix: the column headers, then Significant and AF. */
const HEADER_ROWS = 3;
/** The breakpoint where the inspector stops being a sheet; the stylesheet's `min-[1100px]` must agree with it. */
const DESKTOP_QUERY = "(min-width: 1100px)";

const stat = (pval: number, beta: number | null = 0.1, se: number | null = 0.02, af: number | null = 0.2): StatSpec => (
  { pval, beta, se, af, maf: af === null ? null : Math.min(af, 1 - af) }
);

/** Rank equals position, so a page boundary is arithmetic. */
function numberedRows(count: number): PhewasTraitRow[] {
  return Array.from({ length: count }, (_, i) => {
    const n = String(i).padStart(2, "0");
    return makeRow(`t${n}`, "Cat", { "all-mega": stat(0.001 + i / 1000) }, `Trait ${n}`);
  });
}

function mount(rows: PhewasTraitRow[] = smallRows(), requested: PhewasRequestedState = {}) {
  return render(
    <VariantExplorer payload={encodeVariantPayload(rows, SAMPLE_ANCESTRIES)} variantId="16:53767042:T:C" release={RELEASE} requested={requested} />,
  );
}

const table = () => screen.getByRole("table", { name: "Association results" });
const inspector = () => screen.getByRole("complementary", { name: "Selected phenotype" });
const allRows = () => within(table()).getAllByRole("row");
const dataRows = () => allRows().slice(HEADER_ROWS);
const rowLabel = (row: HTMLElement) => within(row).getByRole("button").textContent;
const rowFor = (label: string) => dataRows().find((row) => rowLabel(row) === label)!;
const columnHeader = (name: RegExp) => within(allRows()[0]).getByRole("columnheader", { name });
const plot = () => screen.getByRole("region", { name: /Association landscape/ });
const heading3 = () => within(inspector()).getByRole("heading", { level: 3 }).textContent;
/** The one live region that announces a changed selection; the pager has `aria-live` too, but no role. */
const announcement = () => document.querySelector<HTMLElement>("[role='status'][aria-live='polite'][aria-atomic='true']");

beforeEach(() => {
  window.history.replaceState(null, "", "/variant/16%3A53767042%3AT%3AC");
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

/**
 * jsdom has no layout, so colour contrast cannot be computed here and is excluded
 * (the tokens were chosen for AA; see `contrast.test.ts`). Everything else axe can judge
 * from the DOM -- names, roles, labels, ARIA validity, table structure -- is checked,
 * on every state the page can be in.
 */
async function violations(container: HTMLElement) {
  const result = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
}

describe("automatic checks", () => {
  it("finds no violation in the default view", async () => {
    const { container } = mount(smallRows());
    expect(await violations(container)).toEqual([]);
  });

  it("finds none with the toolbar on, a search typed, filters applied and a column sorted", async () => {
    const user = userEvent.setup();
    const { container } = mount(syntheticRows(60));
    await user.type(screen.getByRole("searchbox", { name: "Search phenotypes" }), "synthetic");
    await user.click(screen.getByRole("button", { name: /Significant only/ }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Category" }), "Category 3");
    await user.click(within(columnHeader(/^All-mega/)).getByRole("button"));
    expect(screen.getByText(/^Filtered by/)).toBeInTheDocument();
    expect(await violations(container)).toEqual([]);
  });

  it("finds none when the filters leave nothing", async () => {
    const user = userEvent.setup();
    const { container } = mount(syntheticRows(30));
    await user.type(screen.getByRole("searchbox", { name: "Search phenotypes" }), "zzzz");
    expect(screen.getByText("No phenotypes match these filters.")).toBeInTheDocument();
    expect(await violations(container)).toEqual([]);
  });

  it("finds none with the details sheet and the export menu open", async () => {
    const user = userEvent.setup();
    const { container } = mount(smallRows());
    await user.click(rowFor("LDL cholesterol"));
    await user.click(screen.getByRole("button", { name: "Export" }));
    expect(inspector()).toHaveAttribute("data-open", "true");
    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(await violations(container)).toEqual([]);
  });

  it("finds none with the finder's list open and the data notes expanded", async () => {
    const user = userEvent.setup();
    const { container } = mount(smallRows());
    await user.click(screen.getByRole("button", { name: "Data notes" }));
    await user.type(within(inspector()).getByRole("combobox", { name: "Find a phenotype" }), "l");
    expect(within(inspector()).getByRole("listbox")).toBeInTheDocument();
    expect(await violations(container)).toEqual([]);
  });

  it("finds none with the finder reporting that nothing matches", async () => {
    const user = userEvent.setup();
    const { container } = mount(smallRows());
    await user.type(within(inspector()).getByRole("combobox", { name: "Find a phenotype" }), "zzzz");
    expect(within(inspector()).getByText("No phenotype matches.")).toBeInTheDocument();
    expect(await violations(container)).toEqual([]);
  });

  it("finds none with the landscape hidden", async () => {
    const user = userEvent.setup();
    const { container } = mount(smallRows());
    await user.click(screen.getByRole("button", { name: "Hide landscape" }));
    expect(screen.queryByRole("region", { name: /Association landscape/ })).not.toBeInTheDocument();
    expect(await violations(container)).toEqual([]);
  });

  it("finds none when ancestries are missing: hatched cells, 'No results' columns and a forest of two", async () => {
    const user = userEvent.setup();
    const { container } = mount(singleAncestryRows());
    await user.click(rowFor("b"));
    expect(await violations(container)).toEqual([]);
  });

  it("finds none when nothing passes and the card names the closest miss", async () => {
    const { container } = mount([
      makeRow("a", "Cat", { "all-mega": stat(0.3) }, "Alpha trait"),
      makeRow("b", "Cat", { "all-mega": stat(0.04) }, "Beta trait"),
    ]);
    expect(screen.getByText(/^Closest:/)).toBeInTheDocument();
    expect(await violations(container)).toEqual([]);
  });

  it("finds none with a p-value at the floor, and with β, SE and frequency all missing", async () => {
    const { container } = mount([
      makeRow("floor", "Cat", { "all-mega": stat(0, 0.5, 0.01) }, "Floor trait"),
      makeRow("sparse", "Cat", { "all-mega": { pval: 0.2 }, bangladesh: { pval: 0.3 } }, "Sparse trait"),
    ]);
    expect(await violations(container)).toEqual([]);
  });

  it("finds none for a variant with no result in any ancestry", async () => {
    const { container } = mount([makeRow("x", "C", {})]);
    expect(await violations(container)).toEqual([]);
  });

  it("finds none on a later page of a paged table", async () => {
    const user = userEvent.setup();
    const { container } = mount(numberedRows(60));
    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(await violations(container)).toEqual([]);
  });

  it("finds none at 10,000 phenotypes' scale of markup (one page of rows, not all of them)", async () => {
    const { container } = mount(syntheticRows(3000));
    expect(container.querySelectorAll("[role=row]")).toHaveLength(HEADER_ROWS + 25);
    expect(await violations(container)).toEqual([]);
  }, 30_000);
});

describe("heading structure", () => {
  /** Levels in document order. The page's h1 is the hero's, outside the explorer, so the first heading here must be an h2. */
  const levels = (root: HTMLElement) => Array.from(root.querySelectorAll("h1, h2, h3, h4, h5, h6")).map((node) => Number(node.tagName.slice(1)));
  const skipsALevel = (list: number[]) => list.some((level, index) => level > (index === 0 ? 1 : list[index - 1]) + 1);

  it("goes h2 for the evidence card, h2 for the data notes, then h3 for the selected phenotype, skipping no level", () => {
    const { container } = mount();
    expect(levels(container)).toEqual([2, 2, 3]);
    expect(skipsALevel(levels(container))).toBe(false);
    expect(screen.getByRole("heading", { level: 2, name: /significant in at least one ancestry/ })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Data notes" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3 })).toHaveTextContent("Body mass index");
  });

  it("is the same whatever is open: the sheet, the finder's list, the export menu, the notes", async () => {
    const user = userEvent.setup();
    const { container } = mount(smallRows());
    await user.click(rowFor("hdl"));
    await user.click(screen.getByRole("button", { name: "Data notes" }));
    await user.type(within(inspector()).getByRole("combobox", { name: "Find a phenotype" }), "l");
    await user.click(screen.getByRole("button", { name: "Export" }));
    expect(levels(container)).toEqual([2, 2, 3]);
  });

  it("is the same when nothing passes, and when the card has no landscape", async () => {
    const user = userEvent.setup();
    const { container } = mount([makeRow("a", "Cat", { "all-mega": stat(0.4) }, "Alpha trait")]);
    expect(levels(container)).toEqual([2, 2, 3]);
    await user.click(screen.getByRole("button", { name: "Hide landscape" }));
    expect(levels(container)).toEqual([2, 2, 3]);
  });
});

describe("ids", () => {
  const duplicates = () => {
    const seen = new Set<string>();
    return Array.from(document.querySelectorAll("[id]")).map((node) => node.id).filter((id) => seen.size === seen.add(id).size);
  };

  it("are unique in every state that adds some, so aria-controls and aria-labelledby cannot point at the wrong element", async () => {
    const user = userEvent.setup();
    mount(syntheticRows(30));
    expect(duplicates()).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Data notes" }));
    await user.click(screen.getByRole("button", { name: "Export" }));
    await user.type(within(inspector()).getByRole("combobox", { name: "Find a phenotype" }), "synthetic");
    expect(within(inspector()).getAllByRole("option").length).toBeGreaterThan(1);
    expect(duplicates()).toEqual([]);
  });
});

describe("the matrix as a table", () => {
  it("gives every sortable column header a button, and a header that cannot sort none", () => {
    mount(smallRows());
    for (const name of [/^All-mega/, /^Bangladesh/, /^Pakistan/, /^Sri Lanka/]) {
      expect(within(columnHeader(name)).getAllByRole("button")).toHaveLength(1);
    }
    expect(within(columnHeader(/^Phenotype/)).queryByRole("button")).not.toBeInTheDocument();
  });

  it("gives no button to an ancestry that supplied nothing, because there is nothing to sort by", () => {
    mount(singleAncestryRows());
    const sortable = within(allRows()[0]).getAllByRole("columnheader").filter((header) => within(header).queryByRole("button"));
    expect(sortable.map((header) => header.textContent)).toEqual(["Bangladesh", "Pakistan"]);
  });

  it("puts the sort state on the column header, as aria-sort, and not on the button inside it", async () => {
    const user = userEvent.setup();
    mount(smallRows());
    await user.click(within(columnHeader(/^Bangladesh/)).getByRole("button"));
    expect(columnHeader(/^Bangladesh/)).toHaveAttribute("aria-sort", "ascending");
    expect(within(columnHeader(/^Bangladesh/)).getByRole("button")).not.toHaveAttribute("aria-sort");
  });

  it("names a header's button after its ancestry and describes what it does", () => {
    mount(smallRows());
    const button = within(columnHeader(/^Bangladesh/)).getByRole("button", { name: "Bangladesh" });
    expect(button).toHaveAttribute("title", "Sort by Bangladesh");
  });

  it("numbers the rows of a paged table within the whole, so a screen reader knows where it is", async () => {
    const user = userEvent.setup();
    mount(numberedRows(60));
    const indexes = () => allRows().map((row) => row.getAttribute("aria-rowindex"));
    // 60 phenotypes, plus the column headers and the Significant and AF rows.
    expect(table()).toHaveAttribute("aria-rowcount", "63");
    expect(indexes().slice(0, 6)).toEqual(["1", "2", "3", "4", "5", "6"]);
    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(indexes().slice(0, 6)).toEqual(["1", "2", "3", "29", "30", "31"]);
    expect(indexes().at(-1)).toBe("53"); // phenotype 50 of 60, after 3 header rows
    await user.type(screen.getByRole("searchbox", { name: "Search phenotypes" }), "t0"); // the codes t00 to t09, and nothing else
    expect(table()).toHaveAttribute("aria-rowcount", "13");
  });

  it("leaves no cell silent: a result, a dash and a hatched cell all have words for a screen reader", () => {
    for (const rows of [smallRows(), singleAncestryRows()]) {
      const { unmount } = mount(rows);
      for (const row of dataRows()) {
        for (const cell of within(row).getAllByRole("cell")) expect(cell.textContent?.trim()).not.toBe("");
      }
      unmount();
    }
  });

  it("describes the same results in the narrow-screen list under the same name", () => {
    mount();
    expect(screen.getByRole("list", { name: "Association results" })).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "Association results" })).getAllByRole("listitem")).toHaveLength(6);
  });
});

describe("the landscape by keyboard", () => {
  it("is a focusable stop that says how to use it", () => {
    mount();
    expect(plot()).toHaveAttribute("tabindex", "0");
    expect(plot().getAttribute("aria-label")).toMatch(/6 phenotypes, 4 significant.*arrow keys/);
  });

  it("steps through significant results in plot order with the arrow keys, without opening the sheet or taking focus", () => {
    mount();
    plot().focus();
    // Significant results in plot order: bmi, weight, hba1c, hdl. The strongest, bmi, starts selected.
    fireEvent.keyDown(plot(), { key: "ArrowRight" });
    expect(heading3()).toBe("Body weight");
    fireEvent.keyDown(plot(), { key: "ArrowRight" });
    expect(heading3()).toBe("HbA1c");
    fireEvent.keyDown(plot(), { key: "End" });
    expect(heading3()).toBe("hdl");
    fireEvent.keyDown(plot(), { key: "ArrowRight" });
    expect(heading3()).toBe("hdl");
    fireEvent.keyDown(plot(), { key: "Home" });
    expect(heading3()).toBe("Body mass index");
    fireEvent.keyDown(plot(), { key: "ArrowLeft" });
    expect(heading3()).toBe("Body mass index");
    expect(inspector()).toHaveAttribute("data-open", "false");
    expect(plot()).toHaveFocus();
  });

  it("steps back from where it is with ArrowLeft", () => {
    mount();
    fireEvent.keyDown(plot(), { key: "End" });
    fireEvent.keyDown(plot(), { key: "ArrowLeft" });
    expect(heading3()).toBe("HbA1c");
  });

  it("steps from the nearest significant result when the selection is not one of them", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(rowFor("LDL cholesterol")); // not significant, and after every significant result
    fireEvent.keyDown(plot(), { key: "ArrowLeft" });
    expect(heading3()).toBe("hdl");
  });

  it("opens the details sheet on Enter, for screens where the inspector is a sheet", () => {
    mount();
    fireEvent.keyDown(plot(), { key: "Enter" });
    expect(inspector()).toHaveAttribute("data-open", "true");
  });

  it("ignores keys it does not own, so the page can still be tabbed and scrolled", () => {
    mount();
    const event = new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true });
    plot().dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    const handled = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
    plot().dispatchEvent(handled);
    expect(handled.defaultPrevented).toBe(true);
  });

  it("does nothing when no result is significant", () => {
    mount([
      makeRow("a", "Cat", { "all-mega": stat(0.5) }, "Alpha trait"),
      makeRow("b", "Cat", { "all-mega": stat(0.9) }, "Beta trait"),
    ]);
    const before = heading3();
    fireEvent.keyDown(plot(), { key: "ArrowRight" });
    fireEvent.keyDown(plot(), { key: "End" });
    expect(heading3()).toBe(before);
    expect(window.location.search).toBe("");
  });

  it("reserves its height before it is measured, so the matrix below does not jump", () => {
    mount();
    expect(plot().style.height).toBe(`${plotDims(false, 4).height}px`);
  });
});

describe("announcing the selection", () => {
  it("lives in a polite, atomic status region, which is empty when the page loads", () => {
    mount();
    const region = announcement();
    expect(region).not.toBeNull();
    expect(region).toHaveAttribute("role", "status");
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(region).toHaveAttribute("aria-atomic", "true");
    expect(region).toBeEmptyDOMElement();
  });

  it("stays silent when a requested phenotype is shown on load", () => {
    mount(smallRows(), { focus: "hdl" });
    expect(announcement()).toBeEmptyDOMElement();
  });

  it("says what was selected and where it passes its threshold, naming one, two or three ancestries", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(rowFor("HbA1c"));
    expect(announcement()).toHaveTextContent("Selected HbA1c: significant in All-mega.");
    await user.click(rowFor("Body weight"));
    expect(announcement()).toHaveTextContent("Selected Body weight: significant in All-mega and Bangladesh.");
    await user.click(rowFor("Body mass index"));
    expect(announcement()).toHaveTextContent("Selected Body mass index: significant in All-mega, Bangladesh and Pakistan.");
  });

  it("names four ancestries with the last joined by 'and'", async () => {
    const user = userEvent.setup();
    mount([
      makeRow("all4", "Cat", { "all-mega": stat(1e-9), bangladesh: stat(1e-9), pakistan: stat(1e-9), srilanka: stat(1e-9) }, "Everywhere"),
      makeRow("one", "Cat", { "all-mega": stat(0.5) }, "Nowhere"),
    ]);
    await user.click(rowFor("Nowhere"));
    await user.click(rowFor("Everywhere"));
    expect(announcement()).toHaveTextContent("Selected Everywhere: significant in All-mega, Bangladesh, Pakistan and Sri Lanka.");
  });

  it("says so plainly when it passes in no ancestry", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(rowFor("LDL cholesterol"));
    expect(announcement()).toHaveTextContent("Selected LDL cholesterol: not significant in any ancestry.");
  });

  it("announces stepping with the arrow keys, which changes the inspector the reader is not looking at", () => {
    mount();
    fireEvent.keyDown(plot(), { key: "ArrowRight" });
    expect(announcement()).toHaveTextContent("Selected Body weight: significant in All-mega and Bangladesh.");
    fireEvent.keyDown(plot(), { key: "ArrowRight" });
    expect(announcement()).toHaveTextContent("Selected HbA1c: significant in All-mega.");
  });

  it("announces a selection made with the finder", async () => {
    const user = userEvent.setup();
    mount();
    await user.type(within(inspector()).getByRole("combobox", { name: "Find a phenotype" }), "hdl");
    await user.keyboard("{Enter}");
    expect(announcement()).toHaveTextContent("Selected hdl: significant in All-mega.");
  });

  it("stays quiet for everything that does not change the selection", async () => {
    const user = userEvent.setup();
    mount(syntheticRows(30));
    await user.type(screen.getByRole("searchbox", { name: "Search phenotypes" }), "synthetic");
    await user.click(within(columnHeader(/^All-mega/)).getByRole("button"));
    await user.click(screen.getByRole("button", { name: "Data notes" }));
    await user.click(screen.getByRole("button", { name: "Hide landscape" }));
    await user.click(screen.getByRole("button", { name: /Significant only/ }));
    expect(announcement()).toBeEmptyDOMElement();
  });
});

describe("focus", () => {
  it("moves onto the Close button when the sheet opens below the desktop breakpoint", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(rowFor("LDL cholesterol"));
    expect(within(inspector()).getByRole("button", { name: "Close" })).toHaveFocus();
  });

  it("moves onto Close when the sheet is opened from the plot with Enter", () => {
    mount();
    plot().focus();
    fireEvent.keyDown(plot(), { key: "Enter" });
    expect(within(inspector()).getByRole("button", { name: "Close" })).toHaveFocus();
  });

  it("stays where it was on desktop, where the inspector is a rail and not a sheet", async () => {
    const matchMedia = vi.fn((query: string) => ({ matches: query === DESKTOP_QUERY }));
    vi.stubGlobal("matchMedia", matchMedia);
    const user = userEvent.setup();
    mount();
    const name = within(rowFor("LDL cholesterol")).getByRole("button");
    await user.click(name);
    // The rail is always there, so there is no sheet to raise: a choice made here must not surface as one if the window narrows.
    expect(inspector()).toHaveAttribute("data-open", "false");
    expect(name).toHaveFocus();
    expect(within(inspector()).getByRole("button", { name: "Close" })).not.toHaveFocus();
    // The JavaScript breakpoint has to be the stylesheet's, or one of them is wrong at some widths.
    expect(matchMedia).toHaveBeenCalledWith(DESKTOP_QUERY);
  });

  it("treats a missing matchMedia as a narrow screen, because a sheet with no focus is the worse failure", async () => {
    expect(window.matchMedia).toBeUndefined();
    const user = userEvent.setup();
    mount();
    await user.click(rowFor("hdl"));
    expect(within(inspector()).getByRole("button", { name: "Close" })).toHaveFocus();
  });

  const closeButton = () => within(inspector()).getByRole("button", { name: "Close" });

  it("gives focus back to the name that opened the sheet when Escape closes it", async () => {
    const user = userEvent.setup();
    mount();
    const name = within(rowFor("LDL cholesterol")).getByRole("button");
    name.focus();
    await user.keyboard("{Enter}");
    expect(closeButton()).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(inspector()).toHaveAttribute("data-open", "false");
    expect(name).toHaveFocus();
  });

  it("gives it back when the sheet is closed with its Close button", async () => {
    const user = userEvent.setup();
    mount();
    const name = within(rowFor("LDL cholesterol")).getByRole("button");
    await user.click(name);
    expect(closeButton()).toHaveFocus();
    await user.click(closeButton());
    expect(inspector()).toHaveAttribute("data-open", "false");
    expect(name).toHaveFocus();
  });

  it("gives it back to the plot when the sheet was opened from the plot", async () => {
    const user = userEvent.setup();
    mount();
    plot().focus();
    fireEvent.keyDown(plot(), { key: "Enter" });
    expect(closeButton()).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(plot()).toHaveFocus();
  });

  it("leaves focus alone when the reader has moved on to something else before closing", async () => {
    const user = userEvent.setup();
    mount();
    within(rowFor("LDL cholesterol")).getByRole("button").focus();
    await user.keyboard("{Enter}");
    const notes = screen.getByRole("button", { name: "Data notes" });
    notes.focus();
    await user.keyboard("{Escape}");
    expect(inspector()).toHaveAttribute("data-open", "false");
    expect(notes).toHaveFocus();
  });

  it("takes no focus on desktop, so there is none to give back", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === DESKTOP_QUERY }));
    const user = userEvent.setup();
    mount();
    const name = within(rowFor("LDL cholesterol")).getByRole("button");
    name.focus();
    await user.keyboard("{Enter}");
    expect(name).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(name).toHaveFocus();
  });
});
