"use client";

import Link from "next/link";
import { requireGenomeBuild } from "@/features/visualizations-next/contracts";
import { useDataset } from "@/components/DatasetProvider";
import { useDatasetFetch } from "@/lib/dataset-client";
import type { Dataset } from "@/lib/datasets";
import { chromosomeLengths, type GenomeBuild } from "@/lib/genomics/genome-build";
import { cn, focusRing } from "@/lib/utils";

import { useCallback, useId, useMemo, useState, type ReactNode } from "react";
import { useDatasetRouter as useRouter } from "@/lib/dataset-router";
import {
  DEFAULT_LD_POPULATION,
  ROW_P,
  ROW_POS,
  keyOfRow,
  variantIdOf,
  type LdPopulation,
  type RegionRow,
  type RegionRowsResponse,
  type RegionWindow,
} from "@/features/regional-page/contracts";
import { catalogLabelTargets } from "@/features/regional-page/catalog-labels";
import { regionalImageMetadata } from "@/features/regional-page/export-metadata";
import { geneRegionHref } from "@/features/regional-page/links";
import { isCodingGene } from "@/features/regional-page/gene-layout";
import {
  indexOfKey,
  leadIndex,
  orderedIndices,
  pageOf,
  rowKeyOfVariantId,
  type PageSize,
  type TableOrder,
} from "@/features/regional-page/model";
import { RegionLegend } from "@/features/regional-page/region-legend";
import { RegionTable } from "@/features/regional-page/region-table";
import { RegionToolbar, type GenesFilter } from "@/features/regional-page/region-toolbar";
import { RegionalPlot } from "@/features/regional-page/regional-plot";
import { regionalVectorExportAction, type VectorLayers } from "@/features/regional-page/regional-vector-export";
import { VECTOR_POINT_LIMIT } from "@/features/regional-page/vector-layers";
import { SelectedVariant } from "@/features/regional-page/selected-variant";
import { useRegionContext, useRegionLd, useRegionRows } from "@/features/regional-page/use-region-data";
import {
  MIN_REGION_SPAN,
  clampToChromosome,
  formatWindowMb,
  limitSpan,
  panWindow,
  sameWindow,
  spanOf,
  windowWithin,
  zoomWindow,
} from "@/lib/genomics/region-window";
import { locusLabel } from "@/features/phenotype-page/locus";
import { variantHref } from "@/features/phenotype-page/links";
import type { ExportItem } from "@/features/variant-page/export-menu";
import { formatCount } from "@/features/variant-page/format";
import {
  canvasPngExportAction,
  regionDataExportDefinitions,
  routeExportActions,
} from "@/features/visualizations-next/export/toolbar-actions";
import { boundExportFilenameStem, exportFilenamePart } from "@/features/visualizations-next/export/filename";
import { useAncestries } from "@/components/AncestryProvider";
import type { Ancestry } from "@/lib/ancestry";
import { MAX_REGION_SPAN } from "@/lib/constants";
import { isPValueUnderflow } from "@/lib/pvalues";
import { CopyCurrentView } from "@/features/sharing/copy-current-view";
import { sourceChangedNotice } from "@/features/sharing/view-state";
import { DEFAULT_REGION_VIEW, regionViewHref, type RegionSharedView } from "@/features/regional-page/shared-view";
import { comparisonHref } from "@/features/comparison/state";
import { datasetCapabilities } from "@/lib/dataset-capabilities";

const NO_ROWS: readonly RegionRow[] = [];

