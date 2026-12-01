import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DatasetProvider } from "@/components/DatasetProvider";
import { createVisualizationMetadata } from "@/features/visualizations-next/contracts";
import type { CapabilityResult } from "@/features/visualizations-next/contracts";
import * as exportMetadataModule from "@/features/visualizations-next/export-metadata";
import * as toolbarActionsModule from "@/features/visualizations-next/export/toolbar-actions";
import { EXPORT_FILENAME_STEM_MAX_LENGTH } from "@/features/visualizations-next/export/filename";
import { buildQqModel } from "@/features/visualizations-next/phenotype/qq/qq-model";
import { qqFixtureSource } from "@/features/visualizations-next/phenotype/qq/qq-fixture";
import type { QqWorkspaceData } from "@/features/visualizations-next/phenotype/qq/contracts";
import { QqWorkspace } from "@/features/visualizations-next/phenotype/qq/qq-workspace";
import { SAMPLE_LOOKUP } from "@/lib/ancestry-fixtures";
import { getDataset } from "@/lib/datasets";

/**
 * The workspace, and the one failure mode that takes the whole page down.
 *
 * `createExportMetadata` runs DURING RENDER (twice, once per image format) and
 * `assertFiniteJson` throws on any NaN or Infinity anywhere in
 * `scientificParameters`. Every per-series statistic reaching it is a reduce
 * over a possibly-empty array -- and the `[0, 0.005)` stratum supplies as few
 * as two ranks in this release while the contract permits zero -- so a single
 * `Math.max(...[])` here is not a broken download, it is a blank workspace.
 *
 * `phenotype/server.ts` is "server-only", so the metadata is built here with
 * the same validator the server uses.
 */

/* The workspace WRITES the selection to the URL, so it needs a router. The
   mock records what it was asked to navigate to, which is also the only way to
   assert the debounce: `router.replace` is the observable effect. */
const navigation = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), pathname: "/pheno/RP_TEST" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: navigation.replace, push: navigation.push, prefetch: vi.fn(), back: vi.fn(), forward: vi.fn(), refresh: vi.fn() }),
  usePathname: () => navigation.pathname,
}));

afterEach(() => {
  navigation.replace.mockClear();
  navigation.pathname = "/pheno/RP_TEST";
  vi.restoreAllMocks();
});

const model = buildQqModel(qqFixtureSource(), SAMPLE_LOOKUP);

const metadata = createVisualizationMetadata({
  family: "qq",
  provenance: {
    releaseId: "release-test",
    sourceVersion: "association-record-v2",
    transformVersions: { qq: "qq-test-1" },
    genomeBuild: { value: "GRCh38", attestation: "configured_unattested" },
    ancestry: "chinese",
    cohort: "Local dataset",
  },
  counts: {
    tested: 100_000,
    eligible: 100_000,
    included: 100_000,
    displayed: model.displayedRankCount,
    aggregated: 100_000 - model.displayedRankCount,
  },
  thresholds: [{
    id: "genome-wide",
    label: "Genome-wide significance",
    pValue: 5e-8,
    boundary: "<=",
    method: "fixed genome-wide convention",
    alpha: null,
    denominator: null,
    family: "all tested association records",
  }],
  aggregation: {
    kind: "binned",
    dimensions: ["rank"],
    retainedPointRule: "Retain only deterministic ranks supplied by the validated QQ artifact.",
  },
  pValueFloor: { negLog10: 323, wording: "at_or_below_floor" },
  warnings: [],
});

const result: CapabilityResult<QqWorkspaceData> = {
  status: "ready",
  data: { model },
  metadata,
};

