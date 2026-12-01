import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecordingCanvasContext } from "../../../test/setup-vitest";
import { ExportsEnabledProvider } from "@/components/ExportsEnabledProvider";
import { decodeVariantPayload, encodeVariantPayload } from "@/features/variant-page/dataset";
import { buildGeometry, plotDims } from "@/features/variant-page/landscape-geometry";
import { makeRow, sampleView, singleAncestryRows, smallRows, type StatSpec } from "@/features/variant-page/test-fixtures";
import { VariantExplorer } from "@/features/variant-page/variant-explorer";
import type { PhewasRequestedState } from "@/features/visualizations-next/phewas/contracts";
import { parsePhewasRequestedState } from "@/features/visualizations-next/phewas/state";
import type { PhewasTraitRow } from "@/lib/pheweb/phewas";
import { SAMPLE_ANCESTRIES } from "@/lib/ancestry-fixtures";

/* Every test mounts the whole explorer and many drive it through user-event: the slowest take a second or more on an
   idle machine, so the default 5 s is not enough when the whole suite runs at once. */
vi.setConfig({ testTimeout: 20_000 });

/**
 * The /variant/[id] explorer has ONE view: every phenotype with a result in at least one
 * ancestry, one column per ancestry, one inspector. These tests drive it the way a reader
 * does and assert on what a reader (or a screen reader) is told.
 *
 * jsdom has no layout and no CSS, so the matrix and the narrow-screen list are BOTH in the
 * document (CSS shows one of them). Every query is scoped to one of the two.
 */

const RELEASE = { releaseId: "rel-test-1", sourceVersion: "pheweb-series-row-v1" } as const;
const VARIANT_ID = "16:53767042:T:C";
const VARIANT_PATH = `/variant/${encodeURIComponent(VARIANT_ID)}`;
const EXPORT_PATH = "/api/visualizations/phewas/export";
/** Rows above the data in the matrix: the column headers, then Significant and AF. */
const HEADER_ROWS = 3;

const RULE =
  "Each ancestry is tested against its own Bonferroni threshold (0.05 ÷ phenotypes tested in it). All-mega pools the other three, so it is not an independent replication.";
const MISSING_EVIDENCE = "missing evidence, not a negative finding.";

/* The export contract is checked at the network edge: the real menu, the real definitions and the real
   download routing all run, and only the client that would fetch the file is replaced. */
type DownloadRequest = Readonly<{ url: string | URL; filename: string }>;
const downloads = vi.hoisted(() => ({
  download: vi.fn<(request: DownloadRequest) => Promise<string>>(),
  downloadBlob: vi.fn(),
  cancel: vi.fn(),
  announce: vi.fn(),
}));
vi.mock("@/features/visualizations-next/export/download-client", () => ({
  announceVisualizationExport: (...args: unknown[]) => downloads.announce(...args),
  createExportDownloadClient: () => ({
    download: (request: DownloadRequest) => downloads.download(request),
    downloadBlob: (...args: unknown[]) => downloads.downloadBlob(...args),
    cancel: () => downloads.cancel(),
  }),
}));

/* ---------------------------------------------------------------- fixtures */

const stat = (
  pval: number,
  beta: number | null = 0.1,
  se: number | null = 0.02,
  af: number | null = 0.2,
): StatSpec => ({ pval, beta, se, af, maf: af === null ? null : Math.min(af, 1 - af) });

type CatalogEntry = Readonly<{
  code: string;
  label: string;
  category: string;
  allMega: readonly [p: number, beta: number];
  bangladesh?: readonly [p: number, beta: number];
}>;

/**
 * 14 phenotypes in 6 categories, so the whole toolbar is on. All-mega tests all 14 (threshold 0.05/14 = 3.57e-3);
 * Bangladesh tests 5 (threshold 0.05/5 = 1.0e-2); Pakistan and Sri Lanka supply nothing.
 *
 * Significant somewhere (7): bmi, weight, ldl, t2d, sbp, hba1c in All-mega, and hdl ONLY in Bangladesh
 * (All-mega p = 0.2), which is what "at least one ancestry" means. Strongest p, in order: bmi, weight, ldl,
 * t2d, sbp, hba1c, hdl, asthma, dbp, tg, glucose, height, smoking, crp.
 */
const CATALOG: readonly CatalogEntry[] = [
  { code: "bmi", label: "Body mass index", category: "Anthropometry", allMega: [1e-12, 0.08], bangladesh: [4e-6, 0.09] },
  { code: "weight", label: "Body weight", category: "Anthropometry", allMega: [1e-9, 0.07] },
  { code: "height", label: "Standing height", category: "Anthropometry", allMega: [0.5, -0.31] },
  { code: "ldl", label: "LDL cholesterol", category: "Lipids", allMega: [3e-5, 0.12], bangladesh: [0.02, -0.2] },
  { code: "hdl", label: "HDL cholesterol", category: "Lipids", allMega: [0.2, -0.05], bangladesh: [0.003, -0.45] },
  { code: "tg", label: "Triglycerides", category: "Lipids", allMega: [0.3, 0.02] },
  { code: "hba1c", label: "HbA1c", category: "Clinical chemistry", allMega: [0.001, 0.15] },
  { code: "glucose", label: "Fasting glucose", category: "Clinical chemistry", allMega: [0.4, -0.01] },
  { code: "crp", label: "C-reactive protein", category: "Clinical chemistry", allMega: [0.9, 0.04] },
  { code: "sbp", label: "Systolic blood pressure", category: "Cardiovascular", allMega: [0.0005, 0.5] },
  { code: "dbp", label: "Diastolic blood pressure", category: "Cardiovascular", allMega: [0.1, 0.11] },
  { code: "t2d", label: "Type 2 diabetes", category: "Disease", allMega: [0.0001, 0.25], bangladesh: [0.5, 0.3] },
  { code: "asthma", label: "Asthma", category: "Disease", allMega: [0.7, 0.03], bangladesh: [0.04, 0.06] },
  { code: "smoking", label: "Ever smoked", category: "Lifestyle", allMega: [0.6, -0.22] },
];

function catalogRows(): PhewasTraitRow[] {
  return CATALOG.map(({ code, label, category, allMega, bangladesh }) =>
    makeRow(code, category, {
      "all-mega": stat(allMega[0], allMega[1]),
      ...(bangladesh ? { bangladesh: stat(bangladesh[0], bangladesh[1]) } : {}),
    }, label));
}

const pad = (value: number) => String(value).padStart(2, "0");

/** `count` phenotypes with one All-mega result each, none significant, over `categories` categories. */
function bulkRows(count: number, categories = 1): PhewasTraitRow[] {
  return Array.from({ length: count }, (_, i) =>
    makeRow(`b${pad(i)}`, `Category ${i % categories}`, { "all-mega": stat(0.5) }, `Bulk ${pad(i)}`));
}

/**
 * Rank equals position, so which page a phenotype is on follows from arithmetic. Two categories. The first 40
 * pass All-mega's threshold (p = (i + 1) / 100000, below 0.05 / 60 = 8.33e-4); the rest do not (p = 0.001 + i / 1000).
 */
function pagedRows(count = 60): PhewasTraitRow[] {
  return Array.from({ length: count }, (_, i) =>
    makeRow(
      `t${pad(i)}`,
      i % 2 === 0 ? "Even" : "Odd",
      { "all-mega": stat(i < 40 ? (i + 1) / 100000 : 0.001 + i / 1000) },
      `Trait ${pad(i)}`,
    ));
}

/**
 * Two phenotypes sharing the word "rank" whose two orderings disagree. All-mega tests 7 phenotypes
 * (threshold 7.14e-3), so "Rank A" (0.009) is the stronger p but does NOT pass; Sri Lanka tests 1 (threshold
 * 0.05), so "Rank B" (0.03) is the weaker p and DOES pass.
 */
function rankingRows(): PhewasTraitRow[] {
  return [
    makeRow("rank_a", "Finder", { "all-mega": stat(0.009) }, "Rank A"),
    makeRow("rank_b", "Finder", { srilanka: stat(0.03) }, "Rank B"),
    ...Array.from({ length: 6 }, (_, i) => makeRow(`filler_${i}`, "Other", { "all-mega": stat(0.5) }, `Filler ${i}`)),
  ];
}

/* ------------------------------------------------------------------ helpers */

function mount(rows: PhewasTraitRow[] = smallRows(), requested: PhewasRequestedState = {}) {
  return render(
    <VariantExplorer
      payload={encodeVariantPayload(rows, SAMPLE_ANCESTRIES)}
      variantId={VARIANT_ID}
      release={RELEASE}
      requested={requested}
    />,
  );
}

const table = () => screen.getByRole("table", { name: "Association results" });
const cardList = () => screen.getByRole("list", { name: "Association results" });
const inspector = () => screen.getByRole("complementary", { name: "Selected phenotype" });
const allRows = () => within(table()).getAllByRole("row");
const headerRow = () => allRows()[0];
const dataRows = () => allRows().slice(HEADER_ROWS);
const rowLabel = (row: HTMLElement) => within(row).getByRole("button").textContent;
const rowLabels = () => dataRows().map(rowLabel);
const rowFor = (label: string) => dataRows().find((row) => rowLabel(row) === label)!;
/** The phenotype cell, then one cell per ancestry in column order. */
const cellsOf = (row: HTMLElement) => within(row).getAllByRole("cell");
const summaryRow = (name: string) =>
  allRows().slice(1, HEADER_ROWS).find((row) => within(row).getByRole("rowheader").textContent === name)!;
const summaryCells = (name: string) => within(summaryRow(name)).getAllByRole("cell");
const columnHeader = (name: RegExp) => within(headerRow()).getByRole("columnheader", { name });
const cards = () => within(cardList()).queryAllByRole("listitem");
const cardLabels = () => cards().map((item) => within(item).getByRole("button").firstElementChild!.textContent);
const cardFor = (label: string) => cards().find((item) => within(item).getByRole("button").firstElementChild!.textContent === label)!;
const heading3 = () => within(inspector()).getByRole("heading", { level: 3 }).textContent;
const searchBox = () => screen.getByRole("searchbox", { name: "Search phenotypes" });
const sortSelect = () => screen.getByRole("combobox", { name: "Sort results" });
const significantToggle = () => screen.getByRole("button", { name: /Significant only/ });
const categorySelect = () => screen.getByRole("combobox", { name: "Category" });
const pagerText = () => screen.queryByText(/^Rows \d/);
/** A presence check that says which way it failed, unlike `expect(element !== null).toBe(shown)`. */
const expectShown = (element: HTMLElement | null, shown: boolean) => {
  if (shown) expect(element).toBeInTheDocument();
  else expect(element).not.toBeInTheDocument();
};
/** The click-away layer behind the sheet: an aria-hidden block placed beside the page, with no role or name to find it by. */
const backdrop = () => document.querySelector<HTMLElement>("body > div > div[aria-hidden='true']");
/** What a screen reader says for a p-value; the visible m x 10^n sits next to it, aria-hidden. */
const spoken = (scope: HTMLElement) => within(scope).getByText(/ to the power of /).textContent;
const search = () => new URLSearchParams(window.location.search);

