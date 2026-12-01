import axe from "axe-core";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { RegionContext, RegionGene, RegionLdResponse, RegionRow, RegionRowsResponse, RegionWindow } from "@/features/regional-page/contracts";
import { DatasetProvider } from "@/components/DatasetProvider";
import { LOCAL_DATASET } from "@/lib/datasets";
import { RegionExplorer } from "@/features/regional-page/region-explorer";
import { RegionHero } from "@/features/regional-page/region-hero";
import { RegionWorkspace } from "@/features/regional-page/region-workspace";
import { PhenotypeHero } from "@/features/phenotype-page/phenotype-hero";
import type { RecordingCanvasContext } from "../../../test/setup-vitest";

const navigation = vi.hoisted(() => ({ pathname: "/", push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => navigation.pathname, useRouter: () => navigation }));

/**
 * THE HEADING AND THE TABLE SAY WHAT THEY COVER.
 *
 * A zoom or a shift is answered from the rows already loaded while the rows for the new window are asked
 * for, so for a moment the view is narrower than the window the rows belong to. What the heading says about
 * the view must be counted in the view, and what the table says about its rows must name the window they
 * were loaded for -- not "here", and not the number of the old window under the new window's name. The
 * server is made to never answer, which holds the plot in exactly that moment.
 */
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
});

beforeEach(() => navigation.push.mockClear());
afterEach(() => vi.unstubAllGlobals());

const initialWindow: RegionWindow = { chrom: "11", start: 1_000_000, end: 1_400_000 };
const row = (pos: number, p: number): RegionRow => [pos, "A", "G", p, 0.1, 0.01, 0.2, null, null];
// Two in the middle fifth of the window, none at its edges: zoomed in 2x about the centre (1.1 - 1.3 Mb) it holds three.
const rows = [row(1_050_000, 1e-3), row(1_150_000, 1e-4), row(1_250_000, 1e-9), row(1_300_000, 1e-5), row(1_350_000, 1e-2), row(1_390_000, 1e-6)];
const initialRows: RegionRowsResponse = { status: "ready", trait: "hba1c", ancestry: "bangladesh", window: initialWindow, count: rows.length, rows, releaseId: "release-test" };

function mount(over: Partial<Parameters<typeof RegionExplorer>[0]> = {}) {
  // A test that brought its own server (`serve`) keeps it; otherwise the server never answers, which holds the plot between windows.
  if (!vi.isMockFunction(globalThis.fetch)) vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  render(
    <RegionExplorer
      trait="hba1c"
      traitLabel="HbA1c"
      ancestry="bangladesh"
      initialWindow={initialWindow}
      initialRows={initialRows}
      initialFocus={null}
      highlightGene={null}
      backHref="/pheno/hba1c"
      backLabel="Manhattan plot"
      {...over}
    />,
  );
}

/** The line under the plot's heading: series, window and the number of variants. */
const subtitle = () => document.querySelector("#regional-heading")!.nextElementSibling!.textContent!.replace(/\s+/g, " ").trim();
const tableCaption = () => document.querySelector("#region-table-heading")!.nextElementSibling!.textContent!.replace(/\s+/g, " ").trim();