describe("QqWorkspace", () => {
  it("builds export metadata during render without a non-finite number in it", () => {
    /* The fixture carries a zero-point stratum and a three-rank stratum on
       purpose: both are reachable in this release and both are where an
       unguarded reduce produces -Infinity. */
    expect(() => render(<QqWorkspace result={result} ancestryLabel="Chinese" />)).not.toThrow();
    expect(screen.getByRole("heading", { name: "QQ plot" })).toBeInTheDocument();
  });

  it("opens on the all-MAF series, with the table showing only that series", () => {
    render(<QqWorkspace result={result} ancestryLabel="Chinese" />);
    const caption = screen.getByText(/Exact supplied ranks/u);
    expect(caption.textContent).toContain("All AF");
    expect(caption.textContent).toContain(`${model.series[0].points.length.toLocaleString("en-US")} of`);
  });

  it("moves the table, the caption and the rail together when the series changes", async () => {
    render(<QqWorkspace result={result} ancestryLabel="Chinese" />);
    const stratum = model.series[4];
    await userEvent.setup().click(
      within(screen.getByRole("list", { name: "QQ series" })).getAllByRole("button")[4],
    );
    expect(screen.getByText(/Exact supplied ranks/u).textContent).toContain(stratum.label);
    /* The selection follows the series: a rank id from another panel would
       leave the rail describing a point the chart is not drawing. */
    expect(screen.getByRole("complementary", { name: "Selected evidence" }).textContent)
      .toContain(stratum.label);
  });

  it("filters the table to material departures and says so when there are none", async () => {
    render(<QqWorkspace result={result} ancestryLabel="Chinese" />);
    const user = userEvent.setup();
    await user.click(within(screen.getByRole("list", { name: "QQ series" })).getAllByRole("button")[3]);
    await user.click(screen.getByRole("button", { name: /Outside its band by/u }));
    /* Stated as a finding, the same discipline the legend applies to an
       unsupplied stratum. */
    expect(screen.getByText(/sits more than 0.30 outside its own 95% interval/u)).toBeInTheDocument();
  });

  it("lets the reader back out of a filter that hides their selection", async () => {
    /* A filtered table with the selection hidden must not be a dead end: the
       notice says what happened and the "All ranks" control stays reachable. */
    render(<QqWorkspace result={result} ancestryLabel="Chinese" />);
    const user = userEvent.setup();
    /* The null-shaped stratum: nothing in it is material, so the filter empties
       the table and the selection is necessarily hidden. On the all-MAF curve
       rank 1 IS material and survives the filter, which is why this needs a
       series where it cannot. */
    await user.click(within(screen.getByRole("list", { name: "QQ series" })).getAllByRole("button")[3]);
    await user.click(screen.getByRole("button", { name: /Outside its band by/u }));
    expect(screen.getByText("The selected rank is hidden by the current filter.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "All ranks" }));
    expect(screen.queryByText("The selected rank is hidden by the current filter.")).toBeNull();
    expect(screen.getByText(/Exact supplied ranks/u).textContent).toContain(model.series[3].label);
  });

  it("keeps the table on the row the reader clicked at 50 rows per page", async () => {
    /* The workspace CONTROLS the page, so it has to know the page size or its
       arithmetic is wrong. Hardcoded at 25, switching to 50 made the table page
       AWAY from the row the reader had just clicked, with nothing on screen
       explaining the jump. */
    render(<QqWorkspace result={result} ancestryLabel="Chinese" />);
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText("Rows per page"), "50");
    await user.click(screen.getByRole("button", { name: "Next page" }));
    const before = screen.getByText(/Rows \d+-\d+ of/u).textContent;
    const inspect = screen.getAllByRole("button", { name: /^Inspect / })[10];
    const rowId = inspect.getAttribute("aria-label")!;
    await user.click(inspect);
    expect(screen.getByText(/Rows \d+-\d+ of/u).textContent).toBe(before);
    /* And the row is still there to see. */
    expect(screen.getByRole("button", { name: rowId })).toBeInTheDocument();
  });

  it("brings the table to a NEW selection even after the reader paged by hand", async () => {
    /* Keyed on the selection's page NUMBER, selecting a different rank that
       landed on the same page number read as "the selection did not move", so
       the chart, the rail and the live region moved while the table did not. */
    render(<QqWorkspace result={result} ancestryLabel="Chinese" />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText(/Rows 26-50 of/u)).toBeInTheDocument();
    /* A landmark that is NOT the rank already selected -- "Strongest observed"
       is rank 1, which the workspace opens on, and an unchanged selection is
       exactly the case where the reader's page is supposed to win. */
    const deepest = within(screen.getByLabelText("QQ landmarks"))
      .getAllByRole("button")
      .find((button) => button.textContent?.includes("Deepest at"))!;
    const rank = deepest.textContent!.match(/rank ([\d,]+)/u)![1];
    await user.click(deepest);
    expect(screen.getByText(/Rows 1-25 of/u)).toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "Selected evidence" }).textContent)
      .toContain(`rank ${rank}`);
  });

  it("updates the selected rank and series in client state without triggering router.replace or history.replaceState", async () => {
    /* `?qqRank=` is entry-only client state: the server never reads `qqRank` to
       compute `loadQqWorkspace`, so calling `router.replace` on clicks would fire
       a redundant RSC refetch on every interaction. */
    const replaceState = vi.spyOn(window.history, "replaceState");
    render(<QqWorkspace result={result} ancestryLabel="Chinese" searchParams={{ plot: "qq" }} />);
    const row = screen.getAllByRole("button", { name: /^Inspect rank / })[3];
    const targetRankLabel = row.getAttribute("aria-label")!.replace(/^Inspect /, "");
    await userEvent.setup().click(row);
    expect(screen.getByRole("complementary", { name: "Selected evidence" }).textContent)
      .toContain(targetRankLabel);
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(replaceState).not.toHaveBeenCalled();
  });

  it("restores the series AND the rank from the URL", () => {
    const stratum = model.series[4];
    const row = model.tableRows.find((candidate) => candidate.seriesId === stratum.id)!;
    render(
      <QqWorkspace result={result} ancestryLabel="Chinese" searchParams={{ qqRank: row.id }} />,
    );
    expect(screen.getByText(/Exact supplied ranks/u).textContent).toContain(stratum.label);
    expect(screen.getByRole("complementary", { name: "Selected evidence" }).textContent)
      .toContain(`rank ${row.rank.toLocaleString()}`);
  });

  it("falls back to the default rank when the URL names one this artifact lacks", () => {
    /* A stale link, a hand-edited param or an ancestry whose artifact ranks
       differently must not empty the rail. */
    render(
      <QqWorkspace result={result} ancestryLabel="Chinese" searchParams={{ qqRank: "maf-9-9-open:12345" }} />,
    );
    expect(screen.getByText(/Exact supplied ranks/u).textContent).toContain("All AF");
    expect(screen.getByRole("complementary", { name: "Selected evidence" }).textContent)
      .toContain("rank 1");
  });

  it("steps through ranks with arrow keys without firing router.replace RSC round-trips", () => {
    const replaceState = vi.spyOn(window.history, "replaceState");
    render(<QqWorkspace result={result} ancestryLabel="Chinese" />);
    const region = screen.getByRole("region", { name: /QQ plot for RP_TEST/u });
    const rail = () => screen.getByRole("complementary", { name: "Selected evidence" });
    expect(rail().textContent).toContain("rank 1");
    for (let press = 0; press < 5; press += 1) {
      fireEvent.keyDown(region, { key: "ArrowLeft" });
    }
    expect(rail().textContent).not.toContain("rank 1,");
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(replaceState).not.toHaveBeenCalled();
  });

  it("rings the matching mark while a table row is pointed at", async () => {
    /* The table and the plot are 345 rows and 345 marks of the same thing;
       without this they are two objects that happen to sit near each other. */
    const { container } = render(<QqWorkspace result={result} ancestryLabel="Chinese" />);
    expect(container.querySelector('[data-layer="linked-highlight"]')).toBeNull();
    const row = screen.getAllByRole("button", { name: /^Inspect / })[2].closest("tr")!;
    fireEvent.pointerEnter(row);
    expect(container.querySelector('[data-layer="linked-highlight"]')).not.toBeNull();
    fireEvent.pointerLeave(row);
    expect(container.querySelector('[data-layer="linked-highlight"]')).toBeNull();
  });

  it("rings it from the keyboard too, so the link is not mouse-only", () => {
    const { container } = render(<QqWorkspace result={result} ancestryLabel="Chinese" />);
    /* React's focus events bubble from the row's own Inspect button. */
    fireEvent.focus(screen.getAllByRole("button", { name: /^Inspect / })[2]);
    expect(container.querySelector('[data-layer="linked-highlight"]')).not.toBeNull();
  });

  it("keeps the linked ring out of the exported svg", () => {
    const { container } = render(<QqWorkspace result={result} ancestryLabel="Chinese" />);
    const row = screen.getAllByRole("button", { name: /^Inspect / })[2].closest("tr")!;
    fireEvent.pointerEnter(row);
    const ring = container.querySelector('[data-layer="linked-highlight"]')!;
    const plot = container.querySelectorAll("svg")[0];
    expect(plot.contains(ring)).toBe(false);
  });

  it("names the series and the record id in the evidence rail", () => {
    render(<QqWorkspace result={result} ancestryLabel="Chinese" />);
    const rail = screen.getByRole("complementary", { name: "Selected evidence" });
    expect(rail.textContent).toContain("Its own 95% interval");
    expect(rail.textContent).toContain("Against its own interval");
    expect(rail.textContent).toContain("Rank in this series");
    expect(rail.textContent).toContain("Association record");
    /* The threshold is a display threshold, not a test, and the rail says so. */
    expect(rail.textContent).toContain("not a test");
  });

  it("refuses to invent a per-stratum genomic-control value", async () => {
    render(<QqWorkspace result={result} ancestryLabel="Chinese" />);
    const rail = () => screen.getByRole("complementary", { name: "Selected evidence" });
    expect(rail().textContent).toContain("1.042");
    await userEvent.setup().click(
      within(screen.getByRole("list", { name: "QQ series" })).getAllByRole("button")[4],
    );
    expect(rail().textContent).toContain("not defined per AF band");
  });

  it("does not let pendingId hijack browser Back or external URL changes", async () => {
    const first = model.tableRows[0];
    const fourth = model.tableRows[3];
    const fifth = model.tableRows[4];
    const { rerender } = render(
      <QqWorkspace result={result} ancestryLabel="Chinese" searchParams={{ qqRank: first.id }} />,
    );
    const rail = () => screen.getByRole("complementary", { name: "Selected evidence" });
    expect(rail().textContent).toContain(`rank ${first.rank.toLocaleString()}`);

    // Click row 4: optimistic selection moves immediately.
    await userEvent.setup().click(screen.getByRole("button", { name: `Inspect rank ${fourth.rank.toLocaleString("en-US")}` }));
    expect(rail().textContent).toContain(`rank ${fourth.rank.toLocaleString()}`);

    // URL commits row 4.
    rerender(<QqWorkspace result={result} ancestryLabel="Chinese" searchParams={{ qqRank: fourth.id }} />);
    expect(rail().textContent).toContain(`rank ${fourth.rank.toLocaleString()}`);

    // Browser Back returns URL to row 1: selection MUST follow row 1, not snap back to row 4.
    rerender(<QqWorkspace result={result} ancestryLabel="Chinese" searchParams={{ qqRank: first.id }} />);
    expect(rail().textContent).toContain(`rank ${first.rank.toLocaleString()}`);

    // Clicking row 4 then receiving an external URL jump to row 5 before commit also follows row 5.
    await userEvent.setup().click(screen.getByRole("button", { name: `Inspect rank ${fourth.rank.toLocaleString("en-US")}` }));
    expect(rail().textContent).toContain(`rank ${fourth.rank.toLocaleString()}`);
    rerender(<QqWorkspace result={result} ancestryLabel="Chinese" searchParams={{ qqRank: fifth.id }} />);
    expect(rail().textContent).toContain(`rank ${fifth.rank.toLocaleString()}`);
  });

  it("memoizes export metadata so hovering table rows does not rebuild it", () => {
    const spy = vi.spyOn(exportMetadataModule, "createExportMetadata");
    render(<QqWorkspace result={result} ancestryLabel="Chinese" />);
    const callsAfterMount = spy.mock.calls.length;
    const row = screen.getAllByRole("button", { name: /^Inspect / })[2].closest("tr")!;
    fireEvent.pointerEnter(row);
    fireEvent.pointerLeave(row);
    fireEvent.pointerEnter(row);
    expect(spy.mock.calls.length).toBe(callsAfterMount);
  });

  it("passes the active dataset to phenotypeDataExportDefinitions", () => {
    const publicDataset = getDataset("ukb-saige")!;
    navigation.pathname = `/datasets/${publicDataset.id}/pheno/RP_TEST`;
    const spy = vi.spyOn(toolbarActionsModule, "phenotypeDataExportDefinitions");
    render(
      <DatasetProvider>
        <QqWorkspace result={result} ancestryLabel="Chinese" />
      </DatasetProvider>,
    );
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({
      dataset: publicDataset,
      family: "qq",
      trait: model.trait,
    }));
  });

  it("passes axe-core accessibility checks", async () => {
    const { container } = render(<QqWorkspace result={result} ancestryLabel="Chinese" />);
    const results = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(results.violations).toEqual([]);
  }, 15_000);

  it("formats underflowed p-values as bounded floor text in the table and evidence rail", () => {
    const base = qqFixtureSource();
    const floorSource = {
      ...base,
      overall: {
        ...base.overall,
        points: base.overall.points.map((point, index) =>
          index === 0 ? { ...point, pval: 0, observedQ: 323 } : point,
        ),
      },
    };
    const floorModel = buildQqModel(floorSource, SAMPLE_LOOKUP);
    const floorResult: CapabilityResult<QqWorkspaceData> = {
      status: "ready",
      data: { model: floorModel },
      metadata,
    };
    render(<QqWorkspace result={floorResult} ancestryLabel="Chinese" />);
    const rail = screen.getByRole("complementary", { name: "Selected evidence" });
    expect(rail.textContent).toContain("1e−308");
    expect(rail.textContent).not.toContain("0.000e+0");
    const firstRow = within(screen.getByRole("table")).getAllByRole("row")[1];
    expect(firstRow.textContent).toContain("1e−308");
    expect(firstRow.textContent).not.toContain("0.000e+0");
  });

  it("sanitizes and bounds QQ image export filenames for unsafe or long ancestry slugs", () => {
    const longAncestry = `..${"population-subgroup-".repeat(8)}..`;
    const specialModel = buildQqModel(qqFixtureSource({ ancestry: longAncestry }), SAMPLE_LOOKUP);
    const pngSpy = vi.spyOn(toolbarActionsModule, "vectorPngExportAction");
    const svgSpy = vi.spyOn(toolbarActionsModule, "vectorSvgExportAction");
    render(
      <QqWorkspace
        result={{ status: "ready", data: { model: specialModel }, metadata }}
        ancestryLabel="Long ancestry"
      />,
    );
    const pngFile = pngSpy.mock.calls.at(-1)![0].filename;
    const svgFile = svgSpy.mock.calls.at(-1)![0].filename;
    for (const filename of [pngFile, svgFile]) {
      const stem = filename.slice(0, filename.lastIndexOf("."));
      expect(stem.length).toBeLessThanOrEqual(EXPORT_FILENAME_STEM_MAX_LENGTH);
      expect(filename).not.toContain("..");
      expect(filename).toMatch(/^[A-Za-z0-9]/);
    }
    expect(pngFile.endsWith("-2x.png")).toBe(true);
    expect(svgFile.endsWith(".svg")).toBe(true);
  });

  it("updates export metadata thresholdDrawn from the live zoomed viewport", async () => {
    const layout = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const isSurface = this.tagName.toLowerCase() === "svg";
      const width = isSurface ? model.frame.width : 900;
      const height = isSurface ? model.frame.height : 400;
      return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, width, height, toJSON: () => ({}) } as DOMRect;
    });
    const metaSpy = vi.spyOn(exportMetadataModule, "createExportMetadata");
    try {
      render(<QqWorkspace result={result} ancestryLabel="Chinese" />);
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: "Deviation" }));
      expect(metaSpy.mock.calls.at(-1)![0].scientificParameters?.thresholdDrawn).toBe(true);

      const surface = document.querySelector('[data-slot="qq-surface"]')!;
      const dispatch = (type: string, x: number, y: number) =>
        fireEvent(surface, new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, shiftKey: true }));
      dispatch("pointerdown", model.frame.left + 10, model.frame.bottom - 120);
      dispatch("pointermove", model.frame.left + 250, model.frame.bottom - 10);
      dispatch("pointerup", model.frame.left + 250, model.frame.bottom - 10);

      expect(metaSpy.mock.calls.at(-1)![0].scientificParameters?.thresholdDrawn).toBe(false);
    } finally {
      layout.mockRestore();
    }
  });

  it("resets table pagination to page 1 when sort or filter changes", async () => {
    render(<QqWorkspace result={result} ancestryLabel="Chinese" />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText(/Rows 26-50 of/u)).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("Sort rows"), "excess");
    expect(screen.getByText(/Rows 1-25 of/u)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText(/Rows 26-50 of/u)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Outside its band by/u }));
    await user.click(screen.getByRole("button", { name: "All ranks" }));
    expect(screen.getByText(/Rows 1-25 of/u)).toBeInTheDocument();
  });

  it("keeps arrow-key edits synchronized locally and follows external URL changes cleanly", () => {
    const first = model.tableRows[0];
    const second = model.tableRows[1];
    const third = model.tableRows[2];
    const { rerender } = render(
      <QqWorkspace result={result} ancestryLabel="Chinese" searchParams={{ qqRank: first.id }} />,
    );
    const rail = () => screen.getByRole("complementary", { name: "Selected evidence" });
    const region = screen.getByRole("region", { name: /QQ plot for RP_TEST/u });

    // Step left from rank 1 (rightmost) to rank 2, then rank 3: updates immediately with zero router churn.
    fireEvent.keyDown(region, { key: "ArrowLeft" });
    expect(rail().textContent).toContain(`rank ${second.rank.toLocaleString("en-US")}`);
    fireEvent.keyDown(region, { key: "ArrowLeft" });
    expect(rail().textContent).toContain(`rank ${third.rank.toLocaleString("en-US")}`);
    expect(navigation.replace).not.toHaveBeenCalled();

    // External URL navigation (e.g. browser Back/Forward) adopts the new URL rank.
    rerender(<QqWorkspace result={result} ancestryLabel="Chinese" searchParams={{ qqRank: second.id }} />);
    expect(rail().textContent).toContain(`rank ${second.rank.toLocaleString("en-US")}`);
  });

  it("resets projection, filter, sort, and selection when switching to another ancestry stratum", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<QqWorkspace result={result} ancestryLabel="Chinese" />);
    await user.click(screen.getByRole("button", { name: "Deviation" }));
    await user.selectOptions(screen.getByLabelText("Sort rows"), "excess");
    await user.click(within(screen.getByRole("list", { name: "QQ series" })).getAllByRole("button")[4]);
    expect(screen.getByText(/Exact supplied ranks/u).textContent).toContain(model.series[4].label);

    const otherModel = buildQqModel(qqFixtureSource({ ancestry: "malay" }), SAMPLE_LOOKUP);
    const otherResult: CapabilityResult<QqWorkspaceData> = {
      status: "ready",
      data: { model: otherModel },
      metadata: { ...metadata, provenance: { ...metadata.provenance, ancestry: "malay" } },
    };
    rerender(<QqWorkspace result={otherResult} ancestryLabel="Malay" />);

    expect(screen.getByText(/Exact supplied ranks/u).textContent).toContain("All AF");
    expect(screen.getByLabelText("Sort rows")).toHaveValue("rank");
    expect(screen.getByRole("button", { name: "Deviation" })).toHaveAttribute("aria-pressed", "false");
  });

  it("steps through sampled ranks from the inspector footer and centres the plot via the inspector CTA", async () => {
    const user = userEvent.setup();
    render(<QqWorkspace result={result} ancestryLabel="Chinese" />);
    const rail = () => screen.getByRole("complementary", { name: "Selected evidence" });

    expect(rail().textContent).toContain(`rank ${model.tableRows[0].rank.toLocaleString("en-US")}`);
    expect(screen.getByRole("button", { name: "Previous sampled rank" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Next sampled rank" }));
    expect(rail().textContent).toContain(`rank ${model.tableRows[1].rank.toLocaleString("en-US")}`);
    expect(screen.getByRole("button", { name: "Previous sampled rank" })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Previous sampled rank" }));
    expect(rail().textContent).toContain(`rank ${model.tableRows[0].rank.toLocaleString("en-US")}`);

    const status = () => document.querySelector('[data-slot="qq-viewport-label"]')!.textContent ?? "";
    expect(status()).toContain("full range");
    await user.click(screen.getByRole("button", { name: "Center plot on this rank" }));
    expect(status()).not.toContain("full range");
  });

  it("opens the native Export QQ menu with chart and data export actions without interfering with plot SVG order", async () => {
    const user = userEvent.setup();
    const { container } = render(<QqWorkspace result={result} ancestryLabel="Chinese" />);
    const exportBtn = screen.getByRole("button", { name: "Export QQ" });
    await user.click(exportBtn);

    expect(screen.getByRole("menuitem", { name: "Chart PNG (2×)" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Chart SVG" })).toBeInTheDocument();

    /* ExportMenu's DownloadIcon sits outside the chart's export root, so the first SVG
       inside the export root remains the 1200×680 QQ plot surface. */
    const chartRoot = container.querySelector('[data-render-engine="visualizations-next-qq"]')!;
    expect(chartRoot.querySelector("svg")?.getAttribute("viewBox")).toBe(`0 0 ${model.frame.width} ${model.frame.height}`);
  });
});