beforeEach(() => {
  window.history.replaceState(null, "", VARIANT_PATH);
  downloads.download.mockResolvedValue("downloaded");
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

/* ------------------------------------------------------------- evidence card */

describe("the evidence card", () => {
  it("states how many phenotypes pass in at least one ancestry, as the heading of its own region", () => {
    mount();
    // 7 results pass across the four ancestries, but only 4 phenotypes do: a phenotype counts once.
    const heading = screen.getByRole("heading", { level: 2, name: "4 of 6 phenotypes are significant in at least one ancestry" });
    expect(heading).toHaveAttribute("id", "evidence-heading");
    expect(screen.getByText("Evidence")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: heading.textContent ?? "" })).toContainElement(heading);
    expect(screen.queryByText(/^Closest:/)).not.toBeInTheDocument();
  });

  it("uses the singular for one phenotype", () => {
    mount([makeRow("only", "Cat", { "all-mega": stat(1e-9) }, "Only trait")]);
    expect(screen.getByRole("heading", { level: 2, name: "1 of 1 phenotype is significant in at least one ancestry" })).toBeInTheDocument();
  });

  it("states the Bonferroni rule, and that All-mega is not an independent replication", () => {
    mount();
    expect(screen.getByText(RULE)).toBeInTheDocument();
  });

  it("names the nearest miss when nothing passes, with the threshold of the ancestry it is nearest in", () => {
    // All-mega tests 3 phenotypes (threshold 1.67e-2), Bangladesh tests 2 (2.50e-2). Alpha's best result is
    // Bangladesh's 0.03, which misses; quoting All-mega's threshold beside it would be wrong.
    mount([
      makeRow("a", "Cat", { "all-mega": stat(0.2), bangladesh: stat(0.03) }, "Alpha trait"),
      makeRow("b", "Cat", { "all-mega": stat(0.5), bangladesh: stat(0.9) }, "Beta trait"),
      makeRow("c", "Cat", { "all-mega": stat(0.9) }, "Gamma trait"),
    ]);
    expect(screen.getByRole("heading", { level: 2, name: "No phenotype passes its ancestry’s threshold" })).toBeInTheDocument();
    const closest = screen.getByText("Alpha trait", { selector: "b" }).parentElement!;
    expect(closest).toHaveTextContent(/^Closest: Alpha trait in Bangladesh, p = /);
    expect(within(closest).getAllByText(/ to the power of /).map((node) => node.textContent)).toEqual([
      "3.00 times 10 to the power of minus 2",
      "2.50 times 10 to the power of minus 2",
    ]);
  });

  it("names the nearest miss by strength, not simply the first phenotype in the table's plot order", () => {
    mount([
      makeRow("far", "A category", { "all-mega": stat(0.9) }, "Far trait"),
      makeRow("near", "B category", { "all-mega": stat(0.04) }, "Near trait"), // threshold 0.05 / 2 = 0.025: a miss, but the closest
    ]);
    const closest = screen.getByText("Near trait", { selector: "b" }).parentElement!;
    expect(closest).toHaveTextContent(/^Closest: Near trait in All-mega, p = /);
    expect(screen.queryByText("Far trait", { selector: "b" })).not.toBeInTheDocument();
  });

  it.each([
    [
      "one ancestry",
      [makeRow("p", "Cat", { "all-mega": stat(0.2), bangladesh: stat(0.3), srilanka: stat(0.4) })],
      `Pakistan has no results for this variant: ${MISSING_EVIDENCE}`,
    ],
    [
      "two ancestries",
      singleAncestryRows(),
      `All-mega and Sri Lanka have no results for this variant: ${MISSING_EVIDENCE}`,
    ],
    [
      "three ancestries",
      [makeRow("solo", "Cat", { "all-mega": stat(0.2) })],
      `Bangladesh, Pakistan and Sri Lanka have no results for this variant: ${MISSING_EVIDENCE}`,
    ],
  ])("calls an ancestry with no results missing evidence, not a negative finding (%s absent)", (_name, rows, sentence) => {
    mount(rows);
    expect(screen.getByText(sentence)).toBeInTheDocument();
  });

  it("says nothing about missing ancestries when all four supplied results", () => {
    mount();
    expect(screen.queryByText(/no results for this variant/)).not.toBeInTheDocument();
  });
});

/* ------------------------------------------------------------------- export */

describe("the export menu", () => {
  const exportButton = () => screen.getByRole("button", { name: "Export" });
  const items = () => within(screen.getByRole("menu", { name: "Export" })).getAllByRole("menuitem");

  it("offers the three results files, and says what they hold and which of them records the release and thresholds", async () => {
    const user = userEvent.setup();
    mount();
    expect(exportButton()).toHaveAttribute("aria-haspopup", "menu");
    expect(exportButton()).toHaveAttribute("aria-expanded", "false");
    await user.click(exportButton());
    expect(exportButton()).toHaveAttribute("aria-expanded", "true");
    expect(items().map((item) => item.textContent)).toEqual(["Results · CSV", "Results · TSV", "Results · JSON + metadata"]);
    // The design says all three record the release and thresholds; a CSV or TSV has only the release, in a column, and no threshold.
    expect(screen.getByText("Files hold every phenotype, whatever the search and filters. The JSON file also records the release and each ancestry\u2019s threshold.")).toBeInTheDocument();
  });

  it("follows the menu keyboard model: first item focused, arrows wrap, Home and End jump, Escape hands focus back", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(exportButton());
    expect(items()[0]).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(items()[1]).toHaveFocus();
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(items()[0]).toHaveFocus(); // wrapped past the last item
    await user.keyboard("{ArrowUp}");
    expect(items()[2]).toHaveFocus(); // and back past the first
    await user.keyboard("{Home}");
    expect(items()[0]).toHaveFocus();
    await user.keyboard("{End}");
    expect(items()[2]).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(exportButton()).toHaveFocus();
  });

  it("closes on Tab and on a click outside it", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(exportButton());
    await user.tab();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    await user.click(exportButton());
    expect(screen.getByRole("menu")).toBeInTheDocument();
    await user.click(document.body);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("closes with Escape while the details sheet is open, leaving focus on the Export button and the selection alone", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(rowFor("LDL cholesterol"));
    await user.click(exportButton());
    expect(inspector()).toHaveAttribute("data-open", "true");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(exportButton()).toHaveFocus();
    expect(heading3()).toBe("LDL cholesterol");
  });

  async function exportVia(label: string) {
    const user = userEvent.setup();
    await user.click(exportButton());
    await user.click(screen.getByRole("menuitem", { name: label }));
    await waitFor(() => expect(downloads.download).toHaveBeenCalledTimes(1));
    const [request] = downloads.download.mock.calls[0];
    return { url: new URL(String(request.url), "http://localhost:3000"), filename: request.filename };
  }

  it.each([
    ["Results · CSV", "csv"],
    ["Results · TSV", "tsv"],
    ["Results · JSON + metadata", "json"],
  ])("asks for the whole variant across every ancestry when %s is chosen: no ancestry, no mode, no focus", async (label, format) => {
    mount();
    const { url, filename } = await exportVia(label);
    expect(url.pathname).toBe(EXPORT_PATH);
    // toEqual on every parameter: an `ancestry`, a `mode` or a `focus` appearing here would make the file about less than the variant.
    expect(Object.fromEntries(url.searchParams)).toEqual({
      format,
      scope: "exact_eligible_rows",
      release: "rel-test-1",
      variant: VARIANT_ID,
    });
    expect(filename).toBe(`16-53767042-T-C-phewas-all.${format}`);
  });

  it("asks for the same file whatever is selected or filtered, as the menu note promises", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    await user.click(rowFor("Fasting glucose"));
    await user.type(searchBox(), "chol");
    await user.click(significantToggle());
    await user.selectOptions(categorySelect(), "Lipids");
    expect(search().get("focus")).toBe("glucose");
    const { url } = await exportVia("Results · TSV");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      format: "tsv",
      scope: "exact_eligible_rows",
      release: "rel-test-1",
      variant: VARIANT_ID,
    });
  });

  it("is absent when exports are switched off, and the rest of the card is unaffected", () => {
    render(
      <ExportsEnabledProvider enabled={false}>
        <VariantExplorer payload={encodeVariantPayload(smallRows(), SAMPLE_ANCESTRIES)} variantId={VARIANT_ID} release={RELEASE} requested={{}} />
      </ExportsEnabledProvider>,
    );
    expect(screen.queryByRole("button", { name: "Export" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: /significant in at least one ancestry/ })).toBeInTheDocument();
    expect(table()).toBeInTheDocument();
  });
});

/* ------------------------------------------------------------------ toolbar */

describe("the toolbar", () => {
  it.each([1, 6, 12, 13, 14])("with %i phenotypes the search box is there", (count) => {
    mount(bulkRows(count, 3));
    expect(searchBox()).toBeInTheDocument();
  });

  it.each([
    [6, "absent"],
    [12, "absent"],
    [13, "present"],
    [14, "present"],
  ])("with %i phenotypes the sort, significant-only and category controls are %s", (count, presence) => {
    const shown = presence === "present";
    mount(bulkRows(count, 3));
    expectShown(screen.queryByRole("combobox", { name: "Sort results" }), shown);
    expectShown(screen.queryByRole("button", { name: /Significant only/ }), shown);
    expectShown(screen.queryByRole("combobox", { name: "Category" }), shown);
  });

  it("has no category select when every phenotype is in one category", () => {
    mount(bulkRows(13, 1));
    expect(searchBox()).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Category" })).not.toBeInTheDocument();
  });

  it("lists the categories with how many phenotypes each holds", () => {
    mount(catalogRows());
    expect(within(categorySelect()).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "All categories",
      "Anthropometry (3)",
      "Cardiovascular (2)",
      "Clinical chemistry (3)",
      "Disease (2)",
      "Lifestyle (1)",
      "Lipids (3)",
    ]);
  });

  it("lists phenotypes with no category last, as 'Uncategorized', and can filter to them", async () => {
    const user = userEvent.setup();
    mount([...bulkRows(13, 2), makeRow("loose", null, { "all-mega": stat(0.5) }, "Loose trait")]);
    const options = within(categorySelect()).getAllByRole("option").map((option) => option.textContent);
    expect(options).toEqual(["All categories", "Category 0 (7)", "Category 1 (6)", "Uncategorized (1)"]);
    await user.selectOptions(categorySelect(), "Uncategorized");
    expect(rowLabels()).toEqual(["Loose trait"]);
    expect(within(rowFor("Loose trait")).getByText("Uncategorized")).toBeInTheDocument();
  });

  it("offers a sort by p-value only for ancestries that have results", () => {
    mount(catalogRows()); // All-mega and Bangladesh supply results; Pakistan and Sri Lanka supply none
    expect(within(sortSelect()).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Strongest in any ancestry",
      "p-value in All-mega",
      "p-value in Bangladesh",
      "Largest effect",
      "Name A-Z",
    ]);
    expect(sortSelect()).toHaveDisplayValue("Strongest in any ancestry");
  });

  it("counts the phenotypes that pass in any ancestry on the significant-only switch, whatever else is filtered", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    expect(within(significantToggle()).getByText("7")).toBeInTheDocument();
    await user.selectOptions(categorySelect(), "Lifestyle");
    expect(within(significantToggle()).getByText("7")).toBeInTheDocument();
  });
});

