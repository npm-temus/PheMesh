import { LOCAL_DATASET } from "@/lib/datasets";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CapabilityResult } from "@/features/visualizations-next/contracts";

const navigation = vi.hoisted(() => ({ search: "", replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: navigation.replace, push: navigation.push }),
  usePathname: () => "/pheno/fan31_bmi",
  useSearchParams: () => new URLSearchParams(navigation.search),
}));

/* Records what the explorer asks the export builder for, and still builds it:
   the window it states as the image's visible window is not visible in the DOM. */
const exportCalls = vi.hoisted(() => [] as Array<{ visibleWindow: string }>);
vi.mock("@/features/visualizations-next/phenotype/filtered/export-actions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/visualizations-next/phenotype/filtered/export-actions")>();
  return {
    ...actual,
    filteredExportActions: (input: Parameters<typeof actual.filteredExportActions>[0]) => {
      exportCalls.push(input);
      return actual.filteredExportActions(input);
    },
  };
});

import { PhenotypeExplorer } from "@/features/phenotype-page/phenotype-explorer";
import { LOCI, locus, strata } from "@/features/phenotype-page/test-fixtures";
import type { FilteredManhattanSourceDto, FilteredSelection, FilteredWorkspaceData } from "@/features/visualizations-next/phenotype/filtered/contracts";
import { afFilterPresetById } from "@/lib/association-filters/presets";
import type { ManhattanSourcePoint } from "@/features/visualizations-next/phenotype/manhattan/contracts";
import { buildManhattanModel } from "@/features/visualizations-next/phenotype/manhattan/manhattan-model";
import { manhattanFixtureSource } from "@/features/visualizations-next/phenotype/manhattan/manhattan-fixture";
import { filteredMetadata } from "@/features/visualizations-next/phenotype/server";
import { parsePhenotypeSharedView, type PhenotypeSharedView } from "@/features/phenotype-page/shared-view";
import type { PublicQqStatus, PublicQqSummary } from "@/lib/pheweb/public-model";

type ReadyOptions = {
  publicSummary?: boolean;
  consequenceAvailable?: boolean;
  consequenceCategory?: FilteredSelection["consequenceCategory"];
  selectedEvidence?: FilteredWorkspaceData["selectedEvidence"];
  focusStatus?: FilteredWorkspaceData["focusStatus"];
  /** What the plot's one dot, "1:100:A:C", carries beyond its position and p-value. */
  dot?: Partial<ManhattanSourcePoint>;
};

function ready(preset = "all:all", options: ReadyOptions = {}): CapabilityResult<FilteredWorkspaceData> {
  const manhattan = manhattanFixtureSource({
    peaks: [{ pos: 100, alt: "C", variantId: "1:100:A:C", pval: 1e-8, q: 8, isPeak: true, significantInPeak: 1, ...options.dot }],
  });
  const applied = afFilterPresetById(preset as FilteredSelection["preset"]);
  const filter: FilteredSelection = { frequencyBasis: "source_af",
    ...(options.publicSummary ? { publicSummary: true } : {}),
    preset: preset as FilteredSelection["preset"],
    variantClass: applied.variantClass,
    consequenceCategory: options.consequenceCategory ?? "all",
    consequenceAvailable: options.consequenceAvailable ?? false,
    afBand: { id: applied.afBand, min: applied.afMin, max: applied.afMax, includeMax: applied.includeMax },
    nullAfPolicy: applied.afBand === "all" ? "included" : "excluded",
    counts: {
      sourceVariants: 500, eligibleVariants: manhattan.counts.testedVariants, excludedVariants: 0, eligibleDistinctLoci: 1,
      snvVariants: 500, indelVariants: 0, otherVariants: 0, sourceNullAfVariants: 0, eligibleNullAfVariants: 0,
    },
  };
  const source: FilteredManhattanSourceDto = { manhattan, filter, algorithmVersion: "test" };
  const model = buildManhattanModel(manhattan, { focus: null });
  return {
    status: "ready",
    metadata: filteredMetadata(source, model.points.length, false, LOCAL_DATASET),
    data: { model, filter, selectedEvidence: options.selectedEvidence ?? null, focusStatus: options.focusStatus ?? { status: "not_requested" } },
  };
}

type Overrides = {
  focus?: string | null;
  focusedLocus?: ReturnType<typeof locus> | null;
  initialFocusStatus?: FilteredWorkspaceData["focusStatus"] | null;
  result?: CapabilityResult<FilteredWorkspaceData> | null;
  loci?: typeof LOCI;
  strata?: ReturnType<typeof strata>;
  initialView?: PhenotypeSharedView;
  expectedSnapshot?: string;
  fullSeries?: { data: string; manifest: string; seriesId: string } | null;
  sourceDownload?: { href: string; label: string } | null;
  plotMode?: "manhattan" | "qq";
  publicQq?: PublicQqSummary | null;
  publicQqStatus?: PublicQqStatus;
};

function explorer(overrides: Overrides = {}) {
  return (
    <PhenotypeExplorer
      trait="fan31_bmi"
      traitLabel="BMI"
      ancestry="all-mega"
      strata={overrides.strata ?? strata()}
      loci={overrides.loci ?? LOCI}
      cap={200}
      result={overrides.result === undefined ? ready() : overrides.result}
      initialFocus={overrides.focus ?? null}
      focusedLocus={overrides.focusedLocus}
      initialFocusStatus={overrides.initialFocusStatus}
      initialView={overrides.initialView}
      expectedSnapshot={overrides.expectedSnapshot}
      fullSeries={overrides.fullSeries}
      sourceDownload={overrides.sourceDownload}
      plotMode={overrides.plotMode}
      publicQq={overrides.publicQq}
      publicQqStatus={overrides.publicQqStatus}
      releaseId="rel-test"
      candidateProvenance={{ snapshotId: "snapshot-test", releaseKind: "live_fingerprint", sources: [] }}
      about={<p>about slot</p>}
    />
  );
}

function mount(overrides: Overrides = {}) {
  return render(explorer(overrides));
}

const inspector = () => screen.getByRole("complementary", { name: "Selected locus" });
/** The desktop table's body rows; the phone list and the header row are not counted. */
const tableRows = () => within(screen.getByRole("table", { name: "Candidate loci" })).getAllByRole("row").slice(1);
/** Where each locus sits in the table's default order, strongest first: the order of `LOCI`. */
const ROW = { POC5: 0, ADIPOQ: 1 } as const;
/** Where the last `router.replace` went. */
const replacedHref = () => new URL(navigation.replace.mock.lastCall![0], "http://localhost");
const minBox = () => screen.getByRole("textbox", { name: "Minimum source allele frequency" });
const maxBox = () => screen.getByRole("textbox", { name: "Maximum source allele frequency" });
/** Types a source-AF range into the two boxes and applies it. */
async function applyRange(user: ReturnType<typeof userEvent.setup>, from: string, to: string) {
  await user.clear(minBox());
  await user.type(minBox(), from);
  await user.clear(maxBox());
  await user.type(maxBox(), to);
  await user.click(screen.getByRole("button", { name: "Apply" }));
}
/**
 * Below 1100px the inspector is a sheet, and jsdom has no width, so it is one here: selecting a locus opens it and
 * moves focus to its close button. Let the drawing settle before driving its next pointer or keyboard interaction.
 */
const settleSheetFocus = () =>
  act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
/** A real pointer click on the plot's one dot: jsdom measures every box as 0, so the SVG's own coordinates are the pointer's. */
function clickDot(container: HTMLElement) {
  const dot = container.querySelector("svg circle[data-lead]");
  expect(dot).not.toBeNull();
  fireEvent.click(screen.getByRole("region", { name: /Manhattan plot for BMI/ }), {
    clientX: Number(dot!.getAttribute("cx")),
    clientY: Number(dot!.getAttribute("cy")),
  });
}
/** Whether `later` comes after `earlier` in document order. */
const follows =(earlier: Element, later: Element) => Boolean(earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING);

beforeEach(() => {
  navigation.search = "";
  navigation.replace.mockClear();
  navigation.push.mockClear();
  exportCalls.length = 0;
  window.history.replaceState(null, "", "/pheno/fan31_bmi");
});