export type RegionExplorerProps = Readonly<{
  trait: string;
  traitLabel: string;
  ancestry: Ancestry;
  /** Where the plot opens, and where "Reset view" returns to. */
  initialWindow: RegionWindow;
  /** Rows covering `initialWindow`, possibly wider to restore the copied table, so the plot paints with the page. */
  initialRows: RegionRowsResponse | null;
  /** The variant the page was entered on (the Manhattan dot that was clicked): selected, and the LD reference. */
  initialFocus: string | null;
  /** Versioned copied-view state; absent for legacy links and embedded gene views. */
  initialView?: RegionSharedView | null;
  expectedSnapshot?: string | null;
  comparisonGroups?: readonly string[];
  /** Confirmed effect scale: show OR = exp(β) only when the study/model is confirmed log-odds. */
  effectScale?: "log_odds";
  /** Fallback source-reported association test name (e.g. ADD-CONDTL) when rows are loading or lack a test field. */
  sourceTest?: string | null;
  /** The gene the page is about, marked across the plot. */
  highlightGene: Readonly<{ name: string; start: number; end: number }> | null;
  /** The ancestry switch on the region page; the gene page picks its series from its own table. */
  seriesControl?: ReactNode;
  /** Where the toolbar's way back goes, and what it is called; omitted when an enclosing hero already provides it. */
  backHref?: string;
  backLabel?: string;
  /** A note under the heading, e.g. that a long gene was cut to the window limit. */
  note?: ReactNode;
}>;

/**
 * The regional association view: the plot, what it is coloured by, the selected
 * variant and the table of the window.
 *
 * The explorer owns everything that moves -- the view, the population, the gene
 * filter, the selection, the LD reference -- and nothing the server decides. What
 * the plot shows is a function of those and of three fetches (rows, context and
 * LD, `use-region-data.ts`), each independent: the scatter is on screen as soon
 * as its rows are, and gene models, recombination and r² join it when they
 * arrive, or are missing with a stated reason when they cannot.
 *
 * The address bar does not follow the view or the selection. The phenotype page
 * does not either, for a reason that applies here unchanged: Next patches
 * `history.replaceState`, and a call that is not its own dispatches a restore
 * that discards any navigation still pending, so a pan landing while a link
 * was loading would cancel the click.
 */
export function RegionExplorer(props: RegionExplorerProps) {
  const dataset = useDataset();
  const fetchImpl = useDatasetFetch();
  const genomeBuild = requireGenomeBuild(dataset.genomeBuild);
  return <RegionExplorerView key={`${dataset.id}|${genomeBuild}`} {...props} dataset={dataset} genomeBuild={genomeBuild} fetchImpl={fetchImpl} />;
}