/* -------------------------------------------------------- search and filters */

describe("searching and filtering", () => {
  it("lists every phenotype, strongest result in any ancestry first, with no filter line", () => {
    mount(catalogRows());
    expect(rowLabels()).toEqual([
      "Body mass index", "Body weight", "LDL cholesterol", "Type 2 diabetes", "Systolic blood pressure", "HbA1c",
      "HDL cholesterol", "Asthma", "Diastolic blood pressure", "Triglycerides", "Fasting glucose", "Standing height",
      "Ever smoked", "C-reactive protein",
    ]);
    expect(screen.queryByText(/^Filtered by/)).not.toBeInTheDocument();
  });

  it("searches a table too short for the other controls, in the table and in the narrow-screen list, and clears the same way", async () => {
    const user = userEvent.setup();
    mount(); // smallRows(): six phenotypes, so the search box is the only control above the table
    expect(rowLabels()).toHaveLength(6);
    await user.type(searchBox(), "body");
    expect(rowLabels()).toEqual(["Body mass index", "Body weight"]);
    expect(cardLabels()).toEqual(["Body mass index", "Body weight"]);
    expect(screen.getByText("Filtered by “body”")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear all filters" }));
    expect(searchBox()).toHaveValue("");
    expect(screen.queryByText(/^Filtered by/)).not.toBeInTheDocument();
    expect(rowLabels()).toHaveLength(6);
    expect(cardLabels()).toHaveLength(6);
  });

  it("searches the label, whatever the case", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    await user.type(searchBox(), "CHOLESTEROL");
    expect(rowLabels()).toEqual(["LDL cholesterol", "HDL cholesterol"]);
  });

  it("searches the code, which the label does not contain", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    await user.type(searchBox(), "t2d");
    expect(rowLabels()).toEqual(["Type 2 diabetes"]);
  });

  it("searches the category, which neither the label nor the code contains", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    await user.type(searchBox(), "lifestyle");
    expect(rowLabels()).toEqual(["Ever smoked"]);
  });

  it("requires every word typed, wherever each is found, and ignores spaces around them", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    // "cholesterol" is in two labels and "lipids" is the category of three phenotypes: only the two with both match.
    // Triglycerides is a Lipids phenotype with no "cholesterol", so it is left out only if every word is required.
    await user.type(searchBox(), "  cholesterol lipids  ");
    expect(rowLabels()).toEqual(["LDL cholesterol", "HDL cholesterol"]);
    await user.clear(searchBox());
    await user.type(searchBox(), "blood lipids"); // no phenotype has both
    expect(rowLabels()).toEqual([]);
    expect(screen.getByText("No phenotypes match these filters.")).toBeInTheDocument();
  });

  it("keeps only phenotypes that pass in at least one ancestry when significant-only is on", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    expect(significantToggle()).toHaveAttribute("aria-pressed", "false");
    await user.click(significantToggle());
    expect(significantToggle()).toHaveAttribute("aria-pressed", "true");
    // HDL cholesterol passes only in Bangladesh (All-mega p = 0.2 does not); it is still significant somewhere.
    expect(rowLabels()).toEqual([
      "Body mass index", "Body weight", "LDL cholesterol", "Type 2 diabetes", "Systolic blood pressure", "HbA1c", "HDL cholesterol",
    ]);
    await user.click(significantToggle());
    expect(rowLabels()).toHaveLength(14);
  });

  it("filters by category from the select", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    await user.selectOptions(categorySelect(), "Lipids");
    expect(rowLabels()).toEqual(["LDL cholesterol", "HDL cholesterol", "Triglycerides"]);
    await user.selectOptions(categorySelect(), "");
    expect(rowLabels()).toHaveLength(14);
  });

  it("says which filters are on, and clears all of them at once", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    await user.selectOptions(categorySelect(), "Lipids");
    await user.type(searchBox(), "chol");
    await user.click(significantToggle());
    expect(screen.getByText("Filtered by 1 category · “chol” · significant only")).toBeInTheDocument();
    expect(rowLabels()).toEqual(["LDL cholesterol", "HDL cholesterol"]);
    await user.click(screen.getByRole("button", { name: "Clear all filters" }));
    expect(screen.queryByText(/^Filtered by/)).not.toBeInTheDocument();
    expect(rowLabels()).toHaveLength(14);
    expect(searchBox()).toHaveValue("");
    expect(categorySelect()).toHaveDisplayValue("All categories");
    expect(significantToggle()).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps the sort when the filters are cleared: the order is how the reader reads, not a filter", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    await user.selectOptions(sortSelect(), "Name A-Z");
    await user.type(searchBox(), "chol");
    await user.click(screen.getByRole("button", { name: "Clear all filters" }));
    expect(sortSelect()).toHaveDisplayValue("Name A-Z");
    expect(rowLabels()[0]).toBe("Asthma");
    expect(rowLabels()).toHaveLength(14);
  });

  it("explains an empty result, offers the way out in two places, and shows no rows in either layout", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    await user.type(searchBox(), "zzzz");
    expect(screen.getByText("No phenotypes match these filters.")).toBeInTheDocument();
    expect(dataRows()).toHaveLength(0);
    expect(cards()).toHaveLength(0);
    expect(pagerText()).not.toBeInTheDocument();
    const clear = screen.getAllByRole("button", { name: "Clear all filters" });
    expect(clear).toHaveLength(2); // the filter line and the empty state
    await user.click(clear[1]);
    expect(rowLabels()).toHaveLength(14);
    expect(screen.queryByText("No phenotypes match these filters.")).not.toBeInTheDocument();
  });

  it("leaves the inspector on the selected phenotype when the filters hide its row", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    await user.click(rowFor("Fasting glucose"));
    await user.type(searchBox(), "cholesterol");
    expect(rowLabels()).not.toContain("Fasting glucose");
    expect(heading3()).toBe("Fasting glucose");
    expect(search().get("focus")).toBe("glucose");
  });
});

/* ------------------------------------------------------------------ sorting */

describe("sorting", () => {
  it("puts the strongest result in any ancestry first by default, with no column marked as the sort", () => {
    mount();
    expect(rowLabels()).toEqual(["Body mass index", "Body weight", "hdl", "HbA1c", "mystery", "LDL cholesterol"]);
    for (const header of within(headerRow()).getAllByRole("columnheader")) {
      expect(header).not.toHaveAttribute("aria-sort");
    }
  });

  it("sorts by an ancestry from its column header, with phenotypes it has no result for last", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(within(columnHeader(/^Bangladesh/)).getByRole("button"));
    // Bangladesh p-values: bmi 4e-6, weight 3e-3, hba1c 0.4, hdl 0.6. LDL and mystery have none: plot order, last.
    expect(rowLabels()).toEqual(["Body mass index", "Body weight", "HbA1c", "hdl", "LDL cholesterol", "mystery"]);
    expect(columnHeader(/^Bangladesh/)).toHaveAttribute("aria-sort", "ascending");
    expect(columnHeader(/^All-mega/)).not.toHaveAttribute("aria-sort");
    expect(columnHeader(/^Pakistan/)).not.toHaveAttribute("aria-sort");
    expect(columnHeader(/^Sri Lanka/)).not.toHaveAttribute("aria-sort");
  });

  it("puts the strongest-anywhere order back when the sorted column is pressed again", async () => {
    const user = userEvent.setup();
    mount();
    const header = () => within(columnHeader(/^Bangladesh/)).getByRole("button");
    await user.click(header());
    await user.click(header());
    expect(rowLabels()).toEqual(["Body mass index", "Body weight", "hdl", "HbA1c", "mystery", "LDL cholesterol"]);
    expect(columnHeader(/^Bangladesh/)).not.toHaveAttribute("aria-sort");
  });

  it("moves the sort from one ancestry to another", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(within(columnHeader(/^Bangladesh/)).getByRole("button"));
    await user.click(within(columnHeader(/^Sri Lanka/)).getByRole("button"));
    // Only HbA1c has a Sri Lanka result.
    expect(rowLabels()).toEqual(["HbA1c", "Body mass index", "Body weight", "hdl", "LDL cholesterol", "mystery"]);
    expect(columnHeader(/^Sri Lanka/)).toHaveAttribute("aria-sort", "ascending");
    expect(columnHeader(/^Bangladesh/)).not.toHaveAttribute("aria-sort");
  });

  it("keeps the sort select and the column headers in step, both ways", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    await user.selectOptions(sortSelect(), "p-value in Bangladesh");
    expect(columnHeader(/^Bangladesh/)).toHaveAttribute("aria-sort", "ascending");
    expect(rowLabels().slice(0, 5)).toEqual(["Body mass index", "HDL cholesterol", "LDL cholesterol", "Asthma", "Type 2 diabetes"]);
    await user.click(within(columnHeader(/^All-mega/)).getByRole("button"));
    expect(sortSelect()).toHaveDisplayValue("p-value in All-mega");
    expect(columnHeader(/^Bangladesh/)).not.toHaveAttribute("aria-sort");
    expect(rowLabels().slice(0, 7)).toEqual([
      "Body mass index", "Body weight", "LDL cholesterol", "Type 2 diabetes", "Systolic blood pressure", "HbA1c", "Diastolic blood pressure",
    ]);
    await user.click(within(columnHeader(/^All-mega/)).getByRole("button"));
    expect(sortSelect()).toHaveDisplayValue("Strongest in any ancestry");
  });

  it("sorts by the largest effect in any ancestry, ignoring the sign", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    await user.selectOptions(sortSelect(), "Largest effect");
    // |beta|: sbp .5, hdl .45 (Bangladesh), height .31, t2d .30 (Bangladesh), smoking .22, ldl .20 (Bangladesh), hba1c .15 ...
    expect(rowLabels().slice(0, 7)).toEqual([
      "Systolic blood pressure", "HDL cholesterol", "Standing height", "Type 2 diabetes", "Ever smoked", "LDL cholesterol", "HbA1c",
    ]);
    expect(rowLabels().at(-1)).toBe("Fasting glucose");
  });

  it("sorts by name A to Z", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    await user.selectOptions(sortSelect(), "Name A-Z");
    expect(rowLabels()).toEqual([
      "Asthma", "Body mass index", "Body weight", "C-reactive protein", "Diastolic blood pressure", "Ever smoked", "Fasting glucose",
      "HbA1c", "HDL cholesterol", "LDL cholesterol", "Standing height", "Systolic blood pressure", "Triglycerides", "Type 2 diabetes",
    ]);
  });

  it("orders numbers inside names as numbers, not as text", async () => {
    const user = userEvent.setup();
    mount(Array.from({ length: 13 }, (_, i) => makeRow(`n${i}`, "Cat", { "all-mega": stat(0.5 - i / 100) }, `Phenotype ${13 - i}`)));
    await user.selectOptions(sortSelect(), "Name A-Z");
    expect(rowLabels()).toEqual(Array.from({ length: 13 }, (_, i) => `Phenotype ${i + 1}`));
  });

  it("has no header button, and so no sort, for an ancestry that supplied nothing", () => {
    mount(singleAncestryRows());
    expect(within(columnHeader(/^All-mega/)).queryByRole("button")).not.toBeInTheDocument();
    expect(within(columnHeader(/^Bangladesh/)).getByRole("button")).toBeInTheDocument();
    expect(within(columnHeader(/^Pakistan/)).getByRole("button")).toBeInTheDocument();
    expect(within(columnHeader(/^Sri Lanka/)).queryByRole("button")).not.toBeInTheDocument();
  });

  it("orders the narrow-screen list the same way as the matrix", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    expect(cardLabels()).toEqual(rowLabels());
    await user.selectOptions(sortSelect(), "Name A-Z");
    expect(cardLabels()).toEqual(rowLabels());
    expect(cardLabels()[0]).toBe("Asthma");
  });
});

