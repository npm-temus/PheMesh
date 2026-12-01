"use client";

import { Fragment, useCallback, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { LinkIcon } from "lucide-react";
import { explorerReducer, initialExplorerState, pageForIndex, resolveSelection } from "@/features/phenotype-page/explorer-state";
import { Inspector } from "@/features/phenotype-page/inspector";
import type { LociExportFormat } from "@/features/phenotype-page/loci-export";
import { LociTable } from "@/features/phenotype-page/loci-table";
import { isGenomeWide, locusFromEvidence, locusFromPoint, locusLabel, type Locus } from "@/features/phenotype-page/locus";
import type { StepAction } from "@/features/phenotype-page/locus-plot";
import { PlotCard } from "@/features/phenotype-page/plot-card";
import type { PublicQqStatus, PublicQqSummary } from "@/lib/pheweb/public-model";
import type { Stratum } from "@/features/phenotype-page/strata";
import { filterAndSort, isMafOnlyLoci, paginate, type PageSize, type TableFilter } from "@/features/phenotype-page/table-model";
import type { ExportItem } from "@/features/variant-page/export-menu";
import { formatCount } from "@/features/variant-page/format";
import { requireGenomeBuild, type CapabilityResult } from "@/features/visualizations-next/contracts";
import type { FilteredWorkspaceData } from "@/features/visualizations-next/phenotype/filtered/contracts";
import { filteredExportActions } from "@/features/visualizations-next/phenotype/filtered/export-actions";
import { PlotIssue } from "@/features/phenotype-page/plot-issue";
import type { ManhattanPointModel } from "@/features/visualizations-next/phenotype/manhattan/contracts";
import type { Ancestry } from "@/lib/ancestry";
import { useDataset } from "@/components/DatasetProvider";
import { formatPValueAriaLabel, getPValueDisplayParts, isPValueUnderflow } from "@/lib/pvalues";
import { CopyCurrentView } from "@/features/sharing/copy-current-view";
import { sourceChangedNotice } from "@/features/sharing/view-state";
import { phenotypeViewHref, type PhenotypeSharedView } from "@/features/phenotype-page/shared-view";
import type { FullSeriesLinks, StudyDownload } from "@/features/phenotype-page/full-series-download";
import { comparisonHref } from "@/features/comparison/state";
import { datasetCapabilities } from "@/lib/dataset-capabilities";
import type { ResultSnapshot } from "@/lib/pheweb/provenance";
import { cn, focusRing, preferredScrollBehavior } from "@/lib/utils";
import { useInspectorSheet } from "./use-inspector-sheet";

const PublicQqCard = dynamic(
  () => import("@/features/phenotype-page/public-qq-card").then((mod) => mod.PublicQqCard),
  {
    loading: () => (
      <section
        aria-busy="true"
        aria-label="Loading QQ plot"
        className="min-w-0 rounded-[6px] border border-[#e2e4e8] bg-white"
      >
        <div className="border-b border-[#e2e4e8] px-4 py-3.5">
          <div className="h-5 w-24 rounded bg-[#f6f7f9]" />
          <div className="mt-2 h-3.5 w-48 rounded bg-[#f6f7f9]" />
        </div>
        <div className="@container p-2">
          <div className="h-[304px] w-full rounded-[4px] bg-[#fafbff] @min-[480px]:h-[508px]" />
        </div>
      </section>
    ),
  },
);

const EXPORT_NOTE =
  "Files hold every candidate locus listed here, whatever the search and sort. The JSON file also records the release and thresholds.";

function activeElement(): HTMLElement | null {
  return document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
}

function selectedLocusOpener(root: HTMLElement | null): HTMLElement | null {
  const controls = root?.querySelectorAll<HTMLElement>('#candidate-loci button[aria-pressed="true"]');
  return Array.from(controls ?? []).find((control) => control.getClientRects().length > 0) ?? null;
}

function focusLocatedRow(root: HTMLElement | null): void {
  const controls = Array.from(
    root?.querySelectorAll<HTMLElement>('#candidate-loci button[aria-pressed="true"]') ?? [],
  );
  const behavior = preferredScrollBehavior();
  const focusAndScroll = (control: HTMLElement): boolean => {
    control.focus({ preventScroll: true });
    if (document.activeElement !== control) return false;
    control.scrollIntoView?.({ block: "nearest", behavior });
    return true;
  };
  const visible = controls.find((control) => control.getClientRects().length > 0);
  if (visible && focusAndScroll(visible)) return;
  for (const control of controls) {
    if (focusAndScroll(control)) return;
  }
}

function announceClientExportError(error: unknown): void {
  void import("@/features/visualizations-next/export/export-announcements")
    .then(({ announceExportFailure }) => {
      announceExportFailure(error, document);
    })
    .catch(() => {
      // Ignore dynamic import errors during export failure announcement.
    });
}

/** Load an export's module on first use, then run the export; a failed load or export is announced. */
function lazyExport<M>(load: () => Promise<M>, run: (mod: M) => void): void {
  void load().then(run).catch(announceClientExportError);
}

/**
 * Everything on the page that depends on WHICH locus is selected: the plot's
 * highlight, the table's row, the inspector. They share one piece of state
 * here, so a click anywhere moves them all in the same render
 * with no server round trip. The plot's own filters are not here: they choose
 * which artifact the server builds, so they live in the URL.
 */
export function PhenotypeExplorer({
  trait,
  traitLabel,
  ancestry,
  strata,
  loci,
  cap,
  result = null,
  initialFocus,
  focusedLocus = null,
  initialFocusStatus = null,
  initialView,
  sharedViewNotice,
  expectedSnapshot,
  fullSeries,
  sourceDownload,
  candidateProvenance,
  releaseId,
  plotMode = "manhattan",
  plotSwitcher = null,
  publicQq = null,
  publicQqStatus,
  about,
}: {
  trait: string;
  traitLabel: string;
  ancestry: Ancestry;
  strata: readonly Stratum[];
  /** The strongest candidate loci of this stratum, capped; strongest first. */
  loci: readonly Locus[];
  cap: number;
  result?: CapabilityResult<FilteredWorkspaceData> | null;
  /** The `?focus=` the page was entered with. Entry-only: the address bar does not follow the selection afterwards. */
  initialFocus: string | null;
  /** Lightweight focus-variant resolution used on public `?plot=qq` when `result` is skipped. */
  focusedLocus?: Locus | null;
  initialFocusStatus?: FilteredWorkspaceData["focusStatus"] | null;
  initialView?: PhenotypeSharedView | null;
  sharedViewNotice?: string | null;
  expectedSnapshot?: string | null;
  fullSeries?: FullSeriesLinks | null;
  sourceDownload?: StudyDownload | null;
  candidateProvenance: Pick<ResultSnapshot, "snapshotId" | "releaseKind" | "sources">;
  releaseId: string;
  plotMode?: "manhattan" | "qq";
  plotSwitcher?: ReactNode;
  publicQq?: PublicQqSummary | null;
  publicQqStatus?: PublicQqStatus;
  /** Server-rendered "About this phenotype", rendered full-width below the plot/table + sticky inspector grid. */
  about: ReactNode;
}) {
  const dataset = useDataset();
  const genomeBuild = requireGenomeBuild(dataset.genomeBuild);
  const stratum = strata.find((row) => row.ancestry === ancestry)!;
  const ancestryLabel = stratum.label;
  const ready = result?.status === "ready" ? result : null;
  const pointsById = useMemo(() => {
    const map = new Map<string, ManhattanPointModel>();
    const points = ready?.data.model.points;
    if (!points) return map;
    for (let i = 0; i < points.length; i += 1) {
      const point = points[i];
      if (!map.has(point.variantId)) map.set(point.variantId, point);
    }
    return map;
  }, [ready]);
  const plotIdentity = `${ready?.data.filter.preset ?? ""}|${ready?.data.filter.consequenceCategory ?? ""}|${ready?.metadata.provenance.snapshotId ?? ""}`;
  const [state, dispatch] = useReducer(explorerReducer, { focus: initialFocus, view: initialView }, ({ focus, view }) => initialExplorerState(focus, view));
  const incomingView = initialView ? JSON.stringify({ initialView, initialFocus, expectedSnapshot }) : null;
  const [seenView, setSeenView] = useState(incomingView);
  const [seenFocus, setSeenFocus] = useState(initialFocus);
  const [seenPlot, setSeenPlot] = useState(plotIdentity);
  const plotChanged = seenPlot !== plotIdentity;
  if (plotChanged) setSeenPlot(plotIdentity);
  const externalExcluded =
    plotChanged &&
    initialFocus === null &&
    state.external !== null &&
    !pointsById.has(state.external.id);
  // A copied link can navigate to this same trait/group without unmounting it.
  // Ordinary filter and focus navigations keep the reader's current table
  // settings while reconciling `?focus=` changes (including filters that strip
  // a previously fetched non-table focus or exclude an external plot dot).
  if (seenView !== incomingView) {
    setSeenView(incomingView);
    setSeenFocus(initialFocus);
    if (initialView) dispatch({ type: "restore", focus: initialFocus, view: initialView });
    else if (seenFocus !== initialFocus) dispatch({ type: "syncFocus", focus: initialFocus });
    else if (externalExcluded) dispatch({ type: "syncFocus", focus: null });
  } else if (!initialView && seenFocus !== initialFocus) {
    setSeenFocus(initialFocus);
    dispatch({ type: "syncFocus", focus: initialFocus });
  } else if (externalExcluded) {
    dispatch({ type: "syncFocus", focus: null });
  }
  const exportRootId = useId();
  const layoutRef = useRef<{ width: number; height: number } | null>(null);

  const focusStatus = ready?.data.focusStatus ?? initialFocusStatus ?? null;
  const lociById = useMemo(() => new Map(loci.map((locus) => [locus.id, locus])), [loci]);

  // The exact row the server fetched for a `focus` that is not a table locus.
  const fetched = useMemo<Locus | null>(() => {
    const evidence = ready?.data.selectedEvidence ?? null;
    if (evidence) {
      const point = ready?.data.model.selectedPoint ?? null;
      return point && point.variantId === evidence.variantId ? locusFromPoint(point, evidence) : locusFromEvidence(evidence, null);
    }
    return focusedLocus ?? null;
  }, [ready, focusedLocus]);

  const { locus: selected, missing } = useMemo(
    () => resolveSelection(loci, state.selectedId, state.external, fetched, focusStatus, lociById),
    [loci, state.selectedId, state.external, fetched, focusStatus, lociById],
  );

  // Prefer the exact server evidence or plotted point when filters change,
  // falling back to any consequence annotation already carried on the locus.
  const selectedConsequence = useMemo(() => {
    if (!selected) return null;
    if (ready) {
      const evidence = ready.data.selectedEvidence;
      if (evidence?.variantId === selected.id) return evidence.consequence ?? selected.consequence ?? null;
      const point = ready.data.model.selectedPoint;
      if (point?.variantId === selected.id) return point.consequence ?? selected.consequence ?? null;
      const plotted = pointsById.get(selected.id)?.consequence;
      if (plotted != null) return plotted;
    }
    return selected.consequence ?? null;
  }, [selected, ready, pointsById]);

  const selectedVariant = useMemo(
    () => (selected ? { ref: selected.ref, alt: selected.alt, af: selected.af, consequence: selectedConsequence } : null),
    [selected, selectedConsequence],
  );

  const deferredQuery = useDeferredValue(state.filter.query);
  const deferredFilter = useMemo<TableFilter>(
    () => (deferredQuery === state.filter.query ? state.filter : { ...state.filter, query: deferredQuery }),
    [state.filter, deferredQuery],
  );
  const ordered = useMemo(() => filterAndSort(loci, deferredFilter), [loci, deferredFilter]);
  const orderedIndexById = useMemo(() => {
    const map = new Map<string, number>();
    for (let i = 0; i < ordered.length; i += 1) {
      map.set(ordered[i].id, i);
    }
    return map;
  }, [ordered]);
  const page = useMemo(() => paginate(ordered, state.page, state.pageSize), [ordered, state.page, state.pageSize]);
  const position = selected ? (orderedIndexById.get(selected.id) ?? -1) : -1;

  const resultsRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const skipRestoreFocusRef = useRef(false);
  const liveRegionRef = useRef<HTMLDivElement | null>(null);
  const announcedKeyRef = useRef<string | null>(null);
  const pendingLocateRef = useRef(false);
  const [locateToken, setLocateToken] = useState(0);

  /* The selection is NOT written to the address bar, and nothing on this page may
     call `history.pushState` or `replaceState`. Next patches both: any call that
     is not its own (a `null` state and a URL) makes the router dispatch
     ACTION_RESTORE (next/dist/client/components/app-router.js:237-278), and
     `dispatchAction` marks whatever navigation is still pending as `discarded`
     (app-router-instance.js:147-153). So picking a locus while a stratum tile's
     <Link> or a plot filter's `router.replace` was still loading silently
     cancelled it: the page stayed on the old stratum or filter, and the site's
     progress bar ended early.

     `?focus=` is therefore ENTRY-ONLY (`initialFocus`). What carries the
     selection instead: the plot filters put it in the href they navigate to
     (PlotCard `focusId`). Only a selection that RESOLVED is carried: an entry
     `focus` that matched nothing is not the reader's choice. */
  const focusId = missing === null ? state.selectedId : null;

  const closeSheet = useCallback(() => dispatch({ type: "sheet", open: false }), []);
  const { desktop, sheetShown } = useInspectorSheet({
    open: state.sheetOpen,
    close: closeSheet,
    rootRef,
    closeRef,
    openerRef,
    selectedControl: selectedLocusOpener,
    skipRestoreFocusRef,
  });

  const latestRef = useRef({
    loci,
    lociById,
    ordered,
    orderedIndexById,
    selected,
    position,
    desktop,
    pageSize: state.pageSize,
    sheetShown,
    filterSort: state.filter.sort,
  });
  useLayoutEffect(() => {
    latestRef.current = {
      loci,
      lociById,
      ordered,
      orderedIndexById,
      selected,
      position,
      desktop,
      pageSize: state.pageSize,
      sheetShown,
      filterSort: state.filter.sort,
    };
  });

  useEffect(() => {
    if (!pendingLocateRef.current || deferredQuery !== state.filter.query) return;
    pendingLocateRef.current = false;
    focusLocatedRow(rootRef.current);
  }, [locateToken, deferredQuery, state.filter.query]);

  /* The plot is one focusable region: stepping with the arrow keys changes the
     inspector, which a screen-reader user is not looking at. Say what is now
     selected. Silent on first render, keyed on WHAT is selected so unrelated
     re-renders say nothing; written directly to the live region after commit
     so selection changes never force a synchronous double-render. */
  const selectionKey = selected?.id ?? "";
  useEffect(() => {
    if (announcedKeyRef.current === null) {
      announcedKeyRef.current = selectionKey;
      return;
    }
    if (announcedKeyRef.current === selectionKey) return;
    announcedKeyRef.current = selectionKey;
    const { selected: currentSelected, position: currentPosition, ordered: currentOrdered } = latestRef.current;
    if (!currentSelected || !liveRegionRef.current) return;
    const pAria = formatPValueAriaLabel(
      getPValueDisplayParts(currentSelected.atFloor || isPValueUnderflow(currentSelected.p) ? 0 : currentSelected.p),
    );
    const tier = isGenomeWide(currentSelected)
      ? currentSelected.isLocus
        ? "genome-wide significant"
        : "genome-wide significant, non-lead variant"
      : currentSelected.isLocus
        ? "candidate locus"
        : "plotted variant";
    const positionText =
      currentPosition >= 0 ? `, ${formatCount(currentPosition + 1)} of ${formatCount(currentOrdered.length)}` : "";
    liveRegionRef.current.textContent = `Selected ${locusLabel(currentSelected)}${currentSelected.genes[0] ? `, near ${currentSelected.genes[0]}` : ""}, ${tier}, p-value ${pAria}${positionText}.`;
  }, [selectionKey]);

  const onLayout = useCallback((next: { width: number; height: number }) => {
    layoutRef.current = next;
  }, []);

  const select = useCallback((id: string, openDetails: boolean, opener?: HTMLElement) => {
    if (openDetails) openerRef.current = opener ?? activeElement();
    const { orderedIndexById: indexById, desktop: isDesktop, pageSize: currentPageSize } = latestRef.current;
    const index = indexById.get(id) ?? -1;
    dispatch({
      type: "select",
      id,
      external: null,
      openDetails: openDetails && !isDesktop,
      page: pageForIndex(index, currentPageSize),
    });
  }, []);

  const openDetails = useCallback((opener?: HTMLElement) => {
    openerRef.current = opener ?? activeElement();
    const { desktop: isDesktop, selected: currentSelected } = latestRef.current;
    if (!isDesktop && currentSelected !== null) dispatch({ type: "sheet", open: true });
  }, []);

  /* A click on a dot selects it, like the table and the arrow keys do: the inspector shows it, and the
     inspector's "Regional plot around this variant" is the way on. It must not navigate. The old PheWeb opened the
     regional plot from the dot (`get_link_to_LZ` in `pheno.js`), and this page did too until the reader asked for
     it not to: that link already sits beside the plot, and a click that leaves the page cannot be used to look at
     a dot.

     A table locus wins, so the inspector and the hover card agree about a peak that the scan and PheWeb's top
     hits count differently. A dot that is not one carries its own estimate, frequencies and genes (the hover card
     reads the same fields), so it needs no trip to the server. */
  const onSelectPoint = useCallback((point: ManhattanPointModel, opener?: HTMLElement) => {
    openerRef.current = opener ?? activeElement();
    const {
      lociById: currentLociById,
      orderedIndexById: indexById,
      desktop: isDesktop,
      pageSize: currentPageSize,
    } = latestRef.current;
    const inTable = currentLociById.has(point.variantId);
    const index = inTable ? (indexById.get(point.variantId) ?? -1) : -1;
    dispatch({
      type: "select",
      id: point.variantId,
      external: inTable ? null : locusFromPoint(point),
      openDetails: !isDesktop,
      page: pageForIndex(index, currentPageSize),
    });
  }, []);

  const stepSelection = useCallback(
    (delta: -1 | 1) => {
      const { ordered: currentOrdered, position: currentPosition } = latestRef.current;
      const next = currentOrdered[currentPosition + delta];
      if (next) select(next.id, false);
    },
    [select],
  );

  const locate = useCallback(() => {
    const {
      selected: currentSelected,
      position: currentPosition,
      sheetShown: isSheetShown,
      pageSize: currentPageSize,
      loci: currentLoci,
      filterSort,
    } = latestRef.current;
    if (!currentSelected) return;
    if (currentPosition >= 0) {
      if (isSheetShown) {
        skipRestoreFocusRef.current = true;
        openerRef.current = null;
      }
      dispatch({ type: "locate", page: Math.floor(currentPosition / currentPageSize) + 1 });
      pendingLocateRef.current = true;
      setLocateToken((token) => token + 1);
      return;
    }
    const unfiltered = filterAndSort(currentLoci, { query: "", sort: filterSort });
    const index = unfiltered.findIndex((locus) => locus.id === currentSelected.id);
    if (index < 0) return;
    if (isSheetShown) {
      skipRestoreFocusRef.current = true;
      openerRef.current = null;
    }
    dispatch({ type: "clearFilters" });
    dispatch({ type: "locate", page: Math.floor(index / currentPageSize) + 1 });
    pendingLocateRef.current = true;
    setLocateToken((token) => token + 1);
  }, []);

  /* Walk the table's current filtered/sorted order when non-empty so Plot arrow keys
     and Inspector Previous/Next always step identically (falling back to all loci
     only when search filters out every row). */
  const stepRanked = useCallback((action: StepAction) => {
    const {
      ordered: currentOrdered,
      orderedIndexById: indexById,
      loci: currentLoci,
      selected: currentSelected,
      pageSize: currentPageSize,
    } = latestRef.current;
    const list = currentOrdered.length > 0 ? currentOrdered : currentLoci;
    if (list.length === 0) return;
    const at = currentSelected
      ? currentOrdered.length > 0
        ? (indexById.get(currentSelected.id) ?? -1)
        : currentLoci.findIndex((locus) => locus.id === currentSelected.id)
      : -1;
    const index = action === "first" ? 0
      : action === "last" ? list.length - 1
        : action === "next" ? Math.min(list.length - 1, Math.max(0, at) + (at < 0 ? 0 : 1))
          : Math.max(0, at - 1);
    const target = list[index];
    if (!target) return;
    dispatch({
      type: "select",
      id: target.id,
      external: null,
      openDetails: false,
      page: currentOrdered.length > 0 ? pageForIndex(index, currentPageSize) : undefined,
    });
  }, []);

  const handleFilterChange = useCallback((patch: Partial<TableFilter>) => dispatch({ type: "filter", patch }), []);
  const handlePageChange = useCallback((next: number) => dispatch({ type: "page", page: next }), []);
  const handlePageSizeChange = useCallback((size: PageSize) => dispatch({ type: "pageSize", size }), []);
  const handleTableSelect = useCallback((id: string, opener?: HTMLElement) => select(id, true, opener), [select]);

  const lookup = useCallback((id: string) => lociById.get(id), [lociById]);

  /* Build Plot data / PNG menu entries immediately on SSR so PlotCard renders
     its ExportMenu without a post-paint layout shift. `layoutRef` and
     `latestRef.current.selected` are read lazily on PNG click so selecting a
     locus or measuring the plot never invalidates memoized export props. */
  const hasPlotExports = plotMode === "manhattan" && ready !== null;
  const onPlotPngExport = useCallback(() => {
    if (plotMode !== "manhattan" || !ready) return;
    const currentActions = filteredExportActions({
      dataset,
      result: ready,
      ancestryLabel,
      exportRootId,
      selectedId: latestRef.current.selected?.id ?? null,
      visibleWindow: "whole genome",
      render: layoutRef.current ?? undefined,
    });
    currentActions[0]?.onSelect();
  }, [plotMode, dataset, ready, ancestryLabel, exportRootId]);

  const dataExportItems = useMemo<ExportItem[]>(() => {
    if (!hasPlotExports || !ready) return [];
    const [, ...dataActions] = filteredExportActions({
      dataset,
      result: ready,
      ancestryLabel,
      exportRootId,
      selectedId: null,
      visibleWindow: "whole genome",
    });
    return [
      { label: "Plot · PNG (2×)", onSelect: onPlotPngExport },
      ...dataActions.map((action) => ({ label: action.label, onSelect: () => action.onSelect() })),
    ];
  }, [hasPlotExports, dataset, ready, ancestryLabel, exportRootId, onPlotPngExport]);

  const exportItems = useMemo<ExportItem[]>(() => {
    const context = { datasetId: dataset.id, genomeBuild, trait, ancestry, releaseId, snapshotId: candidateProvenance.snapshotId, releaseKind: candidateProvenance.releaseKind, sources: candidateProvenance.sources, cap, scope: datasetCapabilities(dataset).coverage, total: stratum.candidate };
    const runLociExport = (format: LociExportFormat) =>
      lazyExport(() => import("@/features/phenotype-page/loci-export"), ({ buildLociExport, saveFile }) => {
        saveFile(buildLociExport(format, loci, context));
      });
    const runLociProvenanceExport = () =>
      lazyExport(() => import("@/features/phenotype-page/loci-export"), ({ buildLociProvenanceExport, saveFile }) => {
        saveFile(buildLociProvenanceExport(loci, context));
      });
    const runFullSeries = (
      run: (mod: typeof import("@/features/phenotype-page/full-series-download")) => Promise<void>,
    ) => {
      void import("@/features/phenotype-page/full-series-download")
        .then(async (mod) => {
          try {
            await run(mod);
          } catch (error) {
            if (!mod.isAnnouncedFullSeriesError(error)) {
              announceClientExportError(error);
            }
          }
        })
        .catch((error) => {
          announceClientExportError(error);
        });
    };
    const runStudyDownload = (href: string) =>
      lazyExport(() => import("@/features/phenotype-page/full-series-download"), ({ openStudyDownload }) => {
        openStudyDownload(href);
      });
    const item = (label: string, format: LociExportFormat): ExportItem => ({
      label,
      onSelect: () => runLociExport(format),
    });
    return [
      // With no candidate loci there is nothing for the loci files to hold, so the menu leaves them out.
      ...(loci.length > 0 ? [
        item("Loci · CSV", "csv"),
        item("Loci · TSV", "tsv"),
        item("Loci · JSON + metadata", "json"),
        { label: "Loci provenance · JSON", onSelect: runLociProvenanceExport },
      ] : []),
      ...(fullSeries ? [
        { label: "Full supplied series · TSV.GZ", onSelect: () => runFullSeries((mod) => mod.downloadFullSeriesData(fullSeries.data)) },
        { label: "Full series provenance · JSON", onSelect: () => runFullSeries((mod) => mod.downloadFullSeriesManifest(fullSeries.manifest)) },
      ] : []),
      ...(sourceDownload ? [{ label: sourceDownload.label, onSelect: () => runStudyDownload(sourceDownload.href) }] : []),
      ...(hasPlotExports ? [{ label: "Plot · PNG", onSelect: onPlotPngExport }] : []),
    ];
  }, [dataset, genomeBuild, trait, ancestry, releaseId, candidateProvenance, cap, stratum.candidate, loci, hasPlotExports, onPlotPngExport, fullSeries, sourceDownload]);
  const plotAriaLabel = useMemo(() => {
    if (!ready) return "";
    const { filter } = ready.data;
    const isFiltered = filter.preset !== "all:all" || filter.consequenceCategory !== "all";
    const countSummary = isFiltered
      ? `${formatCount(filter.counts.eligibleVariants)} eligible ${filter.counts.eligibleVariants === 1 ? "variant" : "variants"} and ${formatCount(filter.counts.eligibleDistinctLoci)} candidate ${filter.counts.eligibleDistinctLoci === 1 ? "locus" : "loci"} matching active filters`
      : `${stratum.genomeWide} genome-wide ${stratum.genomeWide === 1 ? "locus" : "loci"} and ${stratum.candidate} candidate ${stratum.candidate === 1 ? "locus" : "loci"}`;
    const tableSummary = filter.publicSummary
      ? "the table lists source-reported candidate peaks."
      : "the table lists every locus.";
    return `Manhattan plot for ${traitLabel} in ${ancestryLabel}: ${countSummary}. Use the left and right arrow keys, Home, and End to step through loci, and Enter to inspect details; ${tableSummary}`;
  }, [ready, stratum.genomeWide, stratum.candidate, traitLabel, ancestryLabel]);
  const mafOnly = useMemo(() => isMafOnlyLoci(loci), [loci]);
  const copySnapshotId =
    ready?.metadata.provenance.snapshotId ??
    (plotMode === "qq" ? candidateProvenance.snapshotId : null);
  const changedNotice = sourceChangedNotice(expectedSnapshot, copySnapshotId);
  const otherGroup =
    strata.find((row) => row.ancestry !== ancestry && row.status === "ok")?.ancestry ??
    strata.find((row) => row.ancestry !== ancestry && row.status !== "missing")?.ancestry;
  const canCopyView = Boolean(copySnapshotId && (ready !== null || plotMode === "qq"));

  return (
    <>
      <div ref={liveRegionRef} role="status" aria-live="polite" aria-atomic="true" className="sr-only" />
      <div ref={rootRef} className="app-container pt-3.5">
        {sharedViewNotice ? <p role="status" className="mb-3.5 rounded-[6px] border border-[#e2e4e8] bg-muted px-4 py-3 text-sm">{sharedViewNotice}</p> : null}
        {changedNotice ? <p role="status" className="mb-3.5 rounded-[6px] border border-[#e2e4e8] bg-muted px-4 py-3 text-sm">{changedNotice}</p> : null}
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3" inert={sheetShown}>
          <Fragment key="plot-switcher">{plotSwitcher}</Fragment>
          <div key="plot-actions" className="flex flex-wrap items-center gap-2.5">
            {canCopyView && copySnapshotId ? (
              <CopyCurrentView
                buildHref={() =>
                  phenotypeViewHref({
                    dataset,
                    trait,
                    ancestry,
                    selected: selected?.id ?? null,
                    preset: ready?.data.filter.preset ?? "all:all",
                    consequence: ready?.data.filter.consequenceCategory ?? "all",
                    plot: plotMode,
                    table: { filter: state.filter, page: page.page, pageSize: state.pageSize },
                    snapshotId: copySnapshotId,
                  })
                }
              />
            ) : (
              <button
                type="button"
                disabled
                className={cn(
                  "inline-flex min-h-11 items-center gap-1.5 rounded-[6px] border border-[#e2e4e8] bg-white px-3 text-[13px] font-semibold disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-[38px]",
                  focusRing,
                )}
              >
                <LinkIcon aria-hidden="true" className="size-3.5" />
                Copy current view
              </button>
            )}
            {otherGroup && datasetCapabilities(dataset).comparisons.additive ? (
              <Link
                prefetch={false}
                className={cn(
                  "inline-flex min-h-11 items-center rounded-[6px] border border-[#e2e4e8] bg-white px-3 text-[13px] font-semibold hover:bg-muted hover:no-underline sm:min-h-[38px]",
                  focusRing,
                )}
                href={comparisonHref(dataset, { mode: "miami", trait, groups: [ancestry, otherGroup], window: null })}
              >
                Compare analysis groups
              </Link>
            ) : null}
          </div>
        </div>
        <div className="grid items-start gap-6 min-[1100px]:grid-cols-[minmax(0,1fr)_352px]">
          <div className="grid min-w-0 gap-6" inert={sheetShown}>
            {plotMode === "qq" ? (
              <PublicQqCard
                trait={trait}
                traitLabel={traitLabel}
                ancestry={ancestry}
                ancestryLabel={ancestryLabel}
                summary={publicQq}
                qqStatus={publicQqStatus}
                releaseId={releaseId}
                genomeBuild={genomeBuild}
              />
            ) : result?.status === "ready" ? (
              <PlotCard
                result={result}
                ancestryLabel={ancestryLabel}
                selectedId={selected?.id ?? null}
                focusId={focusId}
                selectedVariant={selectedVariant}
                lookup={lookup}
                exportRootId={exportRootId}
                ariaLabel={plotAriaLabel}
                dataExportItems={dataExportItems}
                onLayout={onLayout}
                onSelectPoint={onSelectPoint}
                onStep={stepRanked}
                onActivate={openDetails}
              />
            ) : result ? (
              /* A typed outcome (consequence annotations missing, a series the
                 release lacks, a timeout): the existing workspace words each
                 one and offers the recovery. */
              <PlotIssue issue={result} ancestryLabel={ancestryLabel} />
            ) : null}
            {selected ? (
              <div
                hidden={sheetShown}
                className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-[#e2e4e8] bg-white px-3.5 py-2.5 min-[1100px]:hidden"
              >
                <div className="min-w-0">
                  <p className="m-0 text-[11px] font-medium text-muted-foreground">Selected locus</p>
                  <p className="m-0 truncate font-mono text-xs font-semibold text-foreground">
                    {locusLabel(selected)}
                    {selected.genes[0] ? ` · ${selected.genes[0]}` : ""}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={(event) => openDetails(event.currentTarget)}
                  className={cn(
                    "inline-flex min-h-11 shrink-0 items-center rounded-[6px] border border-[#584199] bg-[#584199] px-3 text-xs font-semibold text-white hover:border-[#4a3783] hover:bg-[#4a3783]",
                    focusRing,
                  )}
                >
                  Inspect selected locus
                </button>
              </div>
            ) : null}
            <LociTable
              genomeBuild={genomeBuild}
              publicSource={dataset.source === "public"}
              ancestry={ancestry}
              trait={trait}
              candidate={stratum.candidate}
              cap={cap}
              loaded={loci.length}
              mafOnly={mafOnly}
              filter={state.filter}
              page={page}
              total={ordered.length}
              pageSize={state.pageSize}
              selectedId={selected?.id ?? null}
              ancestryLabel={ancestryLabel}
              exportItems={exportItems}
              exportNote={`${fullSeries ? `${EXPORT_NOTE} Full supplied series downloads the complete generated association file and its separate provenance manifest.` : EXPORT_NOTE}${sourceDownload ? " Study downloads use the study’s current data and are not pinned by this browser’s snapshot." : ""}`}
              sectionRef={resultsRef}
              onFilterChange={handleFilterChange}
              onPageChange={handlePageChange}
              onPageSizeChange={handlePageSizeChange}
              onSelect={handleTableSelect}
            />
          </div>
          <Inspector
            genomeBuild={genomeBuild}
            locus={selected}
            consequence={selectedConsequence}
            missing={missing}
            ancestry={ancestry}
            trait={trait}
            position={position}
            total={ordered.length}
            open={sheetShown}
            closeRef={closeRef}
            onClose={closeSheet}
            onStep={stepSelection}
            onLocate={locate}
            plotMode={plotMode}
          />
        </div>

        <div className="mt-8" inert={sheetShown}>
          {about}
        </div>

        <dl className="mt-6 flex flex-wrap gap-x-6 gap-y-1 border-t border-[#e2e4e8] pt-4 text-xs text-muted-foreground" inert={sheetShown}>
          <div className="flex gap-1">
            <dt>Genome build</dt>
            <dd className="font-mono text-foreground/70">{genomeBuild}</dd>
          </div>
          <div className="flex gap-1">
            <dt>Data release</dt>
            <dd className="font-mono text-foreground/70">{releaseId}</dd>
          </div>
        </dl>
      </div>

      {sheetShown ? (
        <div
          aria-hidden="true"
          onClick={() => dispatch({ type: "sheet", open: false })}
          className="fixed inset-0 z-[55] bg-[#140f28]/45 min-[1100px]:hidden"
        />
      ) : null}
    </>
  );
}