describe("RegionExplorer's heading and table", () => {
  it("opens by counting every loaded variant, in the window they were loaded for", () => {
    mount();
    expect(subtitle()).toBe("HbA1c · Bangladesh · chr11:1.00-1.40 Mb · 6 variants");
    expect(tableCaption()).toBe("Every variant this series tested in chr11:1.00-1.40 Mb, 6 in all. Select a row to mark it on the plot.");
  });

  it("counts the variants in the view the moment it zooms, not the loaded window's total under the new window's name", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Zoom in 2×" }));
    expect(subtitle()).toBe("HbA1c · Bangladesh · chr11:1.10-1.30 Mb · 3 variants");
  });

  it("keeps naming the window the table's rows were loaded for while the next window's rows are still on their way", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Zoom in 2×" }));
    expect(tableCaption()).toBe("Every variant this series tested in chr11:1.00-1.40 Mb, 6 in all. Select a row to mark it on the plot.");
  });

  it("keeps focus on Reset view after it is used, though the view is back where it started and there is nothing more to reset", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Zoom in 2×" }));
    const reset = screen.getByRole("button", { name: "Reset view" });
    expect(reset).not.toHaveAttribute("aria-disabled");
    reset.focus();
    fireEvent.click(reset);
    expect(subtitle()).toContain("chr11:1.00-1.40 Mb");
    expect(reset).toHaveAttribute("aria-disabled", "true");
    expect(document.activeElement).toBe(reset);
  });

  it("counts none when the view has moved past every loaded variant", () => {
    mount();
    // Three quarters of the window to the right: 1,300,001 - 1,700,001 holds the 1.35 and 1.39 Mb variants (the one at
    // 1,300,000 is just outside); a second shift of the same size leaves them behind.
    fireEvent.click(screen.getByRole("button", { name: "Shift right three quarters of the window" }));
    expect(subtitle()).toBe("HbA1c · Bangladesh · chr11:1.30-1.70 Mb · 2 variants");
    fireEvent.click(screen.getByRole("button", { name: "Shift right three quarters of the window" }));
    expect(subtitle()).toBe("HbA1c · Bangladesh · chr11:1.60-2.00 Mb · 0 variants");
  });

  it("surfaces the Conditional main effect · ADD-CONDTL badge on regional and phenotype headers when ADD-CONDTL is present", () => {
    mount({ initialRows: { ...initialRows, sourceTests: ["ADD-CONDTL"] } });
    expect(screen.getByText("Conditional main effect · ADD-CONDTL")).toBeInTheDocument();

    const { unmount } = render(<PhenotypeHero label="LDL" code="LDL" sourceTest="ADD-CONDTL" />);
    expect(screen.getAllByText("Conditional main effect · ADD-CONDTL")).toHaveLength(2);
    unmount();

    render(<PhenotypeHero label="LDL" code="LDL" sourceTest="ADD" />);
    expect(screen.getAllByText("Conditional main effect · ADD-CONDTL")).toHaveLength(1);
  });

  it("gates RegionWorkspace OR=exp(β) strictly on confirmed log-odds datasets with positive case and control counts", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    const binaryRow: RegionRow = [1_250_000, "A", "G", 1e-9, 0.5, 0.05, 0.2, "HBB", "rs1"];
    const binaryRows = (trait: string): RegionRowsResponse => ({ ...initialRows, trait, ancestry: "study-cohort", count: 1, rows: [binaryRow] });
    const baseDetails = {
      category: "Disease",
      trait: "t2d",
      phenocode: "t2d",
      ancestryLabel: "Study cohort",
      ancestry: "study-cohort",
      lambda: 1.02,
      numCases: 5000,
      numControls: 50000,
      pooledCaveat: null,
    };
    const strata = [{ ancestry: "study-cohort", label: "Study cohort", color: "#584199", analysed: true }];

    const previousPathname = navigation.pathname;
    try {
      // Confirmed log-odds dataset (UKB TOPMed SAIGE) shows OR = exp(0.5) = 1.65.
      navigation.pathname = "/datasets/ukb-topmed/region/t2d/11:1000000-1400000";
      const saige = render(
        <DatasetProvider>
          <RegionWorkspace
            trait="t2d"
            traitLabel="Type 2 diabetes"
            initialAncestry="study-cohort"
            strata={strata}
            details={{ "study-cohort": baseDetails }}
            initialWindow={initialWindow}
            initialRows={binaryRows("t2d")}
            initialFocus="11:1250000:A:G"
          />
        </DatasetProvider>,
      );
      expect(screen.getByRole("region", { name: "Selected variant" })).toHaveTextContent("OR 1.65 · per alt G (effect allele unverified)");
      saige.unmount();

      // Mixed / unconfirmed dataset (CKB) and survival traits (KoGES SPACox) with case/control counts must NOT derive OR = exp(β).
      navigation.pathname = "/datasets/ckb/region/t2d/11:1000000-1400000";
      const ckb = render(
        <DatasetProvider>
          <RegionWorkspace
            trait="t2d"
            traitLabel="Type 2 diabetes"
            initialAncestry="study-cohort"
            strata={strata}
            details={{ "study-cohort": baseDetails }}
            initialWindow={initialWindow}
            initialRows={binaryRows("t2d")}
            initialFocus="11:1250000:A:G"
          />
        </DatasetProvider>,
      );
      const ckbCard = screen.getByRole("region", { name: "Selected variant" });
      expect(ckbCard).toHaveTextContent("per alt G (effect allele unverified)");
      expect(ckbCard).not.toHaveTextContent("OR 1.65");
      ckb.unmount();

      navigation.pathname = "/datasets/koges/region/SPACox_T2D/11:1000000-1400000";
      const kogesSurvival = render(
        <DatasetProvider>
          <RegionWorkspace
            trait="SPACox_T2D"
            traitLabel="Type 2 diabetes (SPACox)"
            initialAncestry="study-cohort"
            strata={strata}
            details={{ "study-cohort": { ...baseDetails, category: "Survival Analysis", trait: "SPACox_T2D", phenocode: "SPACox_T2D" } }}
            initialWindow={initialWindow}
            initialRows={binaryRows("SPACox_T2D")}
            initialFocus="11:1250000:A:G"
          />
        </DatasetProvider>,
      );
      const kogesSurvivalCard = screen.getByRole("region", { name: "Selected variant" });
      expect(kogesSurvivalCard).toHaveTextContent("per alt G (effect allele unverified)");
      expect(kogesSurvivalCard).not.toHaveTextContent("OR 1.65");
      kogesSurvival.unmount();

      // Confirmed KoGES SAIGE logistic binary trait ("Disease") DOES derive OR = exp(β).
      navigation.pathname = "/datasets/koges/region/KoGES_T2D/11:1000000-1400000";
      const kogesDisease = render(
        <DatasetProvider>
          <RegionWorkspace
            trait="KoGES_T2D"
            traitLabel="Type 2 diabetes"
            initialAncestry="study-cohort"
            strata={strata}
            details={{ "study-cohort": { ...baseDetails, trait: "KoGES_T2D", phenocode: "KoGES_T2D" } }}
            initialWindow={initialWindow}
            initialRows={binaryRows("KoGES_T2D")}
            initialFocus="11:1250000:A:G"
          />
        </DatasetProvider>,
      );
      const kogesDiseaseCard = screen.getByRole("region", { name: "Selected variant" });
      expect(kogesDiseaseCard).toHaveTextContent("OR 1.65");
      kogesDisease.unmount();

      // Confirmed log-odds dataset with quantitative lab trait (numControls === 0) must NOT derive OR.
      navigation.pathname = "/datasets/finngen-mvp-ukbb/region/ldl/11:1000000-1400000";
      render(
        <DatasetProvider>
          <RegionWorkspace
            trait="ldl"
            traitLabel="LDL cholesterol"
            initialAncestry="study-cohort"
            strata={strata}
            details={{ "study-cohort": { ...baseDetails, trait: "ldl", phenocode: "ldl", numCases: 450_000, numControls: 0 } }}
            initialWindow={initialWindow}
            initialRows={binaryRows("ldl")}
            initialFocus="11:1250000:A:G"
          />
        </DatasetProvider>,
      );
      expect(screen.getByRole("region", { name: "Selected variant" })).not.toHaveTextContent("OR 1.65");
    } finally {
      navigation.pathname = previousPathname;
    }
  });
});