/* ------------------------------------------------------------------- paging */

describe("paging", () => {
  const button = (name: string) => screen.getByRole("button", { name });

  it.each([
    [25, "absent"],
    [26, "present"],
  ])("with %i matches the pager is %s", (count, presence) => {
    const shown = presence === "present";
    mount(pagedRows(count));
    expectShown(pagerText(), shown);
    expectShown(screen.queryByRole("combobox", { name: "Rows per page" }), shown);
  });

  it("shows 25 rows a page, with the range, the page count and only the buttons that apply", async () => {
    const user = userEvent.setup();
    mount(pagedRows());
    expect(dataRows()).toHaveLength(25);
    expect(rowLabels()[0]).toBe("Trait 00");
    expect(rowLabels()[24]).toBe("Trait 24");
    expect(pagerText()).toHaveTextContent("Rows 1-25 of 60");
    expect(screen.getByText("1 / 3")).toBeInTheDocument();
    expect(button("First")).toBeDisabled();
    expect(button("Previous page")).toBeDisabled();
    expect(button("Next page")).toBeEnabled();
    expect(button("Last")).toBeEnabled();

    await user.click(button("Next page"));
    expect(pagerText()).toHaveTextContent("Rows 26-50 of 60");
    expect(screen.getByText("2 / 3")).toBeInTheDocument();
    expect(rowLabels()[0]).toBe("Trait 25");
    expect(rowLabels()[24]).toBe("Trait 49");
    for (const name of ["First", "Previous page", "Next page", "Last"]) expect(button(name)).toBeEnabled();

    await user.click(button("Last"));
    expect(pagerText()).toHaveTextContent("Rows 51-60 of 60");
    expect(screen.getByText("3 / 3")).toBeInTheDocument();
    expect(dataRows()).toHaveLength(10);
    expect(button("Next page")).toBeDisabled();
    expect(button("Last")).toBeDisabled();

    await user.click(button("Previous page"));
    expect(pagerText()).toHaveTextContent("Rows 26-50 of 60");
    await user.click(button("First"));
    expect(pagerText()).toHaveTextContent("Rows 1-25 of 60");
  });

  it("changes the page size to 50 or 100, and starts again from the first page", async () => {
    const user = userEvent.setup();
    mount(pagedRows());
    const size = screen.getByRole("combobox", { name: "Rows per page" });
    expect(within(size).getAllByRole("option").map((option) => option.textContent)).toEqual(["25", "50", "100"]);
    await user.click(button("Last"));
    await user.selectOptions(size, "50");
    expect(pagerText()).toHaveTextContent("Rows 1-50 of 60");
    expect(screen.getByText("1 / 2")).toBeInTheDocument();
    expect(dataRows()).toHaveLength(50);
    await user.selectOptions(size, "100");
    expect(pagerText()).toHaveTextContent("Rows 1-60 of 60");
    expect(screen.getByText("1 / 1")).toBeInTheDocument();
    expect(button("Next page")).toBeDisabled();
    expect(button("Last")).toBeDisabled();
  });

  it("goes back to the first page whenever the search, a filter or the sort changes", async () => {
    const user = userEvent.setup();
    mount(pagedRows());
    const onLastPage = async () => {
      await user.click(button("Last"));
      expect(pagerText()).toHaveTextContent("Rows 51-60 of 60");
    };

    await onLastPage();
    await user.type(searchBox(), "trait");
    expect(pagerText()).toHaveTextContent("Rows 1-25 of 60");
    await user.clear(searchBox());

    await onLastPage();
    await user.click(significantToggle());
    expect(pagerText()).toHaveTextContent("Rows 1-25 of 40");
    await user.click(significantToggle());

    await onLastPage();
    await user.selectOptions(categorySelect(), "Even");
    expect(pagerText()).toHaveTextContent("Rows 1-25 of 30");
    await user.selectOptions(categorySelect(), "");

    await onLastPage();
    await user.selectOptions(sortSelect(), "Name A-Z");
    expect(pagerText()).toHaveTextContent("Rows 1-25 of 60");

    await onLastPage();
    await user.click(within(columnHeader(/^All-mega/)).getByRole("button"));
    expect(pagerText()).toHaveTextContent("Rows 1-25 of 60");
  });

  it("pages by the filtered list, and drops the pager when the filters leave a single page", async () => {
    const user = userEvent.setup();
    mount(pagedRows());
    await user.selectOptions(categorySelect(), "Odd");
    expect(pagerText()).toHaveTextContent("Rows 1-25 of 30");
    expect(screen.getByText("1 / 2")).toBeInTheDocument();
    await user.type(searchBox(), "t05");
    expect(rowLabels()).toEqual(["Trait 05"]);
    expect(pagerText()).not.toBeInTheDocument();
  });

  it("keeps the narrow-screen list on the same page as the matrix", async () => {
    const user = userEvent.setup();
    mount(pagedRows());
    await user.click(button("Next page"));
    expect(cards()).toHaveLength(25);
    expect(cardLabels()).toEqual(rowLabels());
    expect(cardLabels()[0]).toBe("Trait 25");
  });
});

/* ------------------------------------------------------------------- matrix */