describe("PhenotypeExplorer copied views", () => {
  it("copies committed filters, selection and table settings while a filter navigation is pending", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    mount();
    const push = vi.spyOn(history, "pushState"), replace = vi.spyOn(history, "replaceState");
    fireEvent.keyDown(screen.getByRole("region", { name: /Manhattan plot for BMI/ }), { key: "ArrowRight" });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search candidate loci" }), { target: { value: "ADIPOQ" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Sort loci" }), { target: { value: "gene" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Rows per page" }), { target: { value: "25" } });
    fireEvent.change(maxBox(), { target: { value: "0.5" } });
    // The AF edit has not been applied, and the pending SNV navigation has not returned.
    fireEvent.click(screen.getByRole("button", { name: "SNVs" }));
    expect(navigation.replace).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Copy current view" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const url = new URL(writeText.mock.calls[0][0]);
    expect(url.searchParams.get("afFilterPreset")).toBe("all:all");
    const restored = parsePhenotypeSharedView(url.searchParams);
    expect(restored.focus).toBe(LOCI[1].id);
    expect(restored.state).toEqual({ filter: { query: "ADIPOQ", sort: "gene" }, page: 1, pageSize: 25 });
    expect(restored.expectedSnapshot).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    expect(navigation.replace).toHaveBeenCalledTimes(1);
  });

  it("restores a copied table and selection, including a same-group client navigation", () => {
    const view = { filter: { query: "ADIPOQ", sort: "gene" as const }, page: 1, pageSize: 25 as const };
    const mounted = mount({ initialView: view, focus: LOCI[1].id });
    expect(screen.getByRole("searchbox", { name: "Search candidate loci" })).toHaveValue("ADIPOQ");
    expect(screen.getByRole("combobox", { name: "Sort loci" })).toHaveValue("gene");
    expect(screen.getByRole("combobox", { name: "Rows per page" })).toHaveValue("25");
    expect(within(inspector()).getByRole("heading", { level: 3 })).toHaveTextContent("16:52,927,104 C/G");
    mounted.rerender(explorer({ initialView: { ...view, filter: { query: "POC5", sort: "pval" } }, focus: LOCI[0].id }));
    expect(screen.getByRole("searchbox", { name: "Search candidate loci" })).toHaveValue("POC5");
    expect(within(inspector()).getByRole("heading", { level: 3 })).toHaveTextContent("5:154,176,115 A/T");
  });

  it("reports changed source results rather than claiming historical replay", () => {
    mount({ expectedSnapshot: "an-older-snapshot" });
    expect(screen.getByText(/source results have changed since this link was copied/)).toBeInTheDocument();
  });
});