/* ----------------------------------------------------------------- with a server */

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const parseWindow = (region: string): RegionWindow => {
  const [chrom, span] = region.split(":");
  const [start, end] = span.split("-").map(Number);
  return { chrom, start, end };
};
const rowsResponse = (window: RegionWindow, list: readonly RegionRow[]): RegionRowsResponse =>
  ({ status: list.length === 0 ? "empty" : "ready", trait: "hba1c", ancestry: "bangladesh", window, count: list.length, rows: list, releaseId: "release-test" });
const hbb: RegionGene = { id: "ENSG1", name: "HBB", type: "protein_coding", start: 1_150_000, end: 1_160_000, strand: "-", exons: [[1_150_000, 1_152_000]], transcriptId: "ENST1", linked: true };
const contextFor = (window: RegionWindow): RegionContext => ({
  window,
  genes: { status: "ok", source: "portal", value: [hbb] },
  recomb: { status: "unavailable", reason: "disabled" },
  catalog: { status: "unavailable", reason: "disabled" },
});
const ldReady = (ref: string, entries: Array<[number, string, string, number]>): RegionLdResponse =>
  ({ status: "ready", ref, pop: "SAS", panel: "1000G-FRZ09", entries, matched: entries.length, total: 6 });

type Routes = Partial<{
  rows: (window: RegionWindow) => Response;
  context: (window: RegionWindow) => Response;
  ld: (params: URLSearchParams) => Response;
}>;