describe("the matrix", () => {
  it("has a column for the phenotype and one per ancestry, with the pooled badge on All-mega only", () => {
    mount();
    const headers = within(headerRow()).getAllByRole("columnheader");
    expect(headers.map((header) => header.textContent)).toEqual(["Phenotype", "All-megapooled", "Bangladesh", "Pakistan", "Sri Lanka"]);
    const badge = within(headerRow()).getByText("pooled");
    expect(badge).toHaveAttribute("title", "Pools Bangladesh, Pakistan and Sri Lanka");
    expect(headers[1]).toContainElement(badge);
  });

  it("keeps a column for an ancestry that supplied nothing, so the columns never move", () => {
    mount(singleAncestryRows());
    expect(within(headerRow()).getAllByRole("columnheader").map((header) => header.textContent)).toEqual(
      ["Phenotype", "All-megapooled", "Bangladesh", "Pakistan", "Sri Lanka"],
    );
  });

  it("says how many phenotypes pass in each ancestry, out of how many it tested, and 'No results' where it supplied none", () => {
    const first = mount();
    expect(summaryCells("Significant").map((cell) => cell.textContent)).toEqual(["4 of 6", "2 of 4", "1 of 1", "0 of 1"]);
    first.unmount();
    mount(singleAncestryRows());
    expect(summaryCells("Significant").map((cell) => cell.textContent)).toEqual(["No results", "1 of 1", "0 of 1", "No results"]);
  });

  it("shows the mean allele frequency the source supplied, and a dash where it supplied none", () => {
    mount([
      makeRow("m1", "Cat", { "all-mega": stat(0.2, 0.1, 0.02, 0.1), bangladesh: stat(0.3, 0.1, 0.02, null) }),
      makeRow("m2", "Cat", { "all-mega": stat(0.3, 0.1, 0.02, 0.3) }),
    ]);
    // All-mega: (0.1 + 0.3) / 2. Bangladesh has results but supplied no frequency. Pakistan and Sri Lanka have no column of data.
    expect(summaryCells("AF").map((cell) => cell.textContent)).toEqual(["0.200", "—", "—", "—"]);
  });

  it("shows the allele frequency itself, not its minor-allele fold, when the alternate allele is the common one", () => {
    mount([
      makeRow("c1", "Cat", { "all-mega": stat(0.2, 0.1, 0.02, 0.9) }),
      makeRow("c2", "Cat", { "all-mega": stat(0.3, 0.1, 0.02, 0.7) }),
    ]);
    // (0.9 + 0.7) / 2. Folded to the minor allele first, the same two rows would read (0.1 + 0.3) / 2 = 0.200.
    expect(summaryCells("AF")[0].textContent).toBe("0.800");
  });

  it("never shows a rare frequency as 0.000", () => {
    mount([makeRow("rare", "Cat", { "all-mega": stat(1e-9, 0.1, 0.02, 0.0004) }, "Rare variant trait")]);
    expect(summaryCells("AF")[0]).toHaveTextContent("4.0e−4");
    expect(within(inspector()).getByText("Alt AF")).toBeInTheDocument();
    expect(within(inspector()).getByText("4.0e−4")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("0.000");
  });

  it("shows the p-value, then β, in every cell that has a result", () => {
    mount();
    const [, allMega, bangladesh, pakistan] = cellsOf(rowFor("Body mass index"));
    expect(spoken(allMega)).toBe("1.00 times 10 to the power of minus 12");
    expect(within(allMega).getByText("+0.0800")).toBeInTheDocument();
    expect(spoken(bangladesh)).toBe("4.00 times 10 to the power of minus 6");
    expect(within(bangladesh).getByText("+0.0900")).toBeInTheDocument();
    expect(spoken(pakistan)).toBe("2.00 times 10 to the power of minus 2");
    expect(within(pakistan).getByText("+0.0500")).toBeInTheDocument();
    const p = within(allMega).getByText(/ to the power of /);
    expect(p.compareDocumentPosition(within(allMega).getByText("β")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("writes a negative β with a true minus sign, not a hyphen", () => {
    mount();
    const [, allMega] = cellsOf(rowFor("HbA1c"));
    expect(within(allMega).getByText("−0.0200")).toBeInTheDocument();
    expect(within(allMega).queryByText("-0.0200")).not.toBeInTheDocument();
  });

  it("shows a dash for a missing β rather than NaN", () => {
    mount();
    const [, allMega] = cellsOf(rowFor("mystery")); // a p-value with no estimate
    expect(spoken(allMega)).toBe("7.00 times 10 to the power of minus 2");
    expect(allMega.textContent).toMatch(/β—$/);
  });

  it("makes a significant result distinguishable without colour: its p-value is bold, a miss is not", () => {
    mount();
    const [, allMega, bangladesh] = cellsOf(rowFor("HbA1c")); // All-mega 0.004 passes 0.05/6; Bangladesh 0.4 does not
    expect(allMega.querySelector(".font-bold")).not.toBeNull();
    expect(bangladesh.querySelector(".font-bold")).toBeNull();
  });

  it("shows a dash, with a spoken alternative, where an ancestry that has results has none for the phenotype", () => {
    mount();
    const [, , , pakistan] = cellsOf(rowFor("Body weight")); // Pakistan tested bmi only
    expect(pakistan).toHaveTextContent("No result supplied for Pakistan");
    expect(within(pakistan).getByText("—")).toHaveAttribute("title", "No result supplied for Pakistan");
    expect(pakistan.style.backgroundImage).toBe("");
  });

  it("hatches, and describes in words, an ancestry that supplied nothing at all", () => {
    mount(singleAncestryRows());
    const [, allMega, , pakistan, sriLanka] = cellsOf(rowFor("a"));
    for (const [cell, name] of [[allMega, "All-mega"], [sriLanka, "Sri Lanka"]] as const) {
      expect(cell).toHaveTextContent(`No result supplied for ${name}`);
      expect(cell.style.backgroundImage).toContain("repeating-linear-gradient");
      expect(within(cell).queryByText("—")).not.toBeInTheDocument(); // hatching is not a dash
    }
    // Pakistan did supply results (for "b"), so for "a" it is a dash and not hatched.
    expect(within(pakistan).getByText("—")).toBeInTheDocument();
    expect(pakistan.style.backgroundImage).toBe("");
  });

  it("shows a p-value at the representable floor as the bound it is, the same in the matrix, the card and the inspector, and never as a word or a 0", () => {
    mount([
      makeRow("tiny", "Cat", { "all-mega": stat(0, 0.5, 0.01) }, "Tiny trait"),
      makeRow("plain", "Cat", { "all-mega": stat(0.3) }, "Plain trait"),
    ]);
    const [, allMega] = cellsOf(rowFor("Tiny trait"));
    expect(allMega).toHaveTextContent("< 10−308");
    expect(allMega).toHaveTextContent("less than 10 to the power of minus 308");
    expect(cardFor("Tiny trait")).toHaveTextContent("< 1e−308");
    expect(inspector()).toHaveTextContent("< 10−308");
    // Researchers did not want a label where a p-value goes: no cell, card or panel says "floor".
    for (const where of [allMega, cardFor("Tiny trait"), inspector()]) {
      expect(where.textContent).not.toMatch(/floor/i);
    }
  });

  it("shows the category of each phenotype under its name, and its code on hover", () => {
    mount();
    const row = rowFor("Body mass index");
    expect(within(row).getByText("Anthropometry")).toBeInTheDocument();
    expect(within(row).getByRole("button")).toHaveAttribute("title", "bmi");
    expect(within(rowFor("mystery")).getByText("Uncategorized")).toBeInTheDocument();
  });

  it("never prints NaN, undefined, null or Infinity, whatever the source left out", async () => {
    const user = userEvent.setup();
    mount([
      makeRow("sparse", "Cat", { "all-mega": { pval: 0.2 }, bangladesh: { pval: 0.3 } }, "Sparse trait"),
      makeRow("part", "Cat", { "all-mega": { pval: 0.01, beta: 0.2 } }, "Partial trait"),
      makeRow("none", "Cat", {}, "Absent trait"),
    ]);
    const clean = () => expect(document.body.textContent).not.toMatch(/NaN|undefined|null|Infinity/);
    clean();
    await user.click(rowFor("Sparse trait"));
    clean();
    await user.click(rowFor("Partial trait"));
    clean();
  });
});

/* ---------------------------------------------------- narrow-screen list */

describe("the narrow-screen list", () => {
  it("summarises each ancestry in a grid: how many pass, or that it has no results", () => {
    mount(singleAncestryRows());
    const summary = within(cardList().parentElement!);
    // The grid sits above the list; "No results" is said twice, for All-mega and Sri Lanka.
    expect(summary.getAllByText("No results")).toHaveLength(2);
    expect(summary.getByText("1")).toBeInTheDocument(); // Bangladesh: 1 significant
    expect(summary.getByText("0")).toBeInTheDocument(); // Pakistan: tested, none significant
  });

  it("shows each ancestry's p-value in short form, with a spoken name, a dash and a spoken reason where there is none", () => {
    mount(singleAncestryRows());
    const card = within(cardFor("b"));
    expect(card.getByText("0.20")).toBeInTheDocument(); // Pakistan
    expect(card.getAllByText("All-mega").length).toBeGreaterThan(0);
    expect(card.getAllByText(/\(no result supplied\)/)).toHaveLength(3); // All-mega, Bangladesh, Sri Lanka
    expect(within(cardFor("a")).getByText("1.0e−9")).toBeInTheDocument(); // Bangladesh
  });

  it("selects a phenotype when its card is tapped, and opens the details sheet", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(within(cardFor("LDL cholesterol")).getByRole("button"));
    expect(heading3()).toBe("LDL cholesterol");
    expect(inspector()).toHaveAttribute("data-open", "true");
    expect(search().get("focus")).toBe("ldl");
    expect(within(cardFor("LDL cholesterol")).getByRole("button")).toHaveAttribute("aria-pressed", "true");
    expect(within(cardFor("Body mass index")).getByRole("button")).toHaveAttribute("aria-pressed", "false");
  });

  it("preserves full stratum labels with tooltips (no 3-char prefix collision) and surfaces beta, pooled and hatched untested indicators", () => {
    const clsa = [
      { id: "all-both", label: "All (Both)", color: "#584199", pooled: true },
      { id: "all-female", label: "All (Female)", color: "#0f8b8d", pooled: false },
      { id: "eur-both", label: "European (Both)", color: "#8c564b", pooled: false },
      { id: "eur-female", label: "European (Female)", color: "#b83280", pooled: false },
    ] as const;
    const empty = { pval: null, beta: null, se: null, af: null, maf: null, num_samples: null };
    const rows = [
      {
        trait: "bmi", trait_label: "Body mass index", category: "Anthropometry",
        gene_name: null, consequence: null, num_ancestries_tested: 2,
        stats: {
          "all-both": { ...empty, pval: 1e-9, beta: 0.12, se: 0.02, af: 0.3, maf: 0.3 },
          "all-female": { ...empty, pval: 0.25, beta: -0.05, se: 0.02, af: 0.3, maf: 0.3 },
          "eur-both": empty,
          "eur-female": empty,
        },
      },
      {
        trait: "hdl", trait_label: "HDL cholesterol", category: "Lipids",
        gene_name: null, consequence: null, num_ancestries_tested: 1,
        stats: {
          "all-both": empty,
          "all-female": empty,
          "eur-both": { ...empty, pval: 0.4, beta: 0.01, se: 0.01, af: 0.2, maf: 0.2 },
          "eur-female": empty,
        },
      },
    ];
    render(
      <VariantExplorer
        payload={encodeVariantPayload(rows, clsa)}
        variantId={VARIANT_ID}
        release={RELEASE}
        requested={{}}
      />,
    );
    const bmiCard = cardFor("Body mass index");
    for (const { label } of clsa) {
      const labelEl = within(bmiCard).getByText(label);
      expect(labelEl).toHaveAttribute("title", label);
    }
    expect(within(bmiCard).getByText("pooled")).toBeInTheDocument();
    expect(bmiCard).toHaveTextContent("+0.1200");
    expect(bmiCard).toHaveTextContent("−0.0500");
    // eur-female has no results anywhere for this variant -> hatched tile; eur-both tested hdl -> dash for bmi.
    expect(bmiCard.querySelector('[title="No results for European (Female)"]')).toHaveStyle({
      backgroundImage: "repeating-linear-gradient(135deg, transparent 0 5px, #eceef2 5px 6px)",
    });
    expect(within(bmiCard).getByTitle("No result supplied for European (Both)")).toHaveTextContent("—");
  });
});

/* ---------------------------------------------------------------- selection */

describe("selecting a phenotype", () => {
  it("starts on the strongest result, in the matrix, the list and the inspector", () => {
    mount();
    expect(heading3()).toBe("Body mass index");
    expect(within(rowFor("Body mass index")).getByRole("button")).toHaveAttribute("aria-pressed", "true");
    expect(within(rowFor("hdl")).getByRole("button")).toHaveAttribute("aria-pressed", "false");
    expect(within(cardFor("Body mass index")).getByRole("button")).toHaveAttribute("aria-pressed", "true");
    expect(inspector()).toHaveAttribute("data-open", "false");
  });

  it("starts on the strongest result even when it is not the first phenotype in plot order", () => {
    mount([
      makeRow("first", "A category", { "all-mega": stat(0.5) }, "First in plot order"),
      makeRow("strong", "B category", { "all-mega": stat(1e-9) }, "Strongest result"),
    ]);
    expect(heading3()).toBe("Strongest result");
    expect(within(rowFor("Strongest result")).getByRole("button")).toHaveAttribute("aria-pressed", "true");
    expect(rowLabels()).toEqual(["Strongest result", "First in plot order"]);
  });

  it("does not touch the URL until the reader chooses something", () => {
    mount();
    expect(window.location.search).toBe("");
  });

  it("selects a row, moves the pressed state, opens the sheet, and writes only the focus to the URL", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(rowFor("LDL cholesterol"));
    expect(heading3()).toBe("LDL cholesterol");
    expect(within(rowFor("LDL cholesterol")).getByRole("button")).toHaveAttribute("aria-pressed", "true");
    expect(within(rowFor("Body mass index")).getByRole("button")).toHaveAttribute("aria-pressed", "false");
    expect(inspector()).toHaveAttribute("data-open", "true");
    expect(window.location.pathname).toBe(VARIANT_PATH);
    expect([...search().keys()]).toEqual(["focus"]);
    expect(search().get("focus")).toBe("ldl");
  });

  it("selects when any part of the row is clicked, not only the name", async () => {
    const user = userEvent.setup();
    mount();
    const [, , bangladesh] = cellsOf(rowFor("Body weight"));
    await user.click(bangladesh);
    expect(heading3()).toBe("Body weight");
    expect(search().get("focus")).toBe("weight");
  });

  it("selects from the keyboard: the name is the stop, and Enter selects", async () => {
    const user = userEvent.setup();
    mount();
    within(rowFor("hdl")).getByRole("button").focus();
    await user.keyboard("{Enter}");
    expect(heading3()).toBe("hdl");
    expect(inspector()).toHaveAttribute("data-open", "true");
  });

  it("shows a phenotype with no label under its code", () => {
    mount();
    expect(rowLabels()).toContain("hdl");
    expect(within(cardList()).getAllByText("hdl").length).toBeGreaterThan(0);
  });

  it("closes the sheet with Escape", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(rowFor("Body weight"));
    expect(inspector()).toHaveAttribute("data-open", "true");
    await user.keyboard("{Escape}");
    expect(inspector()).toHaveAttribute("data-open", "false");
    expect(heading3()).toBe("Body weight"); // closing is not deselecting
  });

  it("closes the sheet from its Close button", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(rowFor("Body weight"));
    await user.click(within(inspector()).getByRole("button", { name: "Close" }));
    expect(inspector()).toHaveAttribute("data-open", "false");
  });

  it("closes the sheet from the backdrop behind it, which exists only while the sheet is open", async () => {
    const user = userEvent.setup();
    mount();
    expect(backdrop()).toBeNull();
    await user.click(rowFor("Body weight"));
    expect(backdrop()).not.toBeNull();
    await user.click(backdrop()!);
    expect(inspector()).toHaveAttribute("data-open", "false");
    expect(backdrop()).toBeNull();
  });

  it("does nothing when Escape is pressed with the sheet already closed", async () => {
    const user = userEvent.setup();
    mount();
    await user.keyboard("{Escape}");
    expect(inspector()).toHaveAttribute("data-open", "false");
    expect(heading3()).toBe("Body mass index");
  });
});

/* ---------------------------------------------------------------- inspector */

describe("the inspector", () => {
  /** Name span -> its heading row -> the whole ancestry entry. */
  const entry = (ancestry: string) => within(inspector()).getByText(ancestry, { selector: "span" }).parentElement!.parentElement!;

  it("names the phenotype, its category and its code", () => {
    mount();
    expect(within(inspector()).getByText("Selected phenotype")).toBeInTheDocument();
    expect(heading3()).toBe("Body mass index");
    expect(within(inspector()).getByText("Anthropometry")).toBeInTheDocument();
    expect(within(inspector()).getByText("bmi")).toBeInTheDocument();
  });

  it("falls back to the code for a phenotype with no label", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(rowFor("hdl"));
    expect(heading3()).toBe("hdl");
  });

  it("links to the phenotype page at the ancestry the phenotype is strongest in", async () => {
    const user = userEvent.setup();
    mount(singleAncestryRows());
    const link = () => within(inspector()).getByRole("link", { name: "Open phenotype page" });
    expect(link()).toHaveAttribute("href", "/pheno/a?ancestry=bangladesh");
    await user.click(rowFor("b"));
    expect(link()).toHaveAttribute("href", "/pheno/b?ancestry=pakistan");
  });

  it("links at All-mega when that is where the phenotype is strongest, and at Sri Lanka when it is the only result", async () => {
    const user = userEvent.setup();
    mount(rankingRows());
    const link = () => within(inspector()).getByRole("link", { name: "Open phenotype page" });
    expect(link()).toHaveAttribute("href", "/pheno/rank_a?ancestry=all-mega");
    await user.click(rowFor("Rank B"));
    expect(link()).toHaveAttribute("href", "/pheno/rank_b?ancestry=srilanka");
  });

  it("encodes a phenotype code that is not URL-safe", () => {
    mount([makeRow("a b/c", "Cat", { "all-mega": stat(1e-9) }, "Odd code")]);
    expect(within(inspector()).getByRole("link", { name: "Open phenotype page" })).toHaveAttribute("href", "/pheno/a%20b%2Fc?ancestry=all-mega");
  });

  it("shows one entry per ancestry that supplied results, in column order, and none for one that supplied nothing", () => {
    const first = mount(singleAncestryRows());
    const names = () => within(inspector()).queryAllByText(/^(All-mega|Bangladesh|Pakistan|Sri Lanka)$/).map((node) => node.textContent);
    expect(names()).toEqual(["Bangladesh", "Pakistan"]);
    first.unmount();
    mount();
    expect(names()).toEqual(["All-mega", "Bangladesh", "Pakistan", "Sri Lanka"]);
  });

  it("puts the link to the phenotype page at the foot of the panel, after every ancestry's entry", () => {
    mount();
    const link = within(inspector()).getByRole("link", { name: "Open phenotype page" });
    const follows = (earlier: Element) => Boolean(earlier.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(within(inspector()).getByRole("heading", { level: 3 }))).toBe(true);
    expect(follows(entry("Sri Lanka"))).toBe(true);
  });

  it("says which ancestries pass their threshold to a screen reader, and draws no badge for it", async () => {
    const user = userEvent.setup();
    mount();
    // The p-value is bold and red for the eye and "significant" is the same fact, spoken. There is no "Significant" chip.
    const passing = () => ["All-mega", "Bangladesh", "Pakistan", "Sri Lanka"].filter((name) => within(entry(name)).queryByText("significant"));
    expect(within(inspector()).queryByText("Significant")).toBeNull();
    expect(passing()).toEqual(["All-mega", "Bangladesh", "Pakistan"]); // bmi
    expect(within(entry("All-mega")).getByText("significant")).toHaveClass("sr-only");
    await user.click(rowFor("hdl"));
    expect(passing()).toEqual(["All-mega"]); // 3e-4 passes 0.05/6; Bangladesh 0.6 does not
    await user.click(rowFor("LDL cholesterol"));
    expect(passing()).toEqual([]);
    expect(within(inspector()).queryByText("Significant")).toBeNull();
  });

  it("shows the p-value, β with its standard error, and the allele frequency of each entry", () => {
    mount();
    const allMega = entry("All-mega");
    expect(spoken(allMega)).toBe("1.00 times 10 to the power of minus 12");
    expect(within(allMega).getByText("▲ β +0.0800 (SE 0.0200)")).toBeInTheDocument();
    expect(within(allMega).getByText("Alt AF 0.300")).toBeInTheDocument();
  });

  it("uses the sign of β for the marker: ▲ positive, ▼ negative", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(rowFor("HbA1c"));
    expect(within(entry("All-mega")).getByText("▼ β −0.0200 (SE 0.0200)")).toBeInTheDocument();
  });

  it("says 'No result supplied' for an ancestry that has results elsewhere but none for this phenotype", () => {
    mount();
    expect(within(entry("Sri Lanka")).getByText("No result supplied")).toBeInTheDocument();
    expect(within(entry("Sri Lanka")).queryByText("Significant")).not.toBeInTheDocument();
  });

  it("says 'Estimate not supplied' for a result with a p-value but no β, and draws no marker for it", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(rowFor("mystery"));
    const allMega = entry("All-mega");
    expect(within(allMega).getByText("Estimate not supplied")).toBeInTheDocument();
    expect(allMega.querySelectorAll("svg circle")).toHaveLength(0);
  });

  it("draws the 95% interval only where a standard error was supplied", async () => {
    const user = userEvent.setup();
    mount();
    // bmi / All-mega: a zero line, the interval and its two caps, and the point.
    expect(entry("All-mega").querySelectorAll("svg line")).toHaveLength(4);
    expect(entry("All-mega").querySelectorAll("svg circle")).toHaveLength(1);
    // ldl / All-mega has β but no standard error: the zero line and the point, no interval.
    await user.click(rowFor("LDL cholesterol"));
    expect(within(entry("All-mega")).getByText("▲ β +0.0100")).toBeInTheDocument();
    expect(entry("All-mega").querySelectorAll("svg line")).toHaveLength(1);
    expect(entry("All-mega").querySelectorAll("svg circle")).toHaveLength(1);
  });

  it("keeps the forest graphics out of the accessibility tree: the figures are written out beside them", () => {
    mount();
    const graphics = inspector().querySelectorAll("svg[viewBox='0 0 300 26']");
    expect(graphics).toHaveLength(4); // one per ancestry that supplied results
    for (const graphic of graphics) expect(graphic).toHaveAttribute("aria-hidden", "true");
  });

  it("gives the minor-allele frequency in brackets when the alternate allele is the major one, and nothing when AF is missing", () => {
    mount([
      makeRow("af", "Cat", {
        "all-mega": stat(1e-9, 0.1, 0.02, 0.7),
        bangladesh: stat(0.3, 0.1, 0.02, 0.2),
        pakistan: stat(0.4, 0.1, 0.02, null),
      }, "Frequency trait"),
    ]);
    expect(within(entry("All-mega")).getByText("Alt AF 0.700")).toBeInTheDocument();
    expect(within(entry("Bangladesh")).getByText("Alt AF 0.200")).toBeInTheDocument();
    expect(within(entry("Pakistan")).queryByText(/^Alt AF/)).not.toBeInTheDocument();
  });

  it("labels the shared β axis, with a true minus sign, explains the interval and scale, and keys bold red p-values", () => {
    mount();
    const plus = within(inspector()).getByText("+0.15");
    expect(plus.parentElement).toHaveTextContent("−0.150+0.15");
    expect(within(inspector()).getByText("Effect size (β) with 95% CI on a shared scale · phenotype’s own scale")).toBeInTheDocument();
    expect(within(inspector()).getByText(/p-values pass that ancestry’s Bonferroni threshold\./)).toBeInTheDocument();
  });
});