function RegionExplorerView({
  trait,
  traitLabel,
  ancestry,
  initialWindow,
  initialRows,
  initialFocus,
  initialView,
  expectedSnapshot,
  comparisonGroups,
  effectScale,
  sourceTest,
  highlightGene,
  seriesControl,
  backHref,
  backLabel,
  note,
  dataset,
  genomeBuild,
  fetchImpl,
}: RegionExplorerProps & { dataset: Dataset; genomeBuild: GenomeBuild; fetchImpl: typeof fetch }) {
  const router = useRouter();
  const exportRootId = useId();
  /* How the plot's scatter is written as SVG: a stable reader the plot registers once, held in state so a download
     can be built from it. `null` until the plot has mounted, and while it cannot (too many dots). */
  const [readVectorLayers, setReadVectorLayers] = useState<VectorLayers | null>(null);
  const registerVectorLayers = useCallback((layers: VectorLayers | null) => setReadVectorLayers(() => layers), []);
  const chrom = initialWindow.chrom;
  const ancestryLabel = useAncestries().label(ancestry);
  const seriesKey = `${trait}|${ancestry}`;

  const [view, setView] = useState<RegionWindow>(initialWindow);
  /* A shared view's table and layer settings, else the ones a fresh page opens with. */
  const startView = initialView ?? DEFAULT_REGION_VIEW;
  const [pop, setPop] = useState<LdPopulation>(initialView?.population ?? dataset.defaultLdPopulation ?? DEFAULT_LD_POPULATION);
  const [genesFilter, setGenesFilter] = useState<GenesFilter>(startView.genesFilter);
  const [labelCatalog, setLabelCatalog] = useState(startView.labelCatalog);
  const [legendShown, setLegendShown] = useState(startView.legendShown);
  const [selectedKey, setSelectedKey] = useState<string | null>(() => rowKeyOfVariantId(initialView ? initialView.selected : initialFocus, chrom));
  const [focus, setFocus] = useState<string | null>(initialView ? null : initialFocus);
  /* `undefined` until a reference is chosen (here or in a shared view); a chosen `null` is "no reference". */
  const [chosenReference, setChosenReference] = useState<string | null | undefined>(initialView ? initialView.reference : undefined);
  const [autoReference, setAutoReference] = useState<{ series: string; id: string } | null>(null);
  const [order, setOrder] = useState<TableOrder>(startView.order);
  const [pageNumber, setPageNumber] = useState(startView.page);
  const [pageSize, setPageSize] = useState<PageSize>(startView.pageSize);
  const [layout, setLayout] = useState<{ width: number; height: number } | null>(null);
  const [seenSeries, setSeenSeries] = useState(seriesKey);
  /* Whether the variant the page was entered on is one of THIS series' rows, decided once, against the first rows it has. Asked of
     whatever window is on screen it was a moving answer: panning off the focus variant handed the reference to the window's lead,
     and panning back handed it back, each time dropping the colours and asking the LD server again. `undefined` is "not yet". */
  const [focusCheck, setFocusCheck] = useState<{ series: string; id: string | null } | null>(null);

  /* A different series (the gene page's table, the ancestry switch) is a different
     set of variants: a selection, a focus or a reference chosen in the old one
     names a variant this one may never have tested. The view stays. Adjusted
     during render, the pattern React documents for state derived from a prop. */
  if (seenSeries !== seriesKey) {
    setSeenSeries(seriesKey);
    setSelectedKey(null);
    setFocus(null);
    setFocusCheck(null);
    setChosenReference(undefined);
    setAutoReference(null);
    setPageNumber(1);
  }

  const rowsState = useRegionRows({ trait, ancestry, view, initial: initialRows, initialVisibleWindow: initialView ? initialWindow : undefined, fetchImpl, scopeKey: dataset.id });
  /* The response on screen belongs to the series it was read for. While another
     series loads, the old one's rows are not shown under the new one's name. */
  const response = rowsState.response && rowsState.response.trait === trait && rowsState.response.ancestry === ancestry ? rowsState.response : null;
  const rows = response?.rows ?? NO_ROWS;
  const dataWindow = response?.window ?? view;
  const { context, failed: contextFailed, authExpired: contextAuthExpired, retry: retryContext } = useRegionContext(view, genomeBuild, { fetchImpl, scopeKey: dataset.id });

  /* The reference is the variant the reader chose, else the one the page was
     entered on, else the strongest of the window the series first opened on. That
     last is fixed once, not recomputed as the view moves: a reference that changed
     with every pan would recolour the whole plot under the reader's hand. */
  const lead = useMemo(() => leadIndex(rows), [rows]);
  const autoId = autoReference !== null && autoReference.series === seriesKey ? autoReference.id : null;
  if (autoId === null && response !== null && lead >= 0) {
    setAutoReference({ series: seriesKey, id: variantIdOf(chrom, rows[lead]) });
  }
  const focusChecked = focusCheck !== null && focusCheck.series === seriesKey ? focusCheck : null;
  if (focusChecked === null && response !== null) {
    setFocusCheck({ series: seriesKey, id: focus !== null && indexOfKey(rows, rowKeyOfVariantId(focus, chrom)) >= 0 ? focus : null });
  }
  const referenceId = chosenReference !== undefined ? chosenReference : focusChecked?.id ?? autoId;
  const referenceKey = rowKeyOfVariantId(referenceId, chrom);
  const referenceLabel = referenceId === null ? null : formatVariant(chrom, referenceId);
  const referenceInView = referenceInWindow(referenceId, view);
  const ldOffscreen = referenceId !== null && !referenceInView;
  const ldWindow =
    referenceId === null
      ? null
      : response !== null && windowWithin(view, dataWindow) && referenceInWindow(referenceId, dataWindow)
        ? dataWindow
        : view;
  const ldState = useRegionLd({ trait, ancestry, window: ldWindow, referenceId, pop, fetchImpl, scopeKey: dataset.id });
  const ldActive = ldState.ld !== null && ldState.status.state !== "unavailable";
  /* The one answer to "is the plot coloured by LD": the canvas, the tooltip, the legend, the table and the export all follow it. A
     failed request used to leave the canvas painted from the colours it had while the legend said there were none. */
  const ldForPlot = ldActive ? ldState.ld : null;

  const selectedIndex = useMemo(() => indexOfKey(rows, selectedKey), [rows, selectedKey]);
  const ordered = useMemo(() => orderedIndices(rows, order), [rows, order]);
  /* What the heading, in-view lead and catalog labels say about the view is restricted to the view: a zoom is answered
     from the rows already loaded, so `response.rows` can extend past `[view.start, view.end]`. */
  const visibleRows = useMemo(
    () => rows.filter((row) => row[ROW_POS] >= view.start && row[ROW_POS] <= view.end),
    [rows, view.start, view.end],
  );
  const viewLead = useMemo(() => leadIndex(visibleRows), [visibleRows]);
  const inView = visibleRows.length;
  const page = pageOf(ordered, pageNumber, pageSize);
  const tableRows = page.rows;

  const genes = context?.genes.status === "unavailable" ? null : context?.genes.value ?? null;
  const geneCounts = useMemo(() => {
    if (genes === null) return null;
    const inView = genes.filter((gene) => gene.end >= view.start && gene.start <= view.end);
    return { shown: inView.filter(isCodingGene).length, total: inView.length };
  }, [genes, view.start, view.end]);

  const commitView = useCallback(
    (next: RegionWindow) => {
      const limited = limitSpan(next, genomeBuild);
      if (sameWindow(view, limited)) return;
      setView(limited);
      setPageNumber(1);
    },
    [genomeBuild, view],
  );
  const select = useCallback(
    (index: number | null) => setSelectedKey(index === null ? null : keyOfRow(rows[index])),
    [rows],
  );
  const openVariant = useCallback(
    (index: number) => router.push(variantHref(variantIdOf(chrom, rows[index]), trait)),
    [router, chrom, rows, trait],
  );
  /* The gene's page for the phenotype being viewed, not for whichever its strongest is: a bare `/gene/<name>` plotted the gene's
     strongest phenotype, so a click on a gene in the HbA1c plot could open a plot of body height. */
  const openGene = useCallback((name: string) => router.push(geneRegionHref(name, { trait, ancestry })), [router, trait, ancestry]);
  /* A row picked in the table may sit outside the view (the table lists the whole window). Bring it in rather
     than mark nothing. */
  const selectFromTable = (index: number) => {
    select(index);
    const pos = rows[index][ROW_POS];
    if (pos < view.start || pos > view.end) {
      const half = Math.round(spanOf(view) / 2);
      commitView(clampToChromosome({ chrom, start: pos - half, end: pos + half }, genomeBuild));
    }
  };

  const exportItems = useMemo<ExportItem[]>(() => {
    if (response === null || layout === null) return [];
    /* A zoomed-in view can already be complete in the loaded rows while its own request is pending.
       A pan beyond those rows cannot: keep its data download available, but offer no picture that
       could turn an unloaded edge into an apparently empty, fully tested region. */
    const completeView = windowWithin(view, response.window);
    const baseStem = `${exportFilenamePart(trait)}-${exportFilenamePart(ancestry)}-${chrom}-${view.start}-${view.end}`;
    const pngFilename = `${boundExportFilenameStem(`${baseStem}-regional-2x`)}.png`;
    const svgFilename = `${boundExportFilenameStem(`${baseStem}-regional`)}.svg`;
    // Only scan visible rows for mapped r² when the reference is offscreen — in-view references never consult this count.
    let visibleLdCount = 0;
    if (ldOffscreen && ldForPlot !== null) {
      for (let i = 0; i < visibleRows.length; i += 1) {
        if (ldForPlot.has(keyOfRow(visibleRows[i]))) visibleLdCount += 1;
      }
    }
    // When the LD reference is outside the window and zero visible rows have mapped r²,
    // the image has no LD colouring at all so its metadata must not claim an LD panel.
    const exportLdPanel = ldActive && (!ldOffscreen || visibleLdCount > 0) ? ldState.panel : null;
    const partialLdCoverage = exportLdPanel !== null && ldOffscreen && visibleLdCount < visibleRows.length;
    const record = (format: "png" | "svg") =>
      regionalImageMetadata({
        dataset,
        format,
        releaseId: response.releaseId,
        snapshotId: response.snapshotId,
        releaseKind: response.releaseKind,
        sources: response.sources,
        trait,
        ancestry,
        window: view,
        count: visibleRows.length,
        pFloorActive: visibleRows.some((row) => isPValueUnderflow(row[ROW_P])),
        reference: referenceId,
        referenceInView,
        partialLdCoverage,
        population: pop,
        // The panel of the colours on screen, which a request still in flight does not take away: the header must not say there is no
        // LD colouring on a picture that has it.
        ldPanel: exportLdPanel,
        geneSource: context?.genes.status === "unavailable" ? null : context?.genes.source ?? null,
        render: { width: layout.width, height: layout.height, devicePixelRatio: 1 },
      });
    const png = completeView ? canvasPngExportAction({
      label: "Plot · PNG (2×)",
      rootId: exportRootId,
      metadata: record("png"),
      filename: pngFilename,
      scale: 2,
    }) : null;
    /* The old toolbar offered an SVG next to the PNG. A vector file is the better figure for a paper, but a window with
       tens of thousands of dots makes a file nothing opens, so past the limit only the PNG is offered. The action is
       built when it is chosen: it reads the plot's layers, which are not for render to touch. */
    const svg: ExportItem | null = !completeView || response.count > VECTOR_POINT_LIMIT || readVectorLayers === null
      ? null
      : {
          label: "Plot · SVG",
          onSelect: () =>
            regionalVectorExportAction({
              label: "Plot · SVG",
              rootId: exportRootId,
              metadata: record("svg"),
              filename: svgFilename,
              readLayers: readVectorLayers,
            }).onSelect(),
        };
    // The route answers an empty window with 422 (`no_matching_variants`): there is no file to offer, so no item that fails.
    const data = response.count === 0
      ? []
      : routeExportActions(
          regionDataExportDefinitions({
            dataset,
            releaseId: response.releaseId,
            snapshotId: response.snapshotId,
            state: { trait, ancestry, window: response.window, focus: referenceId, sort: "position" },
          }),
        );
    return [
      ...(png ? [{ label: png.label, onSelect: () => png.onSelect() }] : []),
      ...(svg ? [svg] : []),
      ...data.map((action) => ({ label: action.label, onSelect: () => action.onSelect() })),
    ];
  }, [dataset, response, visibleRows, view, layout, trait, ancestry, chrom, exportRootId, referenceId, referenceInView, ldOffscreen, pop, ldActive, ldForPlot, ldState.panel, context, readVectorLayers]);

  /* Said under the plot when the option is on and there is nothing to label, so a switch that changes nothing is
     explained rather than left to look broken. */
  const catalogEntries = context?.catalog.status === "ok" ? context.catalog.value : null;
  const nothingToLabel = useMemo(
    () => labelCatalog && catalogEntries !== null && ldForPlot !== null && catalogLabelTargets(visibleRows, ldForPlot, referenceKey, catalogEntries).length === 0,
    [labelCatalog, catalogEntries, ldForPlot, visibleRows, referenceKey],
  );
  const catalogLabelNote = !labelCatalog || catalogEntries === null
    ? null
    : ldForPlot === null
      ? "Catalog trait labels need linkage disequilibrium with the reference variant, which is not available here."
      : nothingToLabel
        ? "No variant in this window has a genome-wide significant GWAS Catalog claim and r² above 0.4 with the reference variant, so there is nothing to label."
        : null;

  const loadingRows = rowsState.loading;
  const strongest = lead >= 0 ? rows[lead] : null;
  const summary = response === null
    ? loadingRows ? "Loading the region…" : "No data for this region."
    : `${formatWindowMb(dataWindow)}: ${formatCount(response.count)} variants${strongest ? `, strongest at position ${formatCount(strongest[ROW_POS])}` : ""}.`;
  const title = `Regional association plot for ${traitLabel}, ${ancestryLabel}, ${formatWindowMb(view)}`;
  const selectedRow = selectedIndex >= 0 ? rows[selectedIndex] : null;
  const selectedR2 = selectedRow && referenceKey !== null && ldForPlot ? ldForPlot.get(keyOfRow(selectedRow)) : undefined;
  const chromLength = chromosomeLengths(genomeBuild)[chrom];
  const canPanRight = chromLength === undefined || view.end < chromLength;
  const contextNotes = contextNotesFor(context);
  const sameInitialQuery = response && initialRows && response.trait === initialRows.trait && response.ancestry === initialRows.ancestry && sameWindow(response.window, initialRows.window);
  const changedNotice = sourceChangedNotice(expectedSnapshot, sameInitialQuery ? response.snapshotId : null);
  const missingSelection = selectedKey !== null && response !== null && !loadingRows && selectedIndex < 0;
  const otherGroup = comparisonGroups?.find((group) => group !== ancestry);
  const isConditionalMainEffect =
    response?.sourceTests !== undefined
      ? response.sourceTests.includes("ADD-CONDTL")
      : sourceTest === "ADD-CONDTL";

  return (
    <div className="grid min-w-0 gap-5">
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">{summary}</div>
      {changedNotice ? <p role="status" className="m-0 rounded-[6px] border border-[#e2e4e8] bg-muted px-4 py-3 text-sm">{changedNotice}</p> : null}
      {missingSelection ? (
        <p role="status" className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[6px] border border-[#e2e4e8] bg-muted px-4 py-3 text-sm">
          <span>The selected variant has no supplied row in the loaded window. Its selection is preserved in copied links.</span>
          <button
            type="button"
            onClick={() => select(null)}
            className={cn("min-h-6 rounded font-semibold text-[#2d5da1] underline underline-offset-2 hover:text-[#584199] hover:no-underline", focusRing)}
          >
            Clear selection
          </button>
        </p>
      ) : null}

      <section aria-labelledby="regional-heading" aria-busy={loadingRows} className="min-w-0 overflow-hidden rounded-[6px] border border-[#e2e4e8] bg-white">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2.5 border-b border-[#e2e4e8] px-4 py-3.5">
          <div className="min-w-0">
            <h2 id="regional-heading" className="text-base font-bold leading-[1.3]">Regional association</h2>
            <p className="mt-[3px] text-xs text-muted-foreground">
              {traitLabel} · {ancestryLabel} · <span className="font-mono">{formatWindowMb(view)}</span>
              {response ? ` · ${formatCount(inView)} variants` : ""}
            </p>
            {isConditionalMainEffect ? (
              <p className="mb-0 mt-1.5">
                <span
                  title="Main genotype effect estimated conditionally in a genotype-by-environment interaction model (at covariate reference E = 0), rather than a standard marginal additive GWAS."
                  className="inline-flex min-h-5 items-center rounded-[4px] border border-[#e9d9a6] bg-caution-soft px-2 py-0.5 text-[11px] font-semibold leading-none text-[#7a4a06]"
                >
                  Conditional main effect · ADD-CONDTL
                </span>
              </p>
            ) : null}
          </div>
          <div className="flex max-w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-2 sm:justify-end">
            <p className="m-0 inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-[#4b5563]">
              <span aria-hidden="true" className="w-4 border-t-[1.5px] border-dashed border-[#c46167]" />
              Genome-wide 5 × 10<span className="relative -top-[.4em] ml-[-4px] text-[.78em]">−8</span>
            </p>
            {otherGroup && datasetCapabilities(dataset).comparisons.additive ? (
              <Link
                className={cn("inline-flex min-h-11 items-center rounded-[6px] border border-[#e2e4e8] bg-white px-3 text-[13px] font-semibold hover:bg-muted hover:no-underline sm:min-h-[38px]", focusRing)}
                href={comparisonHref(dataset, { mode: "region", trait, groups: [ancestry, otherGroup], window: view })}
              >
                Compare this region across analysis groups
              </Link>
            ) : null}
            <CopyCurrentView
              className="max-w-full sm:justify-end [&>[role=status]:empty]:-ml-3"
              buildHref={() => {
                if (!response?.snapshotId || !windowWithin(view, response.window)) throw new Error("Regional evidence is still loading");
                return regionViewHref({
                  dataset, trait, ancestry, window: view, sourceWindow: response?.window, snapshotId: response?.snapshotId,
                  state: { selected: selectedKey === null ? null : `${chrom}:${selectedKey}`, reference: referenceId, population: pop, genesFilter, labelCatalog, legendShown, order, page: page.page, pageSize },
                });
              }}
            />
          </div>
        </div>

        <RegionToolbar
          backHref={backHref}
          backLabel={backLabel}
          canPanLeft={view.start > 1}
          canPanRight={canPanRight}
          canZoomIn={spanOf(view) > MIN_REGION_SPAN}
          canZoomOut={spanOf(view) < MAX_REGION_SPAN}
          canReset={!sameWindow(view, initialWindow)}
          onPan={(fraction) => commitView(panWindow(view, fraction, genomeBuild))}
          onZoom={(factor) => commitView(zoomWindow(view, factor, genomeBuild))}
          onReset={() => {
            if (!sameWindow(view, initialWindow)) {
              setView(initialWindow);
              setPageNumber(1);
            }
          }}
          seriesControl={seriesControl}
          pop={pop}
          onPop={setPop}
          genesFilter={genesFilter}
          onGenesFilter={setGenesFilter}
          geneCounts={geneCounts}
          labelCatalog={labelCatalog}
          onLabelCatalog={setLabelCatalog}
          catalogAvailable={catalogEntries !== null}
          legendShown={legendShown}
          onLegend={setLegendShown}
          exportItems={exportItems}
        />

        {note ? <div className="border-b border-[#eceef2] px-4 py-2.5 text-xs leading-[1.5] text-[#4b5563]">{note}</div> : null}
        {rowsState.error ? (
          <p role="alert" className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-[#e9d9a6] bg-caution-soft px-4 py-2.5 text-sm text-[#7a4a06]">
            {rowsState.error}
            {rowsState.retryable ? (
              <button type="button" onClick={rowsState.retry} className="min-h-6 font-semibold underline underline-offset-2 hover:no-underline">
                Try again
              </button>
            ) : null}
          </p>
        ) : null}

        <RegionLegend
          referenceLabel={referenceLabel}
          pop={pop}
          status={ldState.status}
          offscreen={ldOffscreen}
          showKey={legendShown}
          onUseLead={
            viewLead >= 0
              ? () => setChosenReference(variantIdOf(chrom, visibleRows[viewLead]))
              : null
          }
          onRetry={ldState.retry}
        />

        {catalogLabelNote ? <p role="status" className="m-0 border-b border-[#eceef2] px-4 py-2 text-xs leading-[1.5] text-muted-foreground">{catalogLabelNote}</p> : null}

        <RegionalPlot
            genomeBuild={genomeBuild}
          rows={rows}
          chrom={chrom}
          dataWindow={dataWindow}
          view={view}
          context={context}
          ld={ldForPlot}
          referenceKey={referenceKey}
          genesFilter={genesFilter}
          labelCatalog={labelCatalog}
          selectedKey={selectedKey}
          highlightGene={highlightGene}
          title={title}
          ariaLabel={`${title}: ${response ? `${formatCount(inView)} variants` : "loading"}. Drag to pan, hold ctrl or cmd and scroll to zoom. With the plot focused, the left and right arrow keys pan and plus and minus zoom; the table below lists every variant.`}
          loading={loadingRows}
          rowsFailed={rowsState.error !== null}
          contextFailed={contextFailed}
          exportRootId={exportRootId}
          onVectorLayers={registerVectorLayers}
          onViewChange={commitView}
          onSelect={select}
          onOpenVariant={openVariant}
          onOpenGene={openGene}
          onLayout={setLayout}
        />

        <p className="m-0 border-t border-[#f0f1f4] bg-[#fafafc] px-4 py-1.5 text-[11.5px] leading-[1.45] text-[#637086]">
          Drag to pan · Ctrl/⌘ + scroll to zoom · Click a variant to inspect · Double-click to open variant page
        </p>

        {selectedRow ? (
          <SelectedVariant
            chrom={chrom}
            row={selectedRow}
            trait={trait}
            ancestry={ancestry}
            r2={selectedR2}
            isReference={referenceKey !== null && keyOfRow(selectedRow) === referenceKey}
            ldActive={ldActive}
            effectScale={effectScale}
            catalog={context?.catalog.status === "ok" ? context.catalog.value.find((entry) => entry.pos === selectedRow[ROW_POS]) ?? null : null}
            onUseAsReference={() => setChosenReference(variantIdOf(chrom, selectedRow))}
            onClear={() => select(null)}
          />
        ) : null}

        <div className="border-t border-[#e2e4e8] px-4 pb-3.5 pt-3 text-xs leading-[1.55] text-muted-foreground">
          <p className="m-0">
            Association results come from the selected study. Gene models, recombination and GWAS Catalog context use the LocusZoom portal (University of Michigan, {genomeBuild}). LD uses the selected reference panel and population; it does not represent LD measured in this study.
          </p>
          {contextNotes.map((line) => <p key={line} className="mb-0 mt-1.5">{line}</p>)}
          {contextFailed ? (
            <p role="status" className="mb-0 mt-1.5 text-[#7a4a06]">
              {contextAuthExpired ? (
                "Your session has ended. Sign in again to load gene models, recombination and GWAS Catalog context."
              ) : (
                <>
                  Gene models, the recombination rate and GWAS Catalog hits could not be loaded for this area.{" "}
                  <button type="button" onClick={retryContext} className="min-h-6 font-semibold underline underline-offset-2 hover:no-underline">
                    Try again
                  </button>
                </>
              )}
            </p>
          ) : null}
        </div>
      </section>

      <RegionTable
        rows={rows}
        windowText={formatWindowMb(dataWindow)}
        chrom={chrom}
        trait={trait}
        ancestry={ancestry}
        ld={ldForPlot}
        ldActive={ldActive}
        failed={rowsState.error !== null && response === null}
        referenceKey={referenceKey}
        selectedKey={selectedKey}
        order={order}
        page={page.page}
        pageSize={pageSize}
        indices={tableRows}
        total={ordered.length}
        pages={page.pages}
        start={page.start}
        onOrderChange={(next) => {
          setOrder(next);
          setPageNumber(1);
        }}
        onPageChange={setPageNumber}
        onPageSizeChange={(size) => {
          setPageSize(size);
          setPageNumber(1);
        }}
        onSelect={selectFromTable}
      />
    </div>
  );
}

function referenceInWindow(referenceId: string | null, window: RegionWindow): boolean {
  if (referenceId === null) return false;
  const first = referenceId.indexOf(":");
  if (first <= 0) return false;
  const second = referenceId.indexOf(":", first + 1);
  if (second <= first + 1) return false;
  const refChrom = referenceId.slice(0, first);
  const refPos = Number(referenceId.slice(first + 1, second));
  return refChrom === window.chrom && Number.isFinite(refPos) && refPos >= window.start && refPos <= window.end;
}

function formatVariant(chrom: string, variantId: string): string {
  const first = variantId.indexOf(":");
  if (first < 0) return variantId;
  const second = variantId.indexOf(":", first + 1);
  if (second < 0) return variantId;
  const third = variantId.indexOf(":", second + 1);
  if (third < 0) return variantId;
  const pos = variantId.slice(first + 1, second);
  const ref = variantId.slice(second + 1, third);
  const alt = variantId.slice(third + 1);
  const position = Number(pos);
  return Number.isFinite(position) && ref.length > 0 && alt.length > 0
    ? locusLabel({ chrom, pos: position, ref, alt })
    : variantId;
}

/** What a missing layer means, once, under the plot: said only when the layer is not there. */
function contextNotesFor(context: ReturnType<typeof useRegionContext>["context"]): string[] {
  if (context === null) return [];
  const notes: string[] = [];
  const why = (reason: string) => (reason === "disabled" ? "is switched off on this server" : "could not be loaded");
  if (context.genes.status === "fallback") notes.push(context.genes.note);
  else if (context.genes.status === "unavailable") notes.push(`The gene track ${why(context.genes.reason)}.`);
  if (context.recomb.status === "unavailable") notes.push(`The recombination rate ${why(context.recomb.reason)}.`);
  if (context.catalog.status === "unavailable") notes.push(`The GWAS Catalog track ${why(context.catalog.reason)}.`);
  return notes;
}