/** A server for the explorer's three routes. A route it is not given answers 500. */
function serve(routes: Routes) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://x");
    const region = url.searchParams.get("region") ?? "";
    if (url.pathname === "/api/region/association") return routes.rows ? routes.rows(parseWindow(region)) : json({}, 500);
    if (url.pathname === "/api/region/context") return routes.context ? routes.context(parseWindow(region)) : json({}, 500);
    if (url.pathname === "/api/region/ld") return routes.ld ? routes.ld(url.searchParams) : json({}, 500);
    throw new Error(`unexpected request ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** The colours the scatter's LAST paint put a mark in: a recording canvas, read after its last clear. */
function paintedColours(): Set<string> {
  const canvas = document.querySelector("canvas") as HTMLCanvasElement;
  const calls = (canvas.getContext("2d") as unknown as RecordingCanvasContext).calls;
  const colours = new Set<string>();
  let marks = 0;
  for (const call of calls.slice(calls.map((c) => c.method).lastIndexOf("clearRect") + 1)) {
    if (call.method === "beginPath") marks = 0;
    else if (call.method === "arc" || call.method === "closePath") marks += 1;
    else if (call.method === "fill" && marks > 0) colours.add(call.fillStyle);
  }
  return colours;
}

const colourKey = () => within(screen.getByRole("list", { name: "Color key" }));
const settled = { timeout: 3000 };

describe("RegionExplorer against a server", () => {
  const V = row(1_050_000, 1e-3);
  const L = row(1_300_000, 1e-9);
  const seeded = (list: readonly RegionRow[]): RegionRowsResponse => rowsResponse(initialWindow, list);

  it("keeps the reference on the variant the page was entered on when the view moves off it, instead of handing it to each window's lead", async () => {
    serve({
      rows: (window) => json(rowsResponse(window, [L, row(1_450_000, 1e-4)])),
      context: (window) => json(contextFor(window)),
      ld: (params) => json(ldReady(params.get("ref")!, [])),
    });
    mount({ initialRows: seeded([V, L, row(1_350_000, 1e-2)]), initialFocus: "11:1050000:A:G" });
    expect(colourKey().getByText("11:1,050,000 A/G")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Shift right a quarter of the window" }));
    // The next window's rows arrive: they do not contain the variant, and the window's lead is another.
    await waitFor(() => expect(tableCaption()).toContain("chr11:1.10-1.50 Mb"), settled);
    expect(colourKey().getByText("11:1,050,000 A/G")).toBeInTheDocument();
    expect(screen.getByText(/The LD reference \(11:1,050,000 A\/G\) is outside this window/)).toBeInTheDocument();
    // And back: nothing flips on the way.
    fireEvent.click(screen.getByRole("button", { name: "Shift left a quarter of the window" }));
    await waitFor(() => expect(tableCaption()).toContain("chr11:1.00-1.40 Mb"), settled);
    expect(colourKey().getByText("11:1,050,000 A/G")).toBeInTheDocument();
  });

  it("hides only the colour key when it is switched off: the line that says what the colours are coloured by stays", async () => {
    serve({ rows: (window) => json(rowsResponse(window, [V, L])), context: (window) => json(contextFor(window)), ld: (params) => json(ldReady(params.get("ref")!, [[1_050_000, "A", "G", 0.9]])) });
    mount({ initialRows: seeded([V, L]) });
    const toggle = screen.getByRole("checkbox", { name: "Color key" });
    expect(toggle).toBeChecked();
    expect(screen.getByRole("list", { name: "Color key" })).toBeInTheDocument();
    await screen.findByText(/from 1000 Genomes All populations/, undefined, settled);

    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(screen.queryByRole("list", { name: "Color key" })).toBeNull();
    expect(screen.getByText(/from 1000 Genomes All populations/)).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(screen.getByRole("list", { name: "Color key" })).toBeInTheDocument();
  });

  it("keeps an LD failure readable with the colour key hidden, and shows no empty strip when there is nothing to say", async () => {
    serve({ rows: (window) => json(rowsResponse(window, [V, L])), context: (window) => json(contextFor(window)), ld: () => json({}, 500) });
    mount({ initialRows: seeded([V, L]) });
    fireEvent.click(screen.getByRole("checkbox", { name: "Color key" }));
    expect(await screen.findByText(/could not be reached, so the variants are shown without LD colors/, undefined, settled)).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Color key" })).toBeNull();
  });

  it("falls to the first window's lead, once, when the variant the page was entered on is not one of this series' rows", () => {
    serve({ rows: (window) => json(rowsResponse(window, [V, L])), context: (window) => json(contextFor(window)), ld: (params) => json(ldReady(params.get("ref")!, [])) });
    mount({ initialRows: seeded([V, L]), initialFocus: "11:1200000:A:G" });
    expect(colourKey().getByText("11:1,300,000 A/G")).toBeInTheDocument();
  });

  it("says a failed load failed, offers to try again, and does not call the empty window one where nothing was tested", async () => {
    let asked = 0;
    serve({
      rows: (window) => (++asked === 1 ? json({}, 500) : json(rowsResponse(window, [V, L]))),
      context: (window) => json(contextFor(window)),
      ld: (params) => json(ldReady(params.get("ref")!, [])),
    });
    mount({ initialRows: null });
    fireEvent.click(screen.getByRole("button", { name: "Zoom in 2×" }));
    const alert = await screen.findByRole("alert", undefined, settled);
    expect(alert).toHaveTextContent("The region could not be loaded. Try again.");
    expect(screen.getAllByText("The variants of this window could not be loaded.").length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText("No variants were tested in this window.")).toBeNull();
    expect(tableCaption()).toBe("The variants of this window could not be loaded.");
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() => expect(tableCaption()).toMatch(/Every variant this series tested in chr11:1\.10-1\.30 Mb, 2 in all/), settled);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("offers no second try for a window that is not valid, because asking again cannot change that", async () => {
    serve({ rows: () => json({ error: "region_too_wide" }, 400), context: (window) => json(contextFor(window)), ld: (params) => json(ldReady(params.get("ref")!, [])) });
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Zoom in 2×" }));
    const alert = await screen.findByRole("alert", undefined, settled);
    expect(alert).toHaveTextContent("That window is not valid");
    expect(within(alert).queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("says the gene models could not be loaded, rather than 'Loading genes…' for ever, and tries again on request", async () => {
    let asked = 0;
    serve({
      rows: (window) => json(rowsResponse(window, [V, L])),
      context: (window) => (++asked === 1 ? json({}, 500) : json(contextFor(window))),
      ld: (params) => json(ldReady(params.get("ref")!, [])),
    });
    mount();
    const note = await screen.findByText(/could not be loaded for this area/, undefined, settled);
    expect(screen.getByText("Gene models could not be loaded.")).toBeInTheDocument();
    expect(screen.queryByText("Loading genes…")).toBeNull();
    fireEvent.click(within(note.closest("p")!).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(document.querySelector('[data-gene="HBB"]')).not.toBeNull(), settled);
    expect(screen.queryByText(/could not be loaded for this area/)).toBeNull();
  });

  it("does not paint the colours of another population when the new population's LD fails, and says it has none", async () => {
    const list = [row(1_100_000, 1e-3), row(1_200_000, 1e-9), row(1_300_000, 1e-5)];
    serve({
      rows: (window) => json(rowsResponse(window, list)),
      context: (window) => json(contextFor(window)),
      ld: (params) => (params.get("pop") === "ALL" ? json(ldReady(params.get("ref")!, [[1_100_000, "A", "G", 0.9]])) : json({}, 500)),
    });
    mount({ initialRows: seeded(list) });
    await waitFor(() => expect(paintedColours().has("#9f1239")).toBe(true), settled);
    expect(screen.getByRole("combobox", { name: "LD population" })).toHaveValue("ALL");
    fireEvent.change(screen.getByRole("combobox", { name: "LD population" }), { target: { value: "EUR" } });
    await screen.findByText(/could not be reached, so the variants are shown without LD colors/, undefined, settled);
    // The legend commits before the canvas's passive effect repaints.
    await waitFor(() => expect(paintedColours().has("#9f1239")).toBe(false), settled);
  });

  it("stops painting what it had accumulated once LD has failed for the view, since the legend then says there are no colours", async () => {
    const list = [row(1_100_000, 1e-3), row(1_200_000, 1e-9), row(1_300_000, 1e-5)];
    let asked = 0;
    serve({
      rows: (window) => json(rowsResponse(window, list)),
      context: (window) => json(contextFor(window)),
      ld: (params) => (++asked === 1 ? json(ldReady(params.get("ref")!, [[1_100_000, "A", "G", 0.9]])) : json({}, 500)),
    });
    mount({ initialRows: seeded(list) });
    await waitFor(() => expect(paintedColours().has("#9f1239")).toBe(true), settled);
    // The same reference stays in view; the view changes, so the next window's colours are asked for, and fail.
    fireEvent.click(screen.getByRole("button", { name: "Zoom out 2×" }));
    await screen.findByText(/could not be reached, so the variants are shown without LD colors/, undefined, settled);
    await waitFor(() => expect(paintedColours().has("#9f1239")).toBe(false), settled);
  });

  it("offers the window's rows as a file only when there are rows, so no choice ends in an error", async () => {
    const menu = async () => {
      fireEvent.click(await screen.findByRole("button", { name: /Download/ }));
      return screen.getAllByRole("menuitem").map((item) => item.textContent ?? "");
    };
    mount();
    const full = await menu();
    for (const kind of [/PNG/, /CSV/, /TSV/, /JSON/]) expect(full.some((label) => kind.test(label))).toBe(true);
    document.body.replaceChildren();
    mount({ initialRows: rowsResponse(initialWindow, []) });
    const empty = await menu();
    expect(empty.some((label) => /PNG/.test(label))).toBe(true);
    expect(empty.filter((label) => /CSV|TSV|JSON/.test(label))).toEqual([]);
  });

  it("opens a gene's page for the phenotype and ancestry being viewed, not for the gene's strongest", async () => {
    serve({ rows: (window) => json(rowsResponse(window, [V, L])), context: (window) => json(contextFor(window)), ld: (params) => json(ldReady(params.get("ref")!, [])) });
    mount();
    await waitFor(() => expect(document.querySelector('[data-gene="HBB"] text')).not.toBeNull(), settled);
    const label = document.querySelector('[data-gene="HBB"] text')!;
    const x = Number(label.getAttribute("x"));
    const y = Number(label.getAttribute("y")) - 8;
    const plot = document.querySelector("[data-regional-plot]")!;
    fireEvent.pointerDown(plot, { clientX: x, clientY: y, pointerId: 1, pointerType: "mouse", button: 0, buttons: 1 });
    fireEvent.pointerUp(plot, { clientX: x, clientY: y, pointerId: 1, pointerType: "mouse", button: 0 });
    expect(navigation.push).toHaveBeenCalledWith("/gene/HBB?trait=hba1c&ancestry=bangladesh");
  });

  it("uses the strongest in-view variant for 'Use the strongest variant in view', and hides it when no variant is in view", () => {
    const list = [row(1_050_000, 1e-12), row(1_150_000, 1e-4), row(1_250_000, 1e-7)];
    mount({ initialRows: seeded(list), initialFocus: "11:1050000:A:G" });
    // Zoom in 2x -> 1.10-1.30 Mb: 1,050,000 is offscreen, strongest IN VIEW is 1,250,000 (not offscreen 1,050,000).
    fireEvent.click(screen.getByRole("button", { name: "Zoom in 2×" }));
    const useLead = screen.getByRole("button", { name: "Use the strongest variant in view" });
    fireEvent.click(useLead);
    expect(colourKey().getByText("11:1,250,000 A/G")).toBeInTheDocument();

    // Pan completely past all loaded variants -> no variant in view, so the action is hidden.
    fireEvent.click(screen.getByRole("button", { name: "Shift right three quarters of the window" }));
    fireEvent.click(screen.getByRole("button", { name: "Shift right three quarters of the window" }));
    expect(screen.getByText(/The LD reference \(11:1,250,000 A\/G\) is outside this window/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use the strongest variant in view" })).toBeNull();
  });

  it("uses ldForPlot (not stale ldState.ld) for catalog label notes and selected r², and renders the LD reference as a purple diamond in the table", async () => {
    const list = [row(1_100_000, 1e-3), row(1_200_000, 1e-9), row(1_300_000, 1e-5)];
    let ldCalls = 0;
    serve({
      rows: (window) => json(rowsResponse(window, list)),
      context: (window) => json({
        window,
        genes: { status: "ok", source: "portal", value: [hbb] },
        recomb: { status: "unavailable", reason: "disabled" },
        catalog: { status: "ok", source: "portal", value: [{ pos: 1_100_000, rsid: "rs1", trait: "Trait A", logP: 10, count: 1 }] },
      }),
      ld: (params) => (++ldCalls === 1 ? json(ldReady(params.get("ref")!, [[1_100_000, "A", "G", 0.9]])) : json({}, 500)),
    });
    mount({ initialRows: seeded(list), initialFocus: "11:1200000:A:G" });
    await screen.findByText(/from 1000 Genomes All populations/, undefined, settled);

    // Table renders the LD reference swatch as a purple rotated diamond.
    const table = screen.getByRole("table");
    const refCell = within(table).getByText("1.000");
    const swatch = refCell.querySelector("span[aria-hidden='true']") as HTMLElement;
    expect(swatch.style.transform).toContain("rotate(45deg)");
    expect(swatch.style.background).toBe("rgb(150, 50, 184)");

    // Select the 1,100,000 row, enable catalog labels, then trigger an LD failure on zoom out.
    fireEvent.click(within(table).getByText("11:1,100,000 A/G").closest("tr")!);
    expect(within(screen.getByRole("region", { name: "Selected variant" })).getByText(/0\.900/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Label catalog traits" }));
    fireEvent.click(screen.getByRole("button", { name: "Zoom out 2×" }));
    await screen.findByText(/Catalog trait labels need linkage disequilibrium/, undefined, settled);
    expect(within(screen.getByRole("region", { name: "Selected variant" })).queryByText(/0\.900/)).toBeNull();
  });

  it("renders the Compare link with focus-ring styling and offers a Clear selection button on missing selection notice", () => {
    mount({
      comparisonGroups: ["bangladesh", "pakistan"],
      initialView: {
        selected: "11:1999999:A:G",
        reference: null,
        population: "ALL",
        genesFilter: "coding",
        labelCatalog: false,
        legendShown: true,
        order: "p",
        page: 1,
        pageSize: 10,
      },
    });
    const compare = screen.getByRole("link", { name: "Compare this region across analysis groups" });
    expect(compare.className).toContain("focus-visible:ring-2");
    expect(screen.getByText(/The selected variant has no supplied row/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(screen.queryByText(/The selected variant has no supplied row/)).toBeNull();
  });

  it("exposes accessible table row selection, aria-disabled pagination and LD reference focus retention, and region-hero focus class with zero axe violations", async () => {
    const many: RegionRow[] = Array.from({ length: 15 }, (_, index) => row(1_050_000 + index * 20_000, index === 0 ? 1e-10 : 1e-3 + index * 1e-4));
    const { container } = render(
      <>
        <RegionHero label="HbA1c" traitHref="/pheno/hba1c" windowText="chr11:1.00-1.40 Mb" />
        <RegionExplorer
          trait="hba1c"
          traitLabel="HbA1c"
          ancestry="bangladesh"
          initialWindow={initialWindow}
          initialRows={{ ...initialRows, count: many.length, rows: many }}
          initialFocus={null}
          highlightGene={null}
          backHref="/pheno/hba1c"
          backLabel="Manhattan plot"
        />
      </>,
    );
    expect(container.querySelector("section.region-hero")).not.toBeNull();

    const table = screen.getByRole("table");
    const markButtons = within(table).getAllByRole("button", { name: /^Mark on plot:/ });
    expect(markButtons.length).toBe(10);
    for (const tr of Array.from(table.querySelectorAll("tbody tr"))) {
      expect(tr).not.toHaveAttribute("aria-selected");
    }

    // Select row 1 (not the initial LD reference) via its keyboard-accessible button.
    fireEvent.click(markButtons[1]);
    expect(markButtons[1]).toHaveAttribute("aria-pressed", "true");
    expect(markButtons[1].closest("tr")).toHaveAttribute("data-selected", "true");

    // Clicking "Use as LD reference" keeps focus on the button when it becomes aria-disabled.
    const refButton = screen.getByRole("button", { name: "Use as LD reference" });
    refButton.focus();
    fireEvent.click(refButton);
    expect(refButton).toHaveAttribute("aria-disabled", "true");
    expect(refButton).not.toBeDisabled();
    expect(document.activeElement).toBe(refButton);

    // Pagination buttons use aria-disabled and preserve focus when reaching page bounds.
    const prev = screen.getByRole("button", { name: "Previous page" });
    const next = screen.getByRole("button", { name: "Next page" });
    expect(prev).toHaveAttribute("aria-disabled", "true");
    expect(prev).not.toBeDisabled();
    next.focus();
    fireEvent.click(next);
    expect(screen.getByText("2 / 2")).toBeInTheDocument();
    expect(next).toHaveAttribute("aria-disabled", "true");
    expect(document.activeElement).toBe(next);

    const result = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(result.violations).toEqual([]);
  });

  it("places Copy current view inside the card header, shows the interaction strip and LD loading spinner, and supports omitting the toolbar back link", () => {
    mount({ backHref: undefined, backLabel: undefined });
    const card = screen.getByRole("heading", { level: 2, name: "Regional association" }).closest("section")!;
    expect(within(card).getByRole("button", { name: "Copy current view" })).toBeInTheDocument();
    const toolbar = within(card).getByRole("toolbar", { name: "Regional plot controls" });
    expect(within(toolbar).queryByRole("link")).toBeNull();

    // Pan/zoom interaction strip sits directly below the plot inside the card.
    const hint = within(card).getByText("Drag to pan · Ctrl/⌘ + scroll to zoom · Click a variant to inspect · Double-click to open variant page");
    expect(hint.previousElementSibling).toContainElement(document.querySelector("[data-regional-plot]"));

    // LD loading state shows an inline spinner alongside the status text.
    const ldStatus = within(card).getByText("Loading linkage disequilibrium…");
    expect(ldStatus.querySelector("svg.animate-spin")).not.toBeNull();
  });

  it("initializes LD population from dataset.defaultLdPopulation unless a shared view overrides it", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    const first = render(
      <DatasetProvider localDataset={{ ...LOCAL_DATASET, defaultLdPopulation: "EUR" }}>
        <RegionExplorer
          trait="hba1c"
          traitLabel="HbA1c"
          ancestry="bangladesh"
          initialWindow={initialWindow}
          initialRows={initialRows}
          initialFocus={null}
          highlightGene={null}
        />
      </DatasetProvider>,
    );
    expect(screen.getByRole("combobox", { name: "LD population" })).toHaveValue("EUR");
    first.unmount();

    render(
      <DatasetProvider localDataset={{ ...LOCAL_DATASET, defaultLdPopulation: "EUR" }}>
        <RegionExplorer
          trait="hba1c"
          traitLabel="HbA1c"
          ancestry="bangladesh"
          initialWindow={initialWindow}
          initialRows={initialRows}
          initialFocus={null}
          initialView={{
            selected: null,
            reference: null,
            population: "SAS",
            genesFilter: "coding",
            labelCatalog: false,
            legendShown: true,
            order: "p",
            page: 1,
            pageSize: 10,
          }}
          highlightGene={null}
        />
      </DatasetProvider>,
    );
    expect(screen.getByRole("combobox", { name: "LD population" })).toHaveValue("SAS");
  });

  it("shows non-outage legend text without a Try again button when LD returns HTTP 400", async () => {
    serve({
      rows: (window) => json(rowsResponse(window, [V, L])),
      context: (window) => json(contextFor(window)),
      ld: () => json({ error: "invalid_region" }, 400),
    });
    mount({ initialRows: seeded([V, L]) });
    expect(
      await screen.findByText(/Linkage disequilibrium is not available for this window or reference variant/, undefined, settled),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("formats colon-containing symbolic VCF ALT alleles without truncating the ALT text", () => {
    const symbolicRow: RegionRow = [1_200_000, "T", "<DUP:TANDEM>", 1e-10, 0.2, 0.02, 0.1, null, null];
    mount({
      initialRows: seeded([symbolicRow, V]),
      initialFocus: "11:1200000:T:<DUP:TANDEM>",
    });
    expect(colourKey().getByText("11:1,200,000 T/<DUP:TANDEM>")).toBeInTheDocument();
  });

  it("resets table pagination to page 1 when zooming, panning, or resetting the view", () => {
    const many: RegionRow[] = Array.from({ length: 15 }, (_, index) =>
      row(1_050_000 + index * 20_000, index === 0 ? 1e-10 : 1e-3 + index * 1e-4),
    );
    mount({ initialRows: { ...initialRows, count: many.length, rows: many } });
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText("2 / 2")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Zoom in 2×" }));
    expect(screen.getByText("1 / 2")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText("2 / 2")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Reset view" }));
    expect(screen.getByText("1 / 2")).toBeInTheDocument();
  });
});