/* ------------------------------------------------------------------- finder */

describe("finding a phenotype by name", () => {
  const finder = () => within(inspector()).getByRole("combobox", { name: "Find a phenotype" });
  const listbox = () => within(inspector()).getByRole("listbox", { name: "Matching phenotypes" });
  const options = () => within(inspector()).queryAllByRole("option");
  const optionNames = () => options().map((option) => option.querySelector("span.block")!.textContent);

  it("lists the matches in a labelled listbox, with each one's category, code and best p-value", async () => {
    const user = userEvent.setup();
    mount(rankingRows());
    expect(within(inspector()).queryByRole("listbox")).not.toBeInTheDocument();
    await user.type(finder(), "rank");
    const [first, second] = within(listbox()).getAllByRole("option");
    expect(within(first).getByText("Rank B")).toBeInTheDocument();
    expect(within(first).getByText("Finder")).toBeInTheDocument();
    expect(within(first).getByText("rank_b")).toBeInTheDocument();
    expect(within(first).getByText("0.03")).toBeInTheDocument();
    expect(first).toHaveAttribute("title", "Strongest result: Sri Lanka");
    expect(within(second).getByText("9.0e−3")).toBeInTheDocument();
    expect(second).toHaveAttribute("title", "Strongest result: All-mega");
  });

  it("puts phenotypes that pass a threshold first, then the strongest p: not simply the smallest p-value", async () => {
    const user = userEvent.setup();
    mount(rankingRows());
    await user.type(finder(), "rank");
    // Rank A has the smaller p (0.009) but misses its threshold (0.05/7); Rank B (0.03) passes 0.05/1.
    expect(optionNames()).toEqual(["Rank B", "Rank A"]);
  });

  it("keeps the stronger p first among phenotypes that pass, and lists those that do not pass after them", async () => {
    const user = userEvent.setup();
    mount();
    await user.type(finder(), "l"); // HbA1c (p 4e-3) and hdl (p 3e-4) pass; LDL cholesterol (0.5) does not
    expect(optionNames()).toEqual(["hdl", "HbA1c", "LDL cholesterol"]);
  });

  it("matches the label, the code and the category", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    await user.type(finder(), "t2d");
    expect(optionNames()).toEqual(["Type 2 diabetes"]);
    await user.clear(finder());
    await user.type(finder(), "lifestyle");
    expect(optionNames()).toEqual(["Ever smoked"]);
  });

  it("exposes the combobox pattern: expanded state, an owned listbox, an active option", async () => {
    const user = userEvent.setup();
    mount(rankingRows());
    expect(finder()).toHaveAttribute("aria-expanded", "false");
    expect(finder()).toHaveAttribute("aria-autocomplete", "list");
    expect(finder()).not.toHaveAttribute("aria-activedescendant");
    expect(finder()).not.toHaveAttribute("aria-controls");
    await user.type(finder(), "rank");
    const [first, second] = options();
    expect(finder()).toHaveAttribute("aria-expanded", "true");
    expect(finder()).toHaveAttribute("aria-controls", listbox().id);
    expect(finder()).toHaveAttribute("aria-activedescendant", first.id);
    expect(first).toHaveAttribute("aria-selected", "true");
    expect(second).toHaveAttribute("aria-selected", "false");
    expect(first.id).not.toBe(second.id);
  });

  it("moves the active option with the arrow keys and wraps at both ends", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    await user.type(finder(), "cholesterol"); // LDL cholesterol, HDL cholesterol
    const active = () => options().findIndex((option) => option.getAttribute("aria-selected") === "true");
    const activeId = () => finder().getAttribute("aria-activedescendant");
    expect(active()).toBe(0);
    await user.keyboard("{ArrowDown}");
    expect(active()).toBe(1);
    expect(activeId()).toBe(options()[1].id);
    await user.keyboard("{ArrowDown}");
    expect(active()).toBe(0); // wrapped past the last
    await user.keyboard("{ArrowUp}");
    expect(active()).toBe(1); // and back past the first
    await user.keyboard("{ArrowUp}");
    expect(active()).toBe(0);
  });

  it("picks the active match on Enter: the inspector follows, the text is cleared and the list closes", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    await user.type(finder(), "cholesterol");
    await user.keyboard("{ArrowDown}{Enter}");
    expect(heading3()).toBe("HDL cholesterol");
    expect(finder()).toHaveValue("");
    expect(within(inspector()).queryByRole("listbox")).not.toBeInTheDocument();
    expect(finder()).toHaveAttribute("aria-expanded", "false");
    expect(search().get("focus")).toBe("hdl");
  });

  it("picks with the pointer without taking focus from the input", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    await user.type(finder(), "cholesterol");
    await user.click(options()[1]);
    expect(heading3()).toBe("HDL cholesterol");
    expect(finder()).toHaveFocus();
  });

  it("does not open the details sheet by itself", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    await user.type(finder(), "glucose");
    await user.keyboard("{Enter}");
    expect(heading3()).toBe("Fasting glucose");
    expect(inspector()).toHaveAttribute("data-open", "false");
  });

  it("says so when nothing matches, and offers no option", async () => {
    const user = userEvent.setup();
    mount();
    await user.type(finder(), "zzzz");
    expect(within(inspector()).getByRole("status")).toHaveTextContent("No phenotype matches.");
    expect(options()).toHaveLength(0);
    expect(finder()).toHaveAttribute("aria-expanded", "false");
    expect(finder()).not.toHaveAttribute("aria-activedescendant");
    await user.keyboard("{Enter}");
    expect(heading3()).toBe("Body mass index");
  });

  it("shows at most 8 matches and says how many there are", async () => {
    const user = userEvent.setup();
    mount(pagedRows());
    await user.type(finder(), "trait");
    expect(options()).toHaveLength(8);
    expect(within(inspector()).getByText("Showing 8 of 60 matches. Keep typing to narrow.")).toBeInTheDocument();
  });

  it("takes the table to the page the picked phenotype is on", async () => {
    const user = userEvent.setup();
    mount(pagedRows());
    expect(pagerText()).toHaveTextContent("Rows 1-25 of 60");
    await user.type(finder(), "trait 55");
    await user.keyboard("{Enter}");
    expect(heading3()).toBe("Trait 55");
    expect(pagerText()).toHaveTextContent("Rows 51-60 of 60"); // position 56 of 60, page size 25
    expect(rowLabels()).toContain("Trait 55");
    expect(within(rowFor("Trait 55")).getByRole("button")).toHaveAttribute("aria-pressed", "true");
  });

  it("uses the current page size to find the page", async () => {
    const user = userEvent.setup();
    mount(pagedRows());
    await user.selectOptions(screen.getByRole("combobox", { name: "Rows per page" }), "50");
    await user.type(finder(), "trait 30");
    await user.keyboard("{Enter}");
    expect(pagerText()).toHaveTextContent("Rows 1-50 of 60"); // position 31 is on the first page of 50
    expect(rowLabels()).toContain("Trait 30");
  });

  it("leaves the table where it is when the filters hide the picked phenotype, and the filter line explains why", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    await user.selectOptions(categorySelect(), "Lipids");
    await user.type(finder(), "body mass");
    await user.keyboard("{Enter}");
    expect(heading3()).toBe("Body mass index");
    expect(rowLabels()).toEqual(["LDL cholesterol", "HDL cholesterol", "Triglycerides"]);
    expect(screen.getByText("Filtered by 1 category")).toBeInTheDocument();
  });

  it("is dismissed in three steps by Escape: the list, then the text, then the sheet", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    await user.click(rowFor("Fasting glucose")); // opens the sheet
    expect(inspector()).toHaveAttribute("data-open", "true");
    await user.type(finder(), "chol");
    expect(within(inspector()).getByRole("listbox")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(within(inspector()).queryByRole("listbox")).not.toBeInTheDocument();
    expect(finder()).toHaveValue("chol");
    expect(inspector()).toHaveAttribute("data-open", "true");

    await user.keyboard("{Escape}");
    expect(finder()).toHaveValue("");
    expect(inspector()).toHaveAttribute("data-open", "true");

    await user.keyboard("{Escape}");
    expect(inspector()).toHaveAttribute("data-open", "false");
  });

  it("reopens the dismissed list on ArrowDown, and does not pick on Enter while it is closed", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    await user.type(finder(), "cholesterol");
    await user.keyboard("{Escape}");
    await user.keyboard("{Enter}");
    expect(heading3()).toBe("Body mass index"); // nothing was picked
    await user.keyboard("{ArrowDown}");
    expect(options()).toHaveLength(2);
  });

  it("closes the list when the input loses focus, and shows it again when the input regains focus with the text still in it", async () => {
    const user = userEvent.setup();
    mount(catalogRows());
    await user.type(finder(), "cholesterol");
    expect(options()).toHaveLength(2);
    await user.click(document.body);
    expect(options()).toHaveLength(0);
    expect(finder()).toHaveValue("cholesterol");
    await user.click(finder());
    expect(options()).toHaveLength(2);
  });
});