describe("PhenotypeExplorer", () => {
  it("shows the strongest locus in the inspector until the reader picks another", () => {
    mount();
    expect(within(inspector()).getByRole("heading", { level: 3 })).toHaveTextContent("5:154,176,115 A/T");
    expect(within(inspector()).getByText("Genome-wide significant")).toBeInTheDocument();
  });

  it("selects from a table row, clicked or from the keyboard, and the plot's keys without ever writing to the address bar", async () => {
    mount();
    // Spied here, after `beforeEach` reset the address bar itself.
    const replaceState = vi.spyOn(window.history, "replaceState");
    const pushState = vi.spyOn(window.history, "pushState");
    const before = window.location.href;
    const user = userEvent.setup();
    const heading = () => within(inspector()).getByRole("heading", { level: 3 });

    await user.click(tableRows()[ROW.ADIPOQ]);
    expect(heading()).toHaveTextContent("16:52,927,104 C/G");
    await settleSheetFocus();

    within(tableRows()[2]).getByRole("button", { name: /^Inspect / }).focus();
    await user.keyboard("{Enter}");
    expect(heading()).toHaveTextContent("11:117,649,835 A/G");
    await settleSheetFocus();

    screen.getByRole("region", { name: /Manhattan plot for BMI/ }).focus();
    await user.keyboard("{ArrowRight}");
    expect(heading()).toHaveTextContent("19:41,046,952 A/AC");

    // Next's patched history calls cancel a navigation that is still loading, so there must be none.
    expect(replaceState).not.toHaveBeenCalled();
    expect(pushState).not.toHaveBeenCalled();
    expect(window.location.href).toBe(before);
    expect(window.location.search).toBe("");
    expect(navigation.replace).not.toHaveBeenCalled();
  });

  it("opens on a locus named by ?focus", () => {
    mount({ focus: "11:117649835:A:G" });
    expect(within(inspector()).getByRole("heading", { level: 3 })).toHaveTextContent("11:117,649,835 A/G");
  });

  it("says so, and shows the strongest locus, when the focus is not a locus of this stratum", () => {
    mount({ focus: "9:9:A:C" });
    expect(within(inspector()).getByRole("status")).toHaveTextContent("“9:9:A:C” is not a candidate locus in this stratum");
    expect(within(inspector()).getByRole("heading", { level: 3 })).toHaveTextContent("5:154,176,115 A/T");
  });

  it("marks the selected row and moves it when a row is activated from the keyboard", async () => {
    mount();
    const user = userEvent.setup();
    const rows = tableRows();
    expect(rows).toHaveLength(LOCI.length);
    for (const row of rows) {
      expect(row).not.toHaveAttribute("tabindex");
      expect(row).not.toHaveAttribute("aria-selected");
    }
    const inspectButton = within(rows[2]).getByRole("button", { name: /^Inspect / });
    inspectButton.focus();
    await user.keyboard("{Enter}");
    expect(tableRows()[2]).toHaveAttribute("aria-current", "true");
    expect(within(tableRows()[2]).getByRole("button", { name: /^Inspect / })).toHaveAttribute("aria-pressed", "true");
    expect(within(inspector()).getByRole("heading", { level: 3 })).toHaveTextContent("11:117,649,835 A/G");
  });

  it("steps to the next locus from the inspector and says where it is", async () => {
    mount();
    const user = userEvent.setup();
    expect(within(inspector()).getByText("1 of 4")).toBeInTheDocument();
    await user.click(within(inspector()).getByRole("button", { name: "Next locus" }));
    expect(within(inspector()).getByText("2 of 4")).toBeInTheDocument();
    expect(within(inspector()).getByRole("button", { name: "Previous locus" })).toBeEnabled();
  });

  it("filters the table by gene without touching the plot or the selection", async () => {
    mount();
    await userEvent.setup().type(screen.getByRole("searchbox", { name: "Search candidate loci" }), "poc5");
    expect(tableRows()).toHaveLength(1);
    expect(screen.getByText("Rows 1-1 of 1 matching loci")).toBeInTheDocument();
    expect(navigation.replace).not.toHaveBeenCalled();
  });

  it("says the search found nothing, instead of showing an empty table", async () => {
    mount();
    await userEvent.setup().type(screen.getByRole("searchbox", { name: "Search candidate loci" }), "zzzz");
    expect(screen.getByText("No candidate loci match your search.")).toBeInTheDocument();
    expect(screen.getByText("0 results")).toBeInTheDocument();
  });

  it("sorts a missing AF last", async () => {
    mount();
    await userEvent.setup().selectOptions(screen.getByRole("combobox", { name: "Sort loci" }), "af");
    const cells = tableRows().map((row) => within(row).getAllByRole("cell")[4].textContent);
    expect(cells[cells.length - 1]).toContain("—");
  });

  it("shows source AF once in the table, mobile row, and inspector when AF exceeds 0.5", () => {
    const { container } = mount();
    const table = screen.getByRole("table", { name: "Candidate loci" });
    expect(within(table).getByRole("columnheader", { name: /^AF$/ })).toBeInTheDocument();
    const frequencyCell = within(tableRows()[ROW.POC5]).getAllByRole("cell")[4];
    expect(frequencyCell.textContent).toBe("0.981");
    expect(within(inspector()).getByText("AF").closest("div")).toHaveTextContent("0.981");
    expect(container.querySelector("#candidate-loci ul")?.textContent).toContain("AF 0.981");
    expect(container.textContent).not.toMatch(/\bMAF\b/);
  });

  it("describes the plot to a screen-reader user, and tells them the table is exact", () => {
    mount();
    expect(screen.getByRole("region", { name: /Manhattan plot for BMI in All-mega: 3 genome-wide loci and 4 candidate loci/ })).toHaveAccessibleName(/the table lists every locus/);
  });

  it("steps through the loci with the arrow keys on the plot", async () => {
    mount();
    const user = userEvent.setup();
    screen.getByRole("region", { name: /Manhattan plot for BMI/ }).focus();
    await user.keyboard("{ArrowRight}");
    expect(within(inspector()).getByRole("heading", { level: 3 })).toHaveTextContent("16:52,927,104 C/G");
    await user.keyboard("{End}");
    expect(within(inspector()).getByRole("heading", { level: 3 })).toHaveTextContent("19:41,046,952 A/AC");
    await user.keyboard("{Home}");
    expect(within(inspector()).getByRole("heading", { level: 3 })).toHaveTextContent("5:154,176,115 A/T");
  });

  it("shows a missing source AF as a dash", async () => {
    mount({ focus: "19:41046952:A:AC" });
    const stat = within(inspector()).getByText("AF").closest("div")!;
    expect(stat).toHaveTextContent("—");
  });

  describe("a click on a dot", () => {
    /* The old PheWeb opened the regional plot from the dot; the reader asked for that not to happen here, because the
       inspector already has the button. A click selects, like every other way of picking a locus. */
    const DOT = { rsids: ["rs77"], geneName: "GENEA", nearestGenes: ["GENEA", "GENEB"], beta: 0.25, se: 0.02, af: 0.7, maf: 0.3 };

    it("selects a dot that is not a table locus in place, showing the row that dot carries, and never leaves the page", () => {
      window.history.replaceState(null, "", "/pheno/fan31_bmi?ancestry=all-mega&focus=5%3A154176115%3AA%3AT");
      const { container } = mount({ result: ready("all:all", { dot: DOT }) });
      const replaceState = vi.spyOn(window.history, "replaceState");
      const pushState = vi.spyOn(window.history, "pushState");
      const before = window.location.href;

      clickDot(container);

      const panel = within(inspector());
      expect(panel.getByRole("heading", { level: 3 })).toHaveTextContent("1:100 A/C");
      expect(panel.getByText("Genome-wide significant · non-lead")).toBeInTheDocument();
      // Nothing is "missing": the strongest locus is not shown in its place, with a note about the id.
      expect(panel.queryByRole("status")).not.toBeInTheDocument();
      expect(inspector()).toHaveAttribute("data-open", "true");
      // Everything the dot carries, with no trip to the server: all its nearest genes, as on the hover card.
      expect(panel.getByText(/rs77/)).toHaveTextContent("rs77 · Nearest gene: GENEA, GENEB");
      expect(panel.getByText("Effect (β)").closest("div")).toHaveTextContent("+0.2500");
      expect(panel.getByText("Standard error").closest("div")).toHaveTextContent("0.0200");
      expect(panel.getByText("AF").closest("div")).toHaveTextContent("0.700");
      expect(panel.getByText("Significant in locus").closest("div")).toHaveTextContent("1");

      expect(navigation.push).not.toHaveBeenCalled();
      expect(navigation.replace).not.toHaveBeenCalled();
      expect(replaceState).not.toHaveBeenCalled();
      expect(pushState).not.toHaveBeenCalled();
      expect(window.location.href).toBe(before);
    });

    it("leaves the way to the regional plot to the inspector, around the dot that was clicked", () => {
      const { container } = mount({ result: ready("all:all", { dot: DOT }) });
      clickDot(container);

      const href = new URL(within(inspector()).getByRole("link", { name: /Regional plot around this variant/ }).getAttribute("href")!, "http://localhost");
      expect(decodeURIComponent(href.pathname)).toBe("/region/fan31_bmi/1:1-200100");
      expect(href.searchParams.get("focus")).toBe("1:100:A:C");
      expect(href.searchParams.get("ancestry")).toBe("all-mega");
    });

    it("selects the table's own locus when the dot is one, so the inspector and the hover card read the same row", () => {
      const loci = [...LOCI, locus({ id: "1:100:A:C", p: 1e-8, genes: ["TABLEGENE"], sig: 7 })];
      const { container } = mount({ loci, result: ready("all:all", { dot: DOT }) });

      clickDot(container);

      const panel = within(inspector());
      expect(panel.getByRole("heading", { level: 3 })).toHaveTextContent("1:100 A/C");
      expect(panel.queryByText("Plotted variant, not a candidate locus")).not.toBeInTheDocument();
      expect(panel.getByText(/TABLEGENE/)).toBeInTheDocument();
      expect(panel.queryByText(/GENEB/)).not.toBeInTheDocument();
      const current = tableRows().filter((row) => row.getAttribute("aria-current") === "true");
      expect(current).toHaveLength(1);
      expect(current[0]).toHaveTextContent("TABLEGENE");
      expect(navigation.push).not.toHaveBeenCalled();
    });

    it("is replaced by the next pick: a table row selects its own locus, with no trace of the dot", async () => {
      const { container } = mount({ result: ready("all:all", { dot: DOT }) });
      clickDot(container);
      expect(within(inspector()).getByRole("heading", { level: 3 })).toHaveTextContent("1:100 A/C");

      await userEvent.setup().click(tableRows()[ROW.ADIPOQ]);

      expect(within(inspector()).getByRole("heading", { level: 3 })).toHaveTextContent("16:52,927,104 C/G");
      expect(within(inspector()).queryByText("Plotted variant, not a candidate locus")).not.toBeInTheDocument();
    });
  });

  it("does not open the regional plot from the table or the arrow keys: those select a locus in place", async () => {
    mount();
    const user = userEvent.setup();
    await user.click(tableRows()[ROW.ADIPOQ]);
    screen.getByRole("region", { name: /Manhattan plot for BMI/ }).focus();
    await user.keyboard("{ArrowRight}");
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("offers the regional plot of the selected locus in the inspector, and of each locus in the table", () => {
    mount({ focus: "5:154176115:A:T" });
    const fromInspector = within(inspector()).getByRole("link", { name: /Regional plot around this variant/ });
    const inspectorHref = new URL(fromInspector.getAttribute("href")!, "http://localhost");
    expect(decodeURIComponent(inspectorHref.pathname)).toBe("/region/fan31_bmi/5:153976115-154376115");
    expect(inspectorHref.searchParams.get("focus")).toBe("5:154176115:A:T");
    expect(inspectorHref.searchParams.get("ancestry")).toBe("all-mega");
    const inTable = screen.getAllByRole("link", { name: "Regional plot" });
    expect(inTable.length).toBeGreaterThan(0);
    expect(inTable.map((link) => new URL(link.getAttribute("href")!, "http://localhost").searchParams.get("focus"))).toContain("5:154176115:A:T");
  });

  it("links each nearest gene to its own page for this phenotype, with the locus selected", () => {
    mount();
    const geneLink = screen.getAllByRole("link", { name: "ADIPOQ" }).find((link) => link.getAttribute("href")?.startsWith("/gene/"));
    expect(geneLink).toBeDefined();
    const href = new URL(geneLink!.getAttribute("href")!, "http://localhost");
    expect(href.pathname).toBe("/gene/ADIPOQ");
    expect(href.searchParams.get("trait")).toBe("fan31_bmi");
    expect(href.searchParams.get("ancestry")).toBe("all-mega");
    expect(href.searchParams.get("focus")).toMatch(/^\d+:\d+:[ACGT]+:[ACGT]+$/);
  });
});

describe("a focus the page cannot show", () => {
  const note = () => within(inspector()).getByRole("status");

  it("says the stratum has no result for it when the server supplied none", () => {
    mount({
      focus: "9:9:A:C",
      result: ready("all:all", { focusStatus: { status: "unavailable", code: "variant_not_found", requestedVariantId: "9:9:A:C" } }),
    });
    expect(note()).toHaveTextContent("No result was supplied for “9:9:A:C” in this stratum, so the strongest locus is shown instead.");
    expect(within(inspector()).getByRole("heading", { level: 3 })).toHaveTextContent("5:154,176,115 A/T");
  });

  it("says the plot's filters exclude it when the server found it but filtered it out", () => {
    mount({
      focus: "9:9:A:C",
      result: ready("all:0.05-1", { focusStatus: { status: "ineligible", requestedVariantId: "9:9:A:C" } }),
    });
    expect(note()).toHaveTextContent("“9:9:A:C” is excluded by the plot’s current filters, so the strongest locus is shown instead.");
  });

  it("keeps the general wording when the server gave no verdict on it", () => {
    mount({ focus: "9:9:A:C", result: ready("all:all", { focusStatus: { status: "not_requested" } }) });
    expect(note()).toHaveTextContent("“9:9:A:C” is not a candidate locus in this stratum, so the strongest locus is shown instead.");
  });

  it("keeps the general wording when the plot could not be built, so there is no verdict to give", () => {
    mount({ focus: "9:9:A:C", result: { status: "unavailable", code: "source_not_supplied", metadata: null } });
    expect(note()).toHaveTextContent("“9:9:A:C” is not a candidate locus in this stratum, so the strongest locus is shown instead.");
  });

  it("lets a very long id wrap inside the rail instead of overflowing it", () => {
    const long = `7:1:A:${"ACGT".repeat(40)}`;
    mount({ focus: long });
    expect(within(note()).getByText(`“${long}”`)).toHaveClass("break-all");
  });

  it("says nothing when the focus is a locus of the stratum", () => {
    mount({ focus: "11:117649835:A:G" });
    expect(within(inspector()).queryByRole("status")).not.toBeInTheDocument();
  });
});

describe("the plot's filters", () => {
  it("applies a source-AF range through the router and keeps an eligible selection", async () => {
    navigation.search = "focus=5%3A154176115%3AA%3AT";
    mount({ focus: "5:154176115:A:T" });
    await applyRange(userEvent.setup(), "0.95", "1");
    const href = new URL(navigation.replace.mock.lastCall![0], "http://localhost");
    expect(href.searchParams.get("afFilterPreset")).toBe("all:custom:0.95:1");
    // The selected locus has source AF 0.981, so it stays focused.
    expect(href.searchParams.get("focus")).toBe("5:154176115:A:T");
  });

  it("carries the reader's explicit selection into a filter change, because the address bar does not", async () => {
    mount();
    const user = userEvent.setup();
    // POC5 is also the default locus: clicking it makes the choice explicit. AF 0.981 is inside 0.95-1.
    await user.click(tableRows()[ROW.POC5]);
    await settleSheetFocus();
    await applyRange(user, "0.95", "1");
    expect(replacedHref().searchParams.get("focus")).toBe("5:154176115:A:T");
  });

  it("carries no focus when the reader has only the default selection", async () => {
    mount();
    // The default locus is eligible under this band, so only the missing choice keeps `focus` out.
    await applyRange(userEvent.setup(), "0.95", "1");
    const href = replacedHref();
    expect(href.searchParams.get("afFilterPreset")).toBe("all:custom:0.95:1");
    expect(href.searchParams.has("focus")).toBe(false);
  });

  it("puts the reader's selection in place of a stale focus, and drops the removed chart selector's parameters", async () => {
    navigation.search = "ancestry=all-mega&plot=qq&qqRank=abc%3A1&focus=9%3A9%3AA%3AC";
    mount({ focus: "9:9:A:C" });
    const user = userEvent.setup();
    await user.click(tableRows()[ROW.ADIPOQ]);
    await settleSheetFocus();
    // ADIPOQ has source AF 0.421, so it stays eligible under this range.
    await applyRange(user, "0.05", "1");
    const href = replacedHref();
    expect(href.searchParams.get("afFilterPreset")).toBe("all:0.05-1");
    expect(href.searchParams.getAll("focus")).toEqual(["16:52927104:C:G"]);
    expect(href.searchParams.get("ancestry")).toBe("all-mega");
    expect(href.searchParams.has("plot")).toBe(false);
    expect(href.searchParams.has("qqRank")).toBe(false);
  });

  it("does not carry on a focus that matched nothing", async () => {
    navigation.search = "focus=9%3A9%3AA%3AC";
    mount({ focus: "9:9:A:C" });
    // The strongest locus shown instead is eligible under this band; the unmatched id must not ride along.
    await applyRange(userEvent.setup(), "0.95", "1");
    expect(replacedHref().searchParams.has("focus")).toBe(false);
  });

  it("drops the selection from a filter change that would exclude it", async () => {
    mount();
    const user = userEvent.setup();
    await user.click(tableRows()[ROW.ADIPOQ]);
    await settleSheetFocus();
    // Source AF 0.421 is outside 0.01-0.05.
    await applyRange(user, "0.01", "0.05");
    expect(replacedHref().searchParams.has("focus")).toBe(false);
  });

  it("drops a high-AF focus when only its separately supplied MAF matches the range", async () => {
    mount({ focus: LOCI[ROW.POC5].id });
    await applyRange(userEvent.setup(), "0.01", "0.05");
    expect(LOCI[ROW.POC5]).toMatchObject({ af: 0.981, maf: 0.019 });
    expect(replacedHref().searchParams.has("focus")).toBe(false);
  });

  it("has no chromosome chips: the plot always shows the whole genome", () => {
    mount();
    expect(screen.getByRole("heading", { name: "Manhattan plot" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Zoom to chromosome" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Zoom to chromosome/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "All chromosomes" })).not.toBeInTheDocument();
  });

  it("states the whole genome as the window of the exported plot image", () => {
    // jsdom measures nothing, and the PNG export is only offered once the plot has reported its size.
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
    mount();
    expect(exportCalls.at(-1)?.visibleWindow).toBe("whole genome");
  });

  it("keeps plot-data exports reachable when the public summary hides full-series filters", async () => {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
    mount({ result: ready("all:all", { publicSummary: true }) });
    expect(screen.queryByRole("group", { name: "Variant class" })).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: "Plot data" }));
    expect(screen.getByRole("menu", { name: "Plot data" })).toBeInTheDocument();
    expect(screen.getAllByRole("menuitem").length).toBeGreaterThan(0);
    expect(screen.getByText("Source-reported points and summary ranges. Counts for ranges remain unknown.")).toBeInTheDocument();
  });

  it("has no answer block: no headline sentence, no strongest-loci chips and no lead-signal list", () => {
    mount();
    expect(screen.queryByRole("heading", { name: /genome-wide loc/ })).not.toBeInTheDocument();
    expect(screen.queryByText("Strongest loci")).not.toBeInTheDocument();
    expect(screen.queryByText("Lead signal by ancestry")).not.toBeInTheDocument();
  });

  it("sets the table below the Manhattan plot", () => {
    mount();
    const plot = screen.getByRole("heading", { name: "Manhattan plot" });
    const table = screen.getByRole("heading", { name: "Top loci" });
    expect(follows(plot, table)).toBe(true);
  });

  it("falls back to the existing workspace, with its recovery, when the plot cannot be built", () => {
    navigation.search = "csq=lof";
    mount({ result: { status: "unavailable", code: "source_not_supplied", metadata: null } });
    const recovery = screen.getByRole("button", { name: "Reset to All" });
    expect(recovery).toBeInTheDocument();
    // The table does not depend on the plot, so it is still there...
    expect(tableRows()).toHaveLength(LOCI.length);
    // ...below whatever stands in the plot's place.
    expect(follows(recovery, screen.getByRole("heading", { name: "Top loci" }))).toBe(true);
  });
});

describe("the source-AF range", () => {
  const group = () => screen.getByRole("group", { name: "AF" });

  it("starts at the whole range, which is no filter, with no preset buttons and nothing to apply or reset", () => {
    mount();
    expect(minBox()).toHaveValue("0");
    expect(maxBox()).toHaveValue("1");
    expect(within(group()).getAllByRole("textbox")).toHaveLength(2);
    // The band chips and "Custom…" are gone: the two boxes are the whole control.
    expect(within(group()).queryAllByRole("button")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Custom…" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "< 0.005" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Apply" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reset" })).not.toBeInTheDocument();
    expect(screen.queryByText(/variants with no AF/i)).not.toBeInTheDocument();
  });

  it("changes nothing until the reader applies, and applies exactly what was typed", async () => {
    mount();
    const user = userEvent.setup();
    await user.clear(minBox());
    await user.type(minBox(), "0.02");
    expect(navigation.replace).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(navigation.replace).toHaveBeenCalledTimes(1);
    expect(replacedHref().searchParams.get("afFilterPreset")).toBe("all:custom:0.02:1");
  });

  it.each<[string, () => HTMLElement, string, string]>([
    ["minimum", minBox, "0.02", "all:custom:0.02:1"],
    ["maximum", maxBox, "0.3", "all:custom:0:0.3"],
  ])("applies on Enter from the %s box", async (_which, box, value, preset) => {
    mount();
    const user = userEvent.setup();
    await user.clear(box());
    await user.type(box(), `${value}{Enter}`);
    expect(replacedHref().searchParams.get("afFilterPreset")).toBe(preset);
  });

  it("offers Apply only while what is typed differs from what is applied", async () => {
    mount();
    const user = userEvent.setup();
    await user.type(maxBox(), ".0"); // "1.0": the same number as 1
    expect(screen.queryByRole("button", { name: "Apply" })).not.toBeInTheDocument();
    await user.type(maxBox(), "1"); // "1.01": past the ceiling, so Apply is there to report the error
    expect(screen.getByRole("button", { name: "Apply" })).toBeInTheDocument();
  });

  it("does not navigate when the form is submitted with nothing new to apply", () => {
    mount();
    // No button offers it, but a script or a keyboard's Go key can still submit the form.
    fireEvent.submit(minBox().closest("form")!);
    expect(navigation.replace).not.toHaveBeenCalled();
  });

  it("reads a fixed source-AF band as its two bounds", () => {
    mount({ result: ready("all:0.01-0.05") });
    expect(minBox()).toHaveValue("0.01");
    expect(maxBox()).toHaveValue("0.05");
    expect(screen.getByRole("button", { name: "Reset" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Apply" })).not.toBeInTheDocument();
  });

  it("marks an applied range, says what it leaves out, and offers the way back", () => {
    mount({ result: ready("all:custom:0.02:0.3") });
    expect(minBox()).toHaveValue("0.02");
    expect(maxBox()).toHaveValue("0.3");
    // The caveat sits in the footnote, not beside the boxes, where it would push the toolbar onto a second row.
    expect(screen.getByText(/An AF range leaves out variants with no AF\./)).toBeInTheDocument();
    // The exact interval, for a reader who hears it rather than sees it.
    expect(minBox()).toHaveAccessibleDescription("Showing 0.02 ≤ AF < 0.3. Variants with no AF are excluded.");
    expect(maxBox()).toHaveAccessibleDescription("Showing 0.02 ≤ AF < 0.3. Variants with no AF are excluded.");
    expect(screen.getByRole("button", { name: "Reset" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Apply" })).not.toBeInTheDocument();
  });

  it("swaps Reset for Apply while an applied range is being edited, and back when the edit is undone", async () => {
    mount({ result: ready("all:custom:0.02:0.3") });
    const user = userEvent.setup();
    expect(screen.getByRole("button", { name: "Reset" })).toBeInTheDocument();
    await user.clear(maxBox());
    await user.type(maxBox(), "0.4");
    // One slot: the two side by side would not fit beside the other filters, and the toolbar would wrap.
    expect(screen.getByRole("button", { name: "Apply" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reset" })).not.toBeInTheDocument();
    await user.clear(maxBox());
    await user.type(maxBox(), "0.3");
    expect(screen.queryByRole("button", { name: "Apply" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reset" })).toBeInTheDocument();
  });

  it("resets to All from a range, keeping the variant class", async () => {
    mount({ result: ready("snv:custom:0.02:0.3") });
    await userEvent.setup().click(screen.getByRole("button", { name: "Reset" }));
    expect(replacedHref().searchParams.get("afFilterPreset")).toBe("snv:all");
  });

  it("returns to All when the whole range is typed back in", async () => {
    mount({ result: ready("all:custom:0.02:0.3") });
    await applyRange(userEvent.setup(), "0", "1");
    expect(replacedHref().searchParams.get("afFilterPreset")).toBe("all:all");
  });

  it("keeps the applied range when the variant class changes", async () => {
    mount({ result: ready("all:custom:0.02:0.3") });
    await userEvent.setup().click(screen.getByRole("button", { name: "SNVs" }));
    expect(replacedHref().searchParams.get("afFilterPreset")).toBe("snv:custom:0.02:0.3");
  });

  it("does not nag while the reader types, and says what is wrong when they leave", async () => {
    mount();
    const user = userEvent.setup();
    await user.clear(maxBox());
    await user.type(maxBox(), "1.1");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(maxBox()).toHaveAttribute("aria-invalid", "false");

    await user.click(document.body);
    expect(screen.getByRole("alert")).toHaveTextContent("Enter numbers from 0 to 1.");
    expect(maxBox()).toHaveAttribute("aria-invalid", "true");
    expect(minBox()).toHaveAttribute("aria-invalid", "false"); // the minimum, 0, is fine: only the box at fault is marked
    expect(maxBox()).toHaveAccessibleDescription("Enter numbers from 0 to 1.");
    expect(navigation.replace).not.toHaveBeenCalled();

    // Typing again takes the message away until the next time they leave.
    await user.type(maxBox(), "{Backspace}");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("marks the box that is not a number, and both boxes when the numbers are in the wrong order", async () => {
    mount();
    const user = userEvent.setup();
    await user.clear(minBox());
    await user.type(minBox(), "x");
    await user.click(document.body);
    expect(minBox()).toHaveAttribute("aria-invalid", "true");
    expect(maxBox()).toHaveAttribute("aria-invalid", "false");

    await user.clear(minBox());
    await user.type(minBox(), "0.4");
    await user.clear(maxBox());
    await user.type(maxBox(), "0.2");
    await user.click(document.body);
    expect(minBox()).toHaveAttribute("aria-invalid", "true");
    expect(maxBox()).toHaveAttribute("aria-invalid", "true");
  });

  it("says nothing when the reader tabs from one box to the other", async () => {
    mount();
    const user = userEvent.setup();
    await user.clear(minBox());
    await user.type(minBox(), "x");
    await user.tab();
    expect(maxBox()).toHaveFocus();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("refuses a range whose minimum is not below its maximum, and says so on Apply", async () => {
    mount();
    const user = userEvent.setup();
    await user.clear(minBox());
    await user.type(minBox(), "0.3");
    await user.clear(maxBox());
    await user.type(maxBox(), "0.1");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByRole("alert")).toHaveTextContent("The minimum must be below the maximum.");
    expect(navigation.replace).not.toHaveBeenCalled();
  });

  it("lapses what was typed when the applied range changes underneath it", () => {
    const view = mount({ result: ready("all:custom:0.02:0.05") });
    expect(minBox()).toHaveValue("0.02");
    fireEvent.change(minBox(), { target: { value: "0.3" } });
    expect(minBox()).toHaveValue("0.3");
    view.rerender(explorer({ result: ready("all:custom:0.1:0.2") }));
    expect(minBox()).toHaveValue("0.1");
    expect(maxBox()).toHaveValue("0.2");
    // A new edit starts from the new range, not from what had been typed against the old one.
    fireEvent.change(maxBox(), { target: { value: "0.4" } });
    expect(minBox()).toHaveValue("0.1");
  });

  it.each<[string, () => HTMLElement, string]>([
    ["minimum", minBox, "0.02"],
    ["maximum", maxBox, "0.3"],
  ])("puts the reader back in the %s box they applied from once the plot has updated", async (_which, box, value) => {
    mount();
    const user = userEvent.setup();
    // What a browser does when the fieldset around the toolbar is disabled for the update: focus silently goes to the page.
    navigation.replace.mockImplementationOnce(() => {
      (document.activeElement as HTMLElement).blur();
    });
    await user.clear(box());
    await user.type(box(), `${value}{Enter}`);
    expect(navigation.replace).toHaveBeenCalledTimes(1);
    expect(box()).toHaveFocus();
  });

  it("does not take focus back from a control the reader moved on to while it updated", async () => {
    mount();
    const user = userEvent.setup();
    navigation.replace.mockImplementationOnce(() => {
      screen.getByRole("button", { name: "Indels" }).focus();
    });
    await user.clear(maxBox());
    await user.type(maxBox(), "0.3{Enter}");
    expect(screen.getByRole("button", { name: "Indels" })).toHaveFocus();
  });
});

describe("the consequence filter", () => {
  it("is drawn inside the visualization tokens it is styled with, which are undefined outside them", () => {
    mount({ result: ready("all:all", { consequenceAvailable: true }) });
    const group = screen.getByRole("group", { name: "Consequence" });
    expect(within(group).getAllByRole("radio")).toHaveLength(3);
    expect(group.closest(".viz-next")).not.toBeNull();
  });

  it("is replaced by a plain note when the release has no consequence annotations", () => {
    mount();
    expect(screen.getByText("Not annotated in this release")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Consequence" })).not.toBeInTheDocument();
  });
});

describe("focus eligibility across consequence-aware filter transitions", () => {
  it("keeps a plotted stop-gained variant at AF 0.8 focused when changing AF under LOF", async () => {
    navigation.search = "csq=lof";
    const { container } = mount({ result: ready("all:all", {
      consequenceAvailable: true, consequenceCategory: "lof", dot: { af: .8, consequence: "stop_gained" },
    }) });
    clickDot(container);
    await settleSheetFocus();
    await applyRange(userEvent.setup(), "0.79", "0.81");
    expect(replacedHref().searchParams.get("focus")).toBe("1:100:A:C");
    expect(replacedHref().searchParams.get("csq")).toBe("lof");
    expect(replacedHref().searchParams.get("afFilterPreset")).toBe("all:custom:0.79:0.81");
  });
  it("uses exact selected evidence when the focused variant is outside the retained plot", async () => {
    navigation.search = "csq=lof&focus=2:200:A:G";
    mount({ focus: "2:200:A:G", result: ready("all:all", {
      consequenceAvailable: true, consequenceCategory: "lof",
      focusStatus: { status: "ready", requestedVariantId: "2:200:A:G", retainedInPlot: false },
      selectedEvidence: {
        associationId: null, associationRecordCount: null, sourceRank: null, sourceRecordNumber: null,
        variantId: "2:200:A:G", chrom: "2", pos: 200, ref: "A", alt: "G", pval: 1e-8,
        beta: null, se: null, af: .8, maf: .15, geneName: null, consequence: "stop_gained",
      },
    }) });
    await applyRange(userEvent.setup(), "0.79", "0.81");
    expect(replacedHref().searchParams.get("focus")).toBe("2:200:A:G");
    expect(replacedHref().searchParams.get("csq")).toBe("lof");
  });
  it("drops a focused missense variant when switching to LOF", async () => {
    const { container } = mount({ result: ready("all:all", {
      consequenceAvailable: true, dot: { af: .8, consequence: "missense_variant" },
    }) });
    clickDot(container);
    await settleSheetFocus();
    await userEvent.setup().click(screen.getByRole("radio", { name: "High-impact / pLoF" }));
    expect(replacedHref().searchParams.has("focus")).toBe(false);
    expect(replacedHref().searchParams.get("csq")).toBe("lof");
  });
});

describe("Phase 2B explorer regressions", () => {
  it("exposes a dedicated Loci provenance · JSON export action for the .metadata.json manifest", async () => {
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:prov");
    const clicked: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this.download);
    });
    mount();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Export" }));
    await user.click(screen.getByRole("menuitem", { name: "Loci provenance · JSON" }));
    await waitFor(() => expect(clicked).toEqual(["fan31_bmi-all-mega-candidate-loci.metadata.json"]));
    createObjectURL.mockRestore();
    click.mockRestore();
  });

  it("does not display a false missing-locus warning when a filter strips ?focus= for a previously fetched non-table variant", () => {
    const fetchedEvidence = {
      associationId: null, associationRecordCount: null, sourceRank: null, sourceRecordNumber: null,
      variantId: "2:200:A:G", chrom: "2", pos: 200, ref: "A", alt: "G", pval: 1e-5,
      beta: 0.12, se: 0.03, af: 0.8, maf: 0.2, geneName: "G2", consequence: "missense_variant",
    };
    const mounted = mount({
      focus: "2:200:A:G",
      result: ready("all:all", {
        focusStatus: { status: "ready", requestedVariantId: "2:200:A:G", retainedInPlot: false },
        selectedEvidence: fetchedEvidence,
      }),
    });
    expect(within(inspector()).getByRole("heading", { level: 3 })).toHaveTextContent("2:200 A/G");
    expect(within(inspector()).queryByRole("status")).not.toBeInTheDocument();

    // Filter change excludes 2:200:A:G and strips ?focus= on soft navigation.
    mounted.rerender(explorer({ focus: null, result: ready("all:0.01-0.05") }));
    expect(within(inspector()).queryByRole("status")).not.toBeInTheDocument();
    expect(within(inspector()).getByRole("heading", { level: 3 })).toHaveTextContent("5:154,176,115 A/T");
  });

  it("reconciles non-shared initialFocus changes on soft navigation without resetting table filters", async () => {
    const mounted = mount({ focus: null });
    const user = userEvent.setup();
    await user.type(screen.getByRole("searchbox", { name: "Search candidate loci" }), "POC5");
    mounted.rerender(explorer({ focus: LOCI[2].id }));
    expect(within(inspector()).getByRole("heading", { level: 3 })).toHaveTextContent("11:117,649,835 A/G");
    expect(screen.getByRole("searchbox", { name: "Search candidate loci" })).toHaveValue("POC5");

    mounted.rerender(explorer({ focus: null }));
    expect(within(inspector()).getByRole("heading", { level: 3 })).toHaveTextContent("5:154,176,115 A/T");
  });

  it("jumps directly to the locus's page in the unfiltered table and smoothly scrolls the focused row on Locate in table without double-scrolling", async () => {
    vi.useFakeTimers();
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const scrollIntoView = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
    try {
      const twelve = [
        ...LOCI,
        ...Array.from({ length: 8 }, (_, index) =>
          locus({ id: `3:${10_000 + index}:A:G`, p: 5e-7 + index * 1e-8, genes: [`GENE${index + 5}`] }),
        ),
      ];
      const target = twelve[11]; // index 11 -> page 2 of 2 (pageSize 10)
      mount({ loci: twelve, focus: target.id });
      fireEvent.change(screen.getByRole("searchbox", { name: "Search candidate loci" }), { target: { value: "POC5" } });
      expect(within(inspector()).getByText("Not in the table’s rows")).toBeInTheDocument();

      fireEvent.click(within(inspector()).getByRole("button", { name: "Locate in table" }));
      expect(screen.getByRole("searchbox", { name: "Search candidate loci" })).toHaveValue("");
      expect(screen.getByText("2 / 2")).toBeInTheDocument();
      expect(within(inspector()).getByText("12 of 12")).toBeInTheDocument();

      vi.advanceTimersByTime(50);
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest", behavior: "smooth" });
      expect(scrollTo).not.toHaveBeenCalled();
    } finally {
      scrollIntoView.mockRestore();
      scrollTo.mockRestore();
      vi.useRealTimers();
    }
  });

  it("hides Locate in table for non-table plotted variants and keeps a Close button when no locus is selected", () => {
    const { container, unmount } = mount({ result: ready("all:all", { dot: { geneName: "GENEA", nearestGenes: ["GENEA"] } }) });
    clickDot(container);
    expect(within(inspector()).getByText("Genome-wide significant · non-lead")).toBeInTheDocument();
    expect(within(inspector()).queryByRole("button", { name: "Locate in table" })).not.toBeInTheDocument();
    unmount();

    mount({ loci: [], focus: null });
    expect(within(inspector()).getByText("No candidate locus selected.")).toBeInTheDocument();
    expect(within(inspector()).getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  it("exposes nearest-gene links inside the inspector and renders sig === 0 as 0 in the loci table", () => {
    const zeroSig = [
      locus({ id: "5:154176115:A:T", p: 4e-7, genes: ["POC5", "ANKDD1B"], sig: 0 }),
      locus({ id: "16:52927104:C:G", p: 5e-7, genes: ["ADIPOQ"], sig: null }),
    ];
    mount({ loci: zeroSig });
    const geneLink = within(inspector()).getByRole("link", { name: "POC5" });
    const href = new URL(geneLink.getAttribute("href")!, "http://localhost");
    expect(href.pathname).toBe("/gene/POC5");
    expect(href.searchParams.get("trait")).toBe("fan31_bmi");
    expect(href.searchParams.get("ancestry")).toBe("all-mega");
    expect(href.searchParams.get("focus")).toBe("5:154176115:A:T");

    const rows = tableRows();
    expect(within(rows[0]).getAllByRole("cell")[5]).toHaveTextContent("0");
    expect(within(rows[1]).getAllByRole("cell")[5]).toHaveTextContent("—");
  });

  it("disables Copy current view when plot evidence is not ready", () => {
    mount({ result: { status: "unavailable", code: "series_missing", metadata: null } });
    expect(screen.getByRole("button", { name: "Copy current view" })).toBeDisabled();
  });

  it("prefers an ok stratum over a null stratum for the Compare link and uses focusRing and sm:min-h-[38px]", () => {
    mount({
      strata: strata({
        bangladesh: { status: "null", lead: null, genomeWide: 0, candidate: 0 },
        pakistan: { status: "ok" },
      }),
    });
    const compare = screen.getByRole("link", { name: "Compare analysis groups" });
    const href = new URL(compare.getAttribute("href")!, "http://localhost");
    expect(href.searchParams.get("left")).toBe("all-mega");
    expect(href.searchParams.get("right")).toBe("pakistan");
    expect(compare).toHaveClass("sm:min-h-[38px]");
    expect(compare.className).toContain("focus-visible:ring-2");
  });

  it("clears a stale external plot-point selection when a plot filter excludes it so Copy current view omits ?focus=", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const mounted = mount({
      result: ready("all:all", { dot: { geneName: "EXTGENE", nearestGenes: ["EXTGENE"], af: 0.4 } }),
    });
    clickDot(mounted.container);
    expect(within(inspector()).getByRole("heading", { level: 3 })).toHaveTextContent("1:100 A/C");
    expect(within(inspector()).getByText("Genome-wide significant · non-lead")).toBeInTheDocument();

    // Filter changes and the external dot 1:100:A:C is no longer present in the new plot points.
    mounted.rerender(
      explorer({
        focus: null,
        result: ready("all:0.01-0.05", { dot: { variantId: "2:200:G:T", chrom: "2", pos: 200, ref: "G", alt: "T", af: 0.02 } }),
      }),
    );

    expect(within(inspector()).getByRole("heading", { level: 3 })).toHaveTextContent("5:154,176,115 A/T");
    expect(within(inspector()).queryByText("Genome-wide significant · non-lead")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Copy current view" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = new URL(writeText.mock.calls[0][0]);
    expect(copied.searchParams.get("focus")).not.toBe("1:100:A:C");
  });

  it("surfaces visible export alerts when client saveFile, study download, or full-series endpoints fail", async () => {
    const user = userEvent.setup();
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
      throw new Error("Blob URL quota exceeded");
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(
        JSON.stringify({
          error: "source_changed",
          message: "The supplied association file changed. Refresh the phenotype page and download the current series.",
        }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      ),
    );
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    try {
      mount({
        fullSeries: {
          data: "/api/visualizations/series/export?trait=fan31_bmi&ancestry=all-mega&file=series-id&format=gz",
          manifest: "/api/visualizations/series/export?trait=fan31_bmi&ancestry=all-mega&file=series-id&format=json",
          seriesId: "series-id",
        },
        sourceDownload: { href: "http://insecure.example/data.tsv.gz", label: "Study summary · TSV" },
      });

      await user.click(screen.getByRole("button", { name: "Export" }));
      const csvItem = screen.getByRole("menuitem", { name: "Loci · CSV" });
      expect(csvItem).toHaveClass("focus-visible:ring-2", "focus-visible:ring-inset", "focus-visible:ring-[#584199]");
      await user.click(csvItem);
      const errorAlert = await screen.findByRole("alert");
      expect(errorAlert).toHaveTextContent("Blob URL quota exceeded");
      expect(within(errorAlert).getByRole("button", { name: "Dismiss export error" })).toHaveClass("min-h-11", "sm:min-h-7");

      await user.click(screen.getByRole("button", { name: "Export" }));
      await user.click(screen.getByRole("menuitem", { name: "Study summary · TSV" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(/safe HTTPS URL/i);

      await user.click(screen.getByRole("button", { name: "Export" }));
      await user.click(screen.getByRole("menuitem", { name: "Full supplied series · TSV.GZ" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(/supplied association file changed/i);
      expect(click).not.toHaveBeenCalled();

      await user.click(screen.getByRole("button", { name: "Export" }));
      await user.click(screen.getByRole("menuitem", { name: "Full series provenance · JSON" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(/supplied association file changed/i);
    } finally {
      createObjectURL.mockRestore();
      fetchSpy.mockRestore();
      click.mockRestore();
    }
  });

  it("exposes aria-sort on sortable LociTable headers and handles duplicate genes without key warnings", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const dupLoci = [locus({ id: "1:500:A:G", p: 1e-9, genes: ["HBB", "HBB"] }), ...LOCI.slice(1)];
      mount({ loci: dupLoci });
      const table = screen.getByRole("table", { name: "Candidate loci" });
      const geneHeader = within(table).getByRole("columnheader", { name: "Nearest gene" });
      const pvalHeader = within(table).getByRole("columnheader", { name: "P-value" });
      const afHeader = within(table).getByRole("columnheader", { name: "AF" });

      expect(pvalHeader).toHaveAttribute("aria-sort", "ascending");
      expect(geneHeader).not.toHaveAttribute("aria-sort");
      expect(afHeader).not.toHaveAttribute("aria-sort");

      const user = userEvent.setup();
      await user.selectOptions(screen.getByRole("combobox", { name: "Sort loci" }), "gene");
      expect(geneHeader).toHaveAttribute("aria-sort", "ascending");
      expect(pvalHeader).not.toHaveAttribute("aria-sort");

      await user.selectOptions(screen.getByRole("combobox", { name: "Sort loci" }), "af");
      expect(afHeader).toHaveAttribute("aria-sort", "descending");
      expect(geneHeader).not.toHaveAttribute("aria-sort");

      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  it("upgrades the inspector's 6th stat tile for case/control AF + consequence chip, consequence-only, MAF-only, and scopes the sticky grid above About", () => {
    const rich = [
      locus({
        id: "6:31321100:T:C",
        p: 0,
        genes: ["HLA-B"],
        rsids: ["rs7748141"],
        beta: 2.2,
        se: 0,
        af: 0.15,
        caseAf: 0.42,
        controlAf: 0.14,
        consequence: "intergenic_variant",
        sig: null,
      }),
      locus({
        id: "2:100:A:G",
        p: 1e-10,
        genes: ["CTLA4"],
        af: 0.22,
        consequence: "missense_variant",
      }),
      locus({
        id: "3:200:C:T",
        p: 1e-9,
        genes: ["IL21"],
        af: null,
        maf: 0.08,
      }),
    ];

    const first = mount({ loci: rich, result: ready("all:all", { publicSummary: true }) });
    const panel = within(inspector());
    expect(panel.getByText("Genome-wide significant")).toBeInTheDocument();
    expect(panel.getByText("Intergenic variant")).toBeInTheDocument();
    expect(panel.getByText("Case / Control AF").closest("div")).toHaveTextContent("0.420 / 0.140");
    expect(panel.getByText("Standard error").closest("div")).toHaveTextContent("—");
    expect(panel.getByText("Effect direction follows source allele orientation (effect allele unverified).")).toBeInTheDocument();
    expect(screen.getByText("All-mega · 500 reported variants · precomputed summary")).toBeInTheDocument();
    expect(screen.getByText("Precomputed summary — dots mark reported variants, faint ranges show binned background variants.")).toBeInTheDocument();
    // Mobile loci cards use superscript PValueText matching desktop typography.
    const mobileListText = first.container.querySelector("#candidate-loci ul")?.textContent?.replace(/\s/g, " ") ?? "";
    expect(mobileListText).toContain("< 10−308");
    expect(mobileListText).toContain("1.00×10−10");
    expect(mobileListText).not.toContain("1e−308");
    // About sits outside the 2-column sticky inspector grid so the inspector unsticks before About.
    const aboutEl = screen.getByText("about slot");
    expect(inspector().parentElement).not.toContainElement(aboutEl);
    expect(follows(inspector(), aboutEl)).toBe(true);
    first.unmount();

    const second = mount({ loci: rich, focus: "2:100:A:G" });
    expect(within(inspector()).getByText("Consequence").closest("div")).toHaveTextContent("Missense variant");
    second.unmount();

    const third = mount({ loci: rich, focus: "3:200:C:T" });
    const thirdPanel = within(inspector());
    expect(thirdPanel.getByText("MAF").closest("div")).toHaveTextContent("0.080");
    expect(thirdPanel.queryByText("AF")).not.toBeInTheDocument();
    expect(thirdPanel.getByText("Position (GRCh38)").closest("div")).toHaveTextContent("chr3:200");
    third.unmount();
  });

  it("promotes MAF into slot 4 without an empty AF tile while keeping Consequence in slot 6", () => {
    const mafWithConsequence = [
      locus({
        id: "4:55500:G:A",
        p: 2e-11,
        genes: ["KIT"],
        af: null,
        maf: 0.125,
        consequence: "missense_variant",
      }),
    ];
    mount({ loci: mafWithConsequence });
    const panel = within(inspector());
    expect(panel.queryByText("AF")).not.toBeInTheDocument();
    expect(panel.getByText("MAF").closest("div")).toHaveTextContent("0.125");
    expect(panel.getByText("Consequence").closest("div")).toHaveTextContent("Missense variant");
  });

  it("uses an h2 eyebrow heading, solid primary action styling, 44px mobile Locate button, and QQ-mode context cue in the inspector", () => {
    const manhattanView = mount();
    const panel = within(inspector());
    expect(panel.getByRole("heading", { level: 2, name: "Selected locus" })).toBeInTheDocument();
    expect(panel.getByRole("heading", { level: 3 })).toHaveTextContent("5:154,176,115 A/T");
    expect(panel.queryByText(/from loci table/i)).not.toBeInTheDocument();

    const primaryAction = panel.getByRole("link", { name: /Regional plot around this variant/ });
    expect(primaryAction).toHaveClass("bg-[#584199]", "text-white", "border-[#584199]", "hover:bg-[#4a3783]");
    const secondaryAction = panel.getByRole("link", { name: /This variant across all phenotypes/ });
    expect(secondaryAction).toHaveClass("bg-white", "border-[#e2e4e8]");

    const locateBtn = panel.getByRole("button", { name: "Locate in table" });
    expect(locateBtn).toHaveClass("min-h-11", "sm:min-h-8");

    // Variant class segmented control does not clip focus rings with overflow-hidden.
    const variantClassGroup = screen.getByRole("group", { name: "Variant class" });
    expect(variantClassGroup.className).not.toContain("overflow-hidden");
    for (const button of within(variantClassGroup).getAllByRole("button")) {
      expect(button.className).toContain("focus-visible:relative");
      expect(button.className).toContain("focus-visible:z-10");
    }
    manhattanView.unmount();

    const qqView = mount({ plotMode: "qq", publicQq: { count: 1000, lambda: 1.02 } });
    const qqPanel = within(inspector());
    expect(qqPanel.getByRole("heading", { level: 2, name: "Selected locus" })).toBeInTheDocument();
    expect(qqPanel.getByText("· from loci table")).toBeInTheDocument();
    qqView.unmount();

    // Empty inspector state also promotes the eyebrow to h2 and shows the QQ-mode cue.
    mount({ loci: [], plotMode: "qq", publicQq: null });
    const emptyPanel = within(inspector());
    expect(emptyPanel.getByRole("heading", { level: 2, name: "Selected locus" })).toBeInTheDocument();
    expect(emptyPanel.getByText("· from loci table")).toBeInTheDocument();
  });

  it("surfaces Plot · PNG (2×) directly in PlotCard's Plot data export menu", async () => {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
    mount();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Plot data" }));
    const menu = screen.getByRole("menu", { name: "Plot data" });
    expect(within(menu).getByRole("menuitem", { name: "Plot · PNG (2×)" })).toBeInTheDocument();
  });

  it("unifies Plot keyboard navigation with sorted/filtered table order and falls back to all loci when search is empty", async () => {
    mount();
    const user = userEvent.setup();
    // Sort alphabetically by gene: ADIPOQ, APOA5/ZPR1, POC5, POMC
    await user.selectOptions(screen.getByRole("combobox", { name: "Sort loci" }), "gene");
    const plotRegion = screen.getByRole("region", { name: /Manhattan plot for BMI/ });
    plotRegion.focus();
    await user.keyboard("{Home}");
    expect(within(inspector()).getByRole("heading", { level: 3 })).toHaveTextContent("16:52,927,104 C/G"); // ADIPOQ
    await user.keyboard("{ArrowRight}");
    expect(within(inspector()).getByRole("heading", { level: 3 })).toHaveTextContent("11:117,649,835 A/G"); // APOA5
    // Inspector Next steps in the exact same order to POC5.
    await user.click(within(inspector()).getByRole("button", { name: "Next locus" }));
    expect(within(inspector()).getByRole("heading", { level: 3 })).toHaveTextContent("5:154,176,115 A/T"); // POC5

    // When search matches 0 rows, Plot arrow keys fall back to all loci so keyboard stepping never dead-ends.
    await user.type(screen.getByRole("searchbox", { name: "Search candidate loci" }), "zzzz");
    plotRegion.focus();
    await user.keyboard("{End}");
    expect(within(inspector()).getByRole("heading", { level: 3 })).toHaveTextContent("19:41,046,952 A/AC");
  });

  it("auto-paginates LociTable on Plot keyboard stepping, Plot dot clicks, and Inspector Next/Prev", async () => {
    const twelve = [
      ...LOCI,
      ...Array.from({ length: 8 }, (_, index) =>
        locus({ id: `1:${10_000 + index}:A:G`, p: 5e-7 + index * 1e-8, genes: [`GENE${index + 5}`] }),
      ),
    ];
    const pageTwoDot = { variantId: twelve[11].id, chrom: "1", pos: 10_007, ref: "A", alt: "G", pval: twelve[11].p, q: twelve[11].q };
    const { container } = mount({ loci: twelve, result: ready("all:all", { dot: pageTwoDot }) });
    const user = userEvent.setup();
    expect(screen.getByText("1 / 2")).toBeInTheDocument();

    // Selecting a page-2 table locus via Plot dot click auto-paginates to page 2.
    clickDot(container);
    expect(screen.getByText("2 / 2")).toBeInTheDocument();
    expect(within(inspector()).getByText("12 of 12")).toBeInTheDocument();

    // Stepping back across the page boundary via Plot Home returns to page 1.
    await user.click(within(inspector()).getByRole("button", { name: "Close" }));
    const plotRegion = screen.getByRole("region", { name: /Manhattan plot for BMI/ });
    plotRegion.focus();
    await user.keyboard("{Home}");
    expect(screen.getByText("1 / 2")).toBeInTheDocument();

    // Stepping forward past row 10 via Inspector Next auto-paginates to page 2.
    const nextBtn = within(inspector()).getByRole("button", { name: "Next locus" });
    for (let step = 0; step < 10; step += 1) {
      await user.click(nextBtn);
    }
    expect(within(inspector()).getByText("11 of 12")).toBeInTheDocument();
    expect(screen.getByText("2 / 2")).toBeInTheDocument();
  });

  it("exposes a mobile 'Inspect selected locus' trigger when a locus is selected and the sheet is closed, and announces accessible p-values + filtered ariaLabel", async () => {
    const user = userEvent.setup();
    const { container, unmount } = mount();

    const trigger = screen.getByRole("button", { name: "Inspect selected locus" });
    expect(trigger).toBeInTheDocument();
    await user.click(trigger);
    expect(inspector()).toHaveAttribute("data-open", "true");
    expect(screen.queryByRole("button", { name: "Inspect selected locus" })).not.toBeInTheDocument();
    await user.click(within(inspector()).getByRole("button", { name: "Close" }));
    expect(inspector()).toHaveAttribute("data-open", "false");
    expect(screen.getByRole("button", { name: "Inspect selected locus" })).toHaveFocus();

    // Screen-reader live announcement uses spoken p-value wording, significance tier, and table position.
    const plotRegion = screen.getByRole("region", { name: /Manhattan plot for BMI/ });
    expect(plotRegion).toHaveAccessibleName(/Home, and End/);
    expect(plotRegion).toHaveAccessibleName(/Enter to inspect details/);
    plotRegion.focus();
    await user.keyboard("{ArrowRight}");
    const liveStatus = container.querySelector('[role="status"][aria-live="polite"]');
    expect(liveStatus).toHaveTextContent(/5\.22 times 10 to the power of minus 16/);
    expect(liveStatus).toHaveTextContent(/genome-wide significant/i);
    expect(liveStatus).toHaveTextContent(/2 of 4/);
    expect(liveStatus).not.toHaveTextContent("5.22e-16");
    unmount();

    // Filtered plot ariaLabel reflects active filter counts rather than stale unfiltered stratum counts.
    mount({ result: ready("snv:0.01-0.05") });
    const filteredPlot = screen.getByRole("region", { name: /Manhattan plot for BMI/ });
    expect(filteredPlot).toHaveAccessibleName(/matching active filters/);
    expect(filteredPlot).toHaveAccessibleName(/1 candidate locus matching active filters/);
    expect(filteredPlot).not.toHaveAccessibleName(/3 genome-wide loci and 4 candidate loci/);
  });

  it("supports public QQ mode with result={null}, keeping CopyCurrentView, changedNotice, and non-table focus working", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const focused = locus({ id: "2:200:A:G", p: 1e-7, genes: ["G2"], af: 0.4, consequence: "missense_variant", isLocus: false });
    const first = mount({
      plotMode: "qq",
      result: null,
      publicQq: { count: 1000, lambda: 1.02 },
      focus: "2:200:A:G",
      focusedLocus: focused,
      initialFocusStatus: { status: "ready", requestedVariantId: "2:200:A:G", retainedInPlot: false },
      expectedSnapshot: "older-snapshot",
    });

    expect(screen.getByText(/source results have changed since this link was copied/)).toBeInTheDocument();
    expect(within(inspector()).getByRole("heading", { level: 3 })).toHaveTextContent("2:200 A/G");
    const copyBtn = screen.getByRole("button", { name: "Copy current view" });
    expect(copyBtn).toBeEnabled();
    fireEvent.click(copyBtn);
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copiedUrl = new URL(writeText.mock.calls[0][0]);
    expect(copiedUrl.searchParams.get("plot")).toBe("qq");
    expect(copiedUrl.searchParams.get("afFilterPreset")).toBe("all:all");
    expect(copiedUrl.searchParams.get("focus")).toBe("2:200:A:G");
    expect(copiedUrl.searchParams.get("snapshot")).toBe("snapshot-test");
    first.unmount();

    // Matching candidateProvenance.snapshotId suppresses changedNotice, and variant_not_found shows exact wording.
    mount({
      plotMode: "qq",
      result: null,
      publicQq: { count: 1000, lambda: 1.02 },
      focus: "9:9:A:C",
      focusedLocus: null,
      initialFocusStatus: { status: "unavailable", code: "variant_not_found", requestedVariantId: "9:9:A:C" },
      expectedSnapshot: "snapshot-test",
    });
    expect(screen.queryByText(/source results have changed since this link was copied/)).not.toBeInTheDocument();
    expect(within(inspector()).getByRole("status")).toHaveTextContent(
      "No result was supplied for “9:9:A:C” in this stratum, so the strongest locus is shown instead.",
    );
  });

  it("renders Plot data export menu immediately on initial render (without waiting for layout) and does not rebuild export actions on locus selection", async () => {
    // Do NOT mock clientWidth > 0: simulates SSR / pre-measurement initial render.
    const { container } = mount();
    expect(screen.getByRole("button", { name: "Plot data" })).toBeInTheDocument();
    const initialExportCalls = exportCalls.length;
    expect(initialExportCalls).toBe(1);

    // Selecting loci must NOT rebuild plot export actions or emit a stale live announcement on first render.
    const liveStatus = container.querySelector('[role="status"][aria-live="polite"]');
    expect(liveStatus).toHaveTextContent("");
    const user = userEvent.setup();
    await user.click(tableRows()[ROW.ADIPOQ]);
    expect(exportCalls.length).toBe(initialExportCalls);
    expect(liveStatus).toHaveTextContent(/16:52,927,104 C\/G/);

    // Typing in search keeps the live announcement unchanged when selectedId does not change.
    const previousAnnouncement = liveStatus?.textContent ?? "";
    await user.type(screen.getByRole("searchbox", { name: "Search candidate loci" }), "ADIPOQ");
    expect(liveStatus?.textContent).toBe(previousAnnouncement);
    expect(exportCalls.length).toBe(initialExportCalls);
  });

  it("keeps PublicQqCard and heavy export modules dynamically loaded rather than statically imported", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const explorerSource = readFileSync(
      join(process.cwd(), "src/features/phenotype-page/phenotype-explorer.tsx"),
      "utf8",
    );
    const staticValueImports = explorerSource
      .split("\n")
      .filter((line) => /^import\s+(?!type\b)/.test(line.trim()))
      .join("\n");
    expect(staticValueImports).not.toContain("public-qq-card");
    expect(staticValueImports).not.toContain("download-client");
    expect(staticValueImports).not.toContain("loci-export");
    expect(staticValueImports).not.toContain("full-series-download");
    expect(explorerSource).toContain('import("@/features/phenotype-page/public-qq-card")');
  });

  it("suppresses filter-empty banner and keeps Plot data exports enabled on publicSummary with 0 points and non-empty summaryBins", () => {
    const baseSource = manhattanFixtureSource({ peaks: [], densityBins: [] });
    const withBins = {
      ...baseSource,
      counts: { ...baseSource.counts, testedVariants: 0 },
      summaryBins: [{ chrom: "1", pos: 100_000, values: [1.5], extents: [[0.5, 2.5]] as [number, number][] }],
    };
    const filter: FilteredSelection = {
      frequencyBasis: "source_af",
      publicSummary: true,
      preset: "all:all",
      variantClass: "all",
      consequenceCategory: "all",
      consequenceAvailable: false,
      afBand: { id: "all", min: null, max: null, includeMax: true },
      nullAfPolicy: "included",
      counts: {
        sourceVariants: 0, eligibleVariants: 0, excludedVariants: 0, eligibleDistinctLoci: 0,
        snvVariants: 0, indelVariants: 0, otherVariants: 0, sourceNullAfVariants: 0, eligibleNullAfVariants: 0,
      },
    };
    const model = buildManhattanModel(withBins, { focus: null });
    const withBinsResult: CapabilityResult<FilteredWorkspaceData> = {
      status: "ready",
      metadata: filteredMetadata({ manhattan: withBins, filter, algorithmVersion: "test" }, 0, false, LOCAL_DATASET),
      data: { model, filter, selectedEvidence: null, focusStatus: { status: "not_requested" } },
    };

    const first = mount({ result: withBinsResult, loci: [] });
    expect(screen.queryByText("No variants match the selected filters.")).not.toBeInTheDocument();
    expect(screen.queryByText(/No summary variants or background ranges/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Plot data" })).toBeEnabled();
    first.unmount();

    const emptyPublic = { ...withBins, summaryBins: [] };
    const emptyModel = buildManhattanModel(emptyPublic, { focus: null });
    const emptyPublicResult: CapabilityResult<FilteredWorkspaceData> = {
      status: "ready",
      metadata: filteredMetadata({ manhattan: emptyPublic, filter, algorithmVersion: "test" }, 0, false, LOCAL_DATASET),
      data: { model: emptyModel, filter, selectedEvidence: null, focusStatus: { status: "not_requested" } },
    };
    mount({ result: emptyPublicResult, loci: [] });
    expect(screen.queryByText("No variants match the selected filters.")).not.toBeInTheDocument();
    expect(screen.getByText(/No summary variants or background ranges were supplied/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Plot data" })).toBeDisabled();
  });

  it("keeps the MAF header and Highest MAF sort option when a 0-match search empties a MAF-only study table", async () => {
    const mafOnlyLoci = [
      locus({ id: "1:100:A:G", p: 1e-10, genes: ["GENE1"], af: null, maf: 0.12 }),
      locus({ id: "2:200:C:T", p: 1e-8, genes: ["GENE2"], af: null, maf: 0.25 }),
    ];
    mount({ loci: mafOnlyLoci, strata: strata({ "all-mega": { candidate: 2 } }) });
    const table = screen.getByRole("table", { name: "Candidate loci" });
    expect(within(table).getByRole("columnheader", { name: /^MAF$/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Highest MAF" })).toBeInTheDocument();

    await userEvent.setup().type(screen.getByRole("searchbox", { name: "Search candidate loci" }), "nomatchxyz");
    expect(screen.getByText("No candidate loci match your search.")).toBeInTheDocument();
    expect(within(table).getByRole("columnheader", { name: /^MAF$/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Highest MAF" })).toBeInTheDocument();
  });

  it("renders a plotSwitcher slot without React missing-key warnings", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(
        <PhenotypeExplorer
          trait="fan31_bmi"
          traitLabel="BMI"
          ancestry="all-mega"
          strata={strata()}
          loci={LOCI}
          cap={200}
          result={ready()}
          initialFocus={null}
          releaseId="rel-test"
          candidateProvenance={{ snapshotId: "snapshot-test", releaseKind: "live_fingerprint", sources: [] }}
          plotSwitcher={<nav aria-label="Plot view"><a href="#m">Manhattan plot</a><a href="#q">QQ plot</a></nav>}
          about={<p>about slot</p>}
        />,
      );
      expect(screen.getByRole("navigation", { name: "Plot view" })).toBeInTheDocument();
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });
});