/* ---------------------------------------------------- a requested phenotype */

describe("a requested phenotype", () => {
  it("opens on it, marks its row, and writes nothing to the URL", () => {
    const replace = vi.spyOn(window.history, "replaceState");
    mount(smallRows(), { focus: "hdl" });
    expect(heading3()).toBe("hdl");
    expect(within(rowFor("hdl")).getByRole("button")).toHaveAttribute("aria-pressed", "true");
    expect(within(inspector()).queryByRole("status")).not.toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
    expect(window.location.search).toBe("");
  });

  it("shows the strongest result and says so when the requested phenotype has no result in any ancestry", () => {
    mount(smallRows(), { focus: "zzz" });
    expect(within(inspector()).getByRole("status")).toHaveTextContent(
      "No result was supplied for “zzz” for this variant, so the strongest result is shown instead.",
    );
    expect(heading3()).toBe("Body mass index");
  });

  it("treats a phenotype whose every result is missing as absent, because it is not in the table", () => {
    mount([...smallRows(), makeRow("empty", "Cat", {}, "Empty trait")], { focus: "empty" });
    expect(rowLabels()).not.toContain("Empty trait");
    expect(within(inspector()).getByRole("status")).toHaveTextContent("“empty”");
    expect(heading3()).toBe("Body mass index");
  });

  it("drops the notice once the reader chooses a phenotype", async () => {
    const user = userEvent.setup();
    mount(smallRows(), { focus: "zzz" });
    await user.click(rowFor("hdl"));
    expect(within(inspector()).queryByRole("status")).not.toBeInTheDocument();
    expect(heading3()).toBe("hdl");
  });
});

describe("links from earlier versions of the page", () => {
  it("still loads, and ignores ancestry and mode: there is one view, with every ancestry in it", () => {
    window.history.replaceState(null, "", `${VARIANT_PATH}?ancestry=pakistan&mode=compare&focus=hdl`);
    mount(smallRows(), parsePhewasRequestedState(new URLSearchParams("ancestry=pakistan&mode=compare&focus=hdl")));
    expect(heading3()).toBe("hdl");
    expect(rowLabels()).toHaveLength(6); // compare would have kept only phenotypes with two ancestries
    expect(within(headerRow()).getAllByRole("columnheader")).toHaveLength(5);
    expect(screen.queryByRole("group", { name: "Ancestry view" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Compare all/ })).not.toBeInTheDocument();
  });

  it("rewrites the URL to the focus alone as soon as the reader chooses something", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", `${VARIANT_PATH}?ancestry=pakistan&mode=compare&focus=hdl`);
    mount(smallRows(), parsePhewasRequestedState(new URLSearchParams("ancestry=pakistan&mode=compare&focus=hdl")));
    await user.click(rowFor("HbA1c"));
    expect(window.location.search).toBe("?focus=hba1c");
  });
});

/* ---------------------------------------------------------------- landscape */

describe("the landscape", () => {
  const plot = () => screen.getByRole("region", { name: /Association landscape/ });

  it("is shown by default, a single focusable image that says what it holds and how to use it", () => {
    mount();
    expect(plot()).toHaveAttribute("tabindex", "0");
    expect(plot().getAttribute("aria-label")).toBe(
      "Association landscape: 6 phenotypes, 4 significant. Use the arrow keys to step through significant results; the table lists every phenotype.",
    );
    expect(screen.getByText("Landscape · −log₁₀(p), one lane per ancestry, shared scale")).toBeInTheDocument();
  });

  it("is hidden and shown again from the button under the matrix", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole("button", { name: "Hide landscape" }));
    expect(screen.queryByRole("region", { name: /Association landscape/ })).not.toBeInTheDocument();
    expect(table()).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show landscape plot" }));
    expect(plot()).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hide landscape" })).toBeInTheDocument();
  });

  it("keeps the selection when it is hidden and shown", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(rowFor("hdl"));
    await user.click(screen.getByRole("button", { name: "Hide landscape" }));
    expect(heading3()).toBe("hdl");
  });

  it("reserves one lane of height per ancestry that has results before it is measured", () => {
    const first = mount();
    expect(plot().style.height).toBe(`${plotDims(false, 4).height}px`);
    first.unmount();
    mount(singleAncestryRows());
    expect(plot().style.height).toBe(`${plotDims(false, 2).height}px`);
  });

  it("explains how to read a cell beneath the matrix: the β scale, hatching, and a dash", () => {
    mount();
    const legend = screen.getByText(/Hatched: no results for that ancestry\./);
    expect(legend).toHaveTextContent("Each cell shows the p-value, then β in the source orientation.");
    expect(legend).toHaveTextContent("β is on each phenotype’s own scale, so compare it across a row, not down a column.");
    expect(legend).toHaveTextContent("— : no result for that phenotype, which is missing evidence, not a negative finding.");
  });

  describe("once it has a width", () => {
    beforeEach(() => {
      vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(900);
    });
    const view = () => sampleView(decodeVariantPayload(encodeVariantPayload(smallRows(), SAMPLE_ANCESTRIES)).rows);
    const geometry = () => buildGeometry(view(), 900, false);

    it("selects the phenotype that is clicked, opens the sheet and writes the focus", () => {
      mount();
      const t = view().indexOfCode.get("ldl")!;
      fireEvent.click(plot(), { clientX: geometry().xOf(t), clientY: geometry().dims.tops[0] + 50 });
      expect(heading3()).toBe("LDL cholesterol");
      expect(inspector()).toHaveAttribute("data-open", "true");
      expect(search().get("focus")).toBe("ldl");
    });

    it("selects nothing when the click lands on empty space", () => {
      mount();
      fireEvent.click(plot(), { clientX: 2, clientY: 2 });
      expect(heading3()).toBe("Body mass index");
      expect(window.location.search).toBe("");
    });

    it("highlights the selected phenotype on the overlay, and moves the highlight when the table selects another", async () => {
      const user = userEvent.setup();
      mount();
      const overlay = plot().querySelectorAll("canvas")[1];
      const lastPaint = () => {
        const calls = (overlay.getContext("2d") as unknown as RecordingCanvasContext).calls;
        return calls.slice(calls.map((call) => call.method).lastIndexOf("clearRect"));
      };
      /** Where the selection band is centred, in every lane. */
      const bandCentres = () => lastPaint()
        .filter((call) => call.method === "fillRect" && call.fillStyle === "rgba(88,65,153,.13)")
        .map((call) => call.args[0] + call.args[2] / 2);
      const centreOf = (code: string) => geometry().xOf(view().indexOfCode.get(code)!);

      expect(bandCentres()).toHaveLength(4); // one band per lane
      for (const centre of bandCentres()) expect(centre).toBeCloseTo(centreOf("bmi"), 5);
      await user.click(rowFor("LDL cholesterol"));
      expect(bandCentres()).toHaveLength(4);
      for (const centre of bandCentres()) expect(centre).toBeCloseTo(centreOf("ldl"), 5);
    });
  });
});

/* ---------------------------------------------------------------- data notes */

describe("data notes", () => {
  const toggle = () => screen.getByRole("button", { name: "Data notes" });

  it("is collapsed until asked, under a heading of its own", () => {
    mount();
    expect(screen.getByRole("heading", { level: 2, name: "Data notes" })).toContainElement(toggle());
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(/Strata differ in coverage/)).not.toBeInTheDocument();
  });

  it("opens to four notes, the last naming the release, and closes again", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(toggle());
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    const notes = document.getElementById(toggle().getAttribute("aria-controls")!)!;
    const items = within(notes).getAllByRole("listitem");
    expect(items).toHaveLength(4);
    expect(items[0]).toHaveTextContent("Strata differ in coverage. Sample sizes are shown when supplied; a weaker result in a smaller stratum may reflect power rather than biology.");
    expect(items[1]).toHaveTextContent("Nearest genes describe position. Effect sizes, frequencies and consequence annotations appear only when supplied by the source.");
    expect(items[2]).toHaveTextContent("323 is not an observed value.");
    expect(items[3]).toHaveTextContent("Genome build GRCh38 is configured for Local dataset. Data release rel-test-1.");
    expect(within(items[3]).getByText("rel-test-1")).toBeInTheDocument();
    await user.click(toggle());
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(/Strata differ in coverage/)).not.toBeInTheDocument();
  });

  it("never calls the data illustrative, collapsed or open: it is a real release", async () => {
    const user = userEvent.setup();
    mount();
    expect(document.body.textContent).not.toMatch(/illustrative/i);
    await user.click(toggle());
    expect(document.body.textContent).not.toMatch(/illustrative/i);
    expect(screen.getByText("rel-test-1")).toBeInTheDocument();
  });
});

/* ------------------------------------------------------------- nothing to show */

describe("a variant with nothing to show", () => {
  it("explains that no phenotype has a result, as missing evidence, and shows no card", () => {
    mount([makeRow("x", "C", {})]);
    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent("No phenotype has a result supplied for this variant in any ancestry.");
    expect(notice).toHaveTextContent("This is missing evidence, not a negative finding.");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Export" })).not.toBeInTheDocument();
  });

  it("is the same for a variant with no phenotypes at all", () => {
    mount([]);
    expect(screen.getByRole("status")).toHaveTextContent("No phenotype has a result supplied for this variant in any ancestry.");
  });
});

/* ------------------------------------------------------------- large variants */

describe("a variant with thousands of phenotypes", () => {
  it("writes every count with thousands separators, in the headline, the pager and the switch", () => {
    const rows = Array.from({ length: 1200 }, (_, i) => makeRow(`l${i}`, `Category ${i % 7}`, { "all-mega": stat(i < 1100 ? 1e-9 : 0.5) }, `Large ${i}`));
    mount(rows);
    expect(screen.getByRole("heading", { level: 2, name: "1,100 of 1,200 phenotypes are significant in at least one ancestry" })).toBeInTheDocument();
    expect(pagerText()).toHaveTextContent("Rows 1-25 of 1,200");
    expect(screen.getByText("1 / 48")).toBeInTheDocument();
    expect(within(significantToggle()).getByText("1,100")).toBeInTheDocument();
    expect(summaryCells("Significant")[0]).toHaveTextContent("1,100 of 1,200");
  });

  it("renders one page of rows, not all of them", () => {
    mount(bulkRows(1200, 7));
    expect(dataRows()).toHaveLength(25);
    expect(cards()).toHaveLength(25);
  });
});

/* ----------------------------------------------------- significant hits strip */

describe("the significant hits quick-jump strip", () => {
  it("lists every significant phenotype in p-value rank order above the plot and selects on click", async () => {
    const user = userEvent.setup();
    mount();
    const strip = screen.getByRole("group", { name: "Significant phenotypes" });
    const buttons = within(strip).getAllByRole("button");
    expect(buttons).toHaveLength(4);
    expect(buttons[0]).toHaveTextContent(/Body mass index/);
    expect(buttons[0]).toHaveAttribute("aria-pressed", "true");
    expect(buttons[1]).toHaveTextContent(/Body weight/);
    expect(buttons[2]).toHaveTextContent(/hdl/);
    expect(buttons[3]).toHaveTextContent(/HbA1c/);

    await user.click(buttons[3]);
    expect(heading3()).toBe("HbA1c");
    expect(buttons[3]).toHaveAttribute("aria-pressed", "true");
    expect(buttons[0]).toHaveAttribute("aria-pressed", "false");
    expect(search().get("focus")).toBe("hba1c");
  });

  it("caps long hit lists at 6 pills plus a jump to filter the table to significant results", async () => {
    const user = userEvent.setup();
    mount(pagedRows(60)); // 40 significant phenotypes
    const strip = screen.getByRole("group", { name: "Significant phenotypes" });
    expect(within(strip).getAllByRole("button")).toHaveLength(7); // 6 hits + "+34 more in table"
    const more = within(strip).getByRole("button", { name: "+34 more in table" });
    await user.click(more);
    expect(significantToggle()).toHaveAttribute("aria-pressed", "true");
    expect(pagerText()).toHaveTextContent("Rows 1-25 of 40");
  });

  it("is omitted when no phenotype passes Bonferroni significance", () => {
    mount([makeRow("a", "Cat", { "all-mega": stat(0.4) }, "Alpha trait")]);
    expect(screen.queryByRole("group", { name: "Significant phenotypes" })).not.toBeInTheDocument();
  });
});

/* -------------------------------------------- 2D analysis-group view presets */

describe("analysis-group comparison filters for ancestry × sex releases", () => {
  const groups = [
    { id: "all-combined", label: "All ancestries · All sexes", color: "#0f8b8d", pooled: false },
    { id: "all-female", label: "All ancestries · Female", color: "#8c564b", pooled: false },
    { id: "all-male", label: "All ancestries · Male", color: "#b83280", pooled: false },
    { id: "eur-combined", label: "European ancestry · All sexes", color: "#8a8a14", pooled: false },
    { id: "eur-female", label: "European ancestry · Female", color: "#5b6b7a", pooled: false },
    { id: "eur-male", label: "European ancestry · Male", color: "#b8860b", pooled: false },
  ] as const;

  const empty = { pval: null, beta: null, se: null, af: null, maf: null, num_samples: null };
  const s = (pval: number, beta = 0.08) => ({ pval, beta, se: 0.01, af: 0.29, maf: 0.29, num_samples: 12000 });

  it("switches landscape lanes and inspector forest rows between All groups, By sex, and By ancestry without touching the URL", async () => {
    const user = userEvent.setup();
    const rows: PhewasTraitRow[] = [
      {
        trait: "hba1c",
        trait_label: "Hemoglobin A1c",
        category: "Laboratory measures",
        gene_name: null,
        consequence: null,
        num_ancestries_tested: 6,
        stats: {
          "all-combined": s(7.5e-20, 0.083),
          "all-female": s(1.1e-6, 0.063),
          "all-male": s(5.4e-16, 0.11),
          "eur-combined": s(3.4e-20, 0.087),
          "eur-female": s(1.2e-6, 0.064),
          "eur-male": s(3.5e-16, 0.11),
        },
      },
      {
        trait: "bmi",
        trait_label: "Body mass index",
        category: "Anthropometry",
        gene_name: null,
        consequence: null,
        num_ancestries_tested: 6,
        stats: {
          "all-combined": { ...empty, ...s(0.4, 0.01) },
          "all-female": { ...empty, ...s(0.5, 0.01) },
          "all-male": { ...empty, ...s(0.6, 0.01) },
          "eur-combined": { ...empty, ...s(0.4, 0.01) },
          "eur-female": { ...empty, ...s(0.5, 0.01) },
          "eur-male": { ...empty, ...s(0.6, 0.01) },
        },
      },
    ];

    render(
      <VariantExplorer
        payload={encodeVariantPayload(rows, groups)}
        variantId={VARIANT_ID}
        release={RELEASE}
        requested={{}}
      />,
    );

    const viewGroup = screen.getByRole("group", { name: "Analysis group view" });
    const allBtn = within(viewGroup).getByRole("button", { name: /All groups/ });
    const sexBtn = within(viewGroup).getByRole("button", { name: /By sex/ });
    const ancestryBtn = within(viewGroup).getByRole("button", { name: /By ancestry/ });
    expect(allBtn).toHaveAttribute("aria-pressed", "true");
    expect(inspector().querySelectorAll("svg[viewBox='0 0 300 26']")).toHaveLength(6);

    await user.click(sexBtn);
    expect(sexBtn).toHaveAttribute("aria-pressed", "true");
    expect(inspector().querySelectorAll("svg[viewBox='0 0 300 26']")).toHaveLength(3);
    expect(within(inspector()).getByText("Showing 3 of 6 groups")).toBeInTheDocument();
    expect(window.location.search).toBe("");

    await user.click(ancestryBtn);
    expect(ancestryBtn).toHaveAttribute("aria-pressed", "true");
    expect(inspector().querySelectorAll("svg[viewBox='0 0 300 26']")).toHaveLength(2);
    expect(within(inspector()).getByText("Showing 2 of 6 groups")).toBeInTheDocument();

    await user.click(within(inspector()).getByRole("button", { name: "Show all" }));
    expect(allBtn).toHaveAttribute("aria-pressed", "true");
    expect(inspector().querySelectorAll("svg[viewBox='0 0 300 26']")).toHaveLength(6);
  });
});
