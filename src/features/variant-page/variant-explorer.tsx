"use client";

import { useSearchParams } from "next/navigation";
import { useDataset } from "@/components/DatasetProvider";
import { datasetGroupNoun, scopeDatasetHref } from "@/lib/datasets";

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { DataNotes } from "@/features/variant-page/data-notes";
import { decodeVariantPayload, type VariantDatasetPayload } from "@/features/variant-page/dataset";
import { EvidenceHeader } from "@/features/variant-page/evidence-header";
import type { ExportItem } from "@/features/variant-page/export-menu";
import { explorerReducer, initialExplorerState } from "@/features/variant-page/explorer-state";
import { buildFamilyView, resolveSelection } from "@/features/variant-page/family";
import { formatCount, plural } from "@/features/variant-page/format";
import { Inspector } from "@/features/variant-page/inspector";
import { buildLandscapeGroupPresets, sliceFamilyPanels, type LandscapeGroupPresetId } from "@/features/variant-page/landscape-groups";
import { LandscapePlot } from "@/features/variant-page/landscape-plot";
import { ResultsCards } from "@/features/variant-page/results-cards";
import { EmptyRows, ResultsLegend, ResultsPager } from "@/features/variant-page/results-footer";
import { ResultsTable } from "@/features/variant-page/results-table";
import { FilterLine, ResultsToolbar, sortOptions, TOOLBAR_MIN_PHENOTYPES } from "@/features/variant-page/results-toolbar";
import { SignificantHitsStrip } from "@/features/variant-page/significant-hits-strip";
import { describeFilters, filterAndSort, PAGE_SIZES, paginate } from "@/features/variant-page/table-model";
import { buildVerdict, describeSelection } from "@/features/variant-page/verdict";
import { phewasDataExportDefinitions, routeExportActions } from "@/features/visualizations-next/export/toolbar-actions";
import type { PhewasRequestedState } from "@/features/visualizations-next/phewas/contracts";
import { buildPhewasFocusHref } from "@/features/visualizations-next/phewas/state";
import { isNavigationPending } from "@/lib/navigation-feedback";
import { preferredScrollBehavior } from "@/lib/utils";
import { useInspectorSheet } from "@/features/phenotype-page/use-inspector-sheet";

const URL_SYNC_RETRY_MS = 250;

/** The release the page was built from, as the server pinned it. */
export type ReleaseStamp = Readonly<{ releaseId: string; sourceVersion: string | null; snapshotId?: string }>;

function activeElement(): HTMLElement | null {
  return document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
}

/** The selected phenotype's own button (in the matrix or the narrow-screen list), for focus to land on when the opener is gone. */
function selectedPhenotypeButton(root: HTMLElement | null): HTMLElement | null {
  const buttons = root?.querySelectorAll<HTMLElement>('[aria-label="Association results"] button[aria-pressed="true"]');
  return Array.from(buttons ?? []).find((button) => button.getClientRects().length > 0) ?? null;
}

export function VariantExplorer({
  payload,
  variantId,
  release,
  requested,
}: {
  payload: VariantDatasetPayload;
  variantId: string;
  release: ReleaseStamp;
  requested: PhewasRequestedState;
}) {
  const dataset = useDataset();
  const analysisGroups = dataset.publicApi === "pheweb2";
  const view = useMemo(() => {
    const decoded = decodeVariantPayload(payload);
    return buildFamilyView(decoded.rows, decoded.ancestries);
  }, [payload]);
  const searchParams = useSearchParams();
  const requestedFocus = requested.focus ?? null;
  const committedUrlFocus =
    searchParams !== null ? (searchParams.get("focus")?.trim() || null) : requestedFocus;
  const [state, dispatch] = useReducer(explorerReducer, undefined, () => initialExplorerState(committedUrlFocus));
  const [prevRequested, setPrevRequested] = useState(requestedFocus);
  const [prevUrlFocus, setPrevUrlFocus] = useState(committedUrlFocus);
  const [urlOwnedFocus, setUrlOwnedFocus] = useState(true);
  if (prevUrlFocus !== committedUrlFocus || prevRequested !== requestedFocus) {
    const nextFocus = prevUrlFocus !== committedUrlFocus ? committedUrlFocus : requestedFocus;
    setPrevUrlFocus(committedUrlFocus);
    setPrevRequested(requestedFocus);
    setUrlOwnedFocus(true);
    dispatch({ type: "syncFocus", focus: nextFocus });
  }

  const selection = useMemo(() => resolveSelection(view, state.focus), [view, state.focus]);
  const ordered = useMemo(() => filterAndSort(view, state.filter), [view, state.filter]);
  const page = useMemo(() => paginate(ordered, state.page, state.pageSize), [ordered, state.page, state.pageSize]);
  const verdict = useMemo(() => buildVerdict(view, analysisGroups), [view, analysisGroups]);
  const selected = selection?.t ?? null;

  /* What the search, the filters and the sort left in the table, for a reader who cannot see it change. The pager
     says this too, but only past one page; this region is always there, and speaks only when its text changes. */
  const resultsStatus = useMemo(() => {
    const shown = `${formatCount(page.total)} ${plural(page.total, "phenotype", "phenotypes")} shown.`;
    const sort = state.filter.sort === "p" ? undefined : sortOptions(view, analysisGroups).find((option) => option.value === state.filter.sort);
    return sort ? `${shown} Sorted by ${sort.label}.` : shown;
  }, [view, page.total, state.filter.sort, analysisGroups]);

  const closeRef = useRef<HTMLButtonElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const basePath = `/variant/${encodeURIComponent(variantId)}`;
  const groupPresets = useMemo(() => buildLandscapeGroupPresets(view), [view]);
  const [groupPresetId, setGroupPresetId] = useState<LandscapeGroupPresetId>("all");
  const activePreset = groupPresets.find((preset) => preset.id === groupPresetId) ?? groupPresets[0] ?? null;
  const landscapeView = useMemo(
    () => (activePreset && activePreset.id !== "all" ? sliceFamilyPanels(view, activePreset.panelIndexes) : view),
    [view, activePreset],
  );
  const visibleAncestries = useMemo(
    () =>
      activePreset && activePreset.id !== "all"
        ? new Set(activePreset.panelIndexes.map((index) => view.panels[index].ancestry))
        : undefined,
    [view, activePreset],
  );

  // Mirror the shareable part of the view (which phenotype is selected) into the URL
  // without a server round trip: the dataset is already here, and `router.replace`
  // would re-render the server component and send all of it again on every click.
  //
  // NOT while a router navigation is in flight. Next patches `history.replaceState`
  // to dispatch ACTION_RESTORE, and the router marks a pending navigation as
  // discarded when one arrives (app-router.js, app-router-instance.js): a reader who
  // clicked "Open phenotype page" and then touched the plot would silently cancel it.
  // The repo already tracks that state for its progress bar. If the navigation
  // commits this page unmounts and nothing is lost; if it is abandoned the flag
  // clears and the URL catches up.
  //
  // Keyed on the focus the address bar was last given, not on "is this the first run": under React's StrictMode (dev) an
  // effect runs twice at mount, and a "first run" flag would let the second run rewrite a link the reader arrived on.
  const syncedFocus = useRef(state.focus);
  useEffect(() => {
    if (urlOwnedFocus) {
      syncedFocus.current = state.focus;
      return;
    }
    if (state.focus === syncedFocus.current) return;
    const targetFocus = state.focus;
    const href = buildPhewasFocusHref(basePath, targetFocus);
    // Best-effort: the address bar is a convenience, and a browser may refuse replaceState (Safari allows 100 in 30 seconds).
    const sync = () => {
      syncedFocus.current = targetFocus;
      try {
        window.history.replaceState(null, "", scopeDatasetHref(dataset, href));
      } catch {
        // The page works without it.
      }
    };
    if (!isNavigationPending()) {
      sync();
      return;
    }
    const timer = setInterval(() => {
      if (isNavigationPending()) return;
      clearInterval(timer);
      sync();
    }, URL_SYNC_RETRY_MS);
    return () => clearInterval(timer);
  }, [basePath, state.focus, urlOwnedFocus, dataset]);

  // What the reader used to open the sheet, so closing it can give focus back. Taken from the click itself, not from
  // `document.activeElement`: a click on part of a row that cannot take focus, or in a browser that does not focus a
  // button on click (Safari), leaves the active element as <body>, and there would be nothing to return to.
  const openerRef = useRef<HTMLElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const closeSheet = useCallback(() => dispatch({ type: "sheet", open: false }), []);
  const { desktop, sheetShown } = useInspectorSheet({ open: state.sheetOpen, close: closeSheet, rootRef, closeRef, openerRef, selectedControl: selectedPhenotypeButton });

  /* The plot is a single focusable image: stepping through results with the
     arrow keys changes the inspector, which a screen-reader user is not looking
     at. Say what is now selected. Silent on first render, and keyed on WHAT is
     selected, so unrelated re-renders say nothing. Adjusted during render (the
     pattern React documents for state derived from a changing value) rather than
     in an effect. */
  const selectionKey = selection ? view.code[selection.t] : "";
  const [announcedKey, setAnnouncedKey] = useState(selectionKey);
  const [announcement, setAnnouncement] = useState("");
  if (announcedKey !== selectionKey) {
    setAnnouncedKey(selectionKey);
    if (selection) setAnnouncement(describeSelection(view, selection.t, analysisGroups));
  }

  const select = useCallback((t: number, openDetails: boolean, opener?: HTMLElement | null) => {
    if (openDetails) openerRef.current = opener ?? activeElement();
    setUrlOwnedFocus(false);
    dispatch({ type: "select", code: view.code[t], openDetails: openDetails && !desktop });
  }, [view, desktop]);

  const openDetails = () => {
    openerRef.current = activeElement();
    if (!desktop) dispatch({ type: "sheet", open: true });
  };

  /* Picking a phenotype by name brings the table to its page. If the filters hide it the
     table stays where it is: the inspector has it, and the filter line says why the table does not. */
  const find = (t: number) => {
    const position = ordered.indexOf(t);
    setUrlOwnedFocus(false);
    dispatch({ type: "find", code: view.code[t], page: position >= 0 ? Math.floor(position / state.pageSize) + 1 : null });
  };

  const exportItems = useMemo<ExportItem[]>(() => {
    // The files are of the whole variant, whatever is selected or filtered.
    const [csv, tsv, json] = routeExportActions(phewasDataExportDefinitions({ dataset, snapshotId: release.snapshotId, releaseId: release.releaseId, variantId }));
    return [
      { label: "Results · CSV", onSelect: () => csv.onSelect() },
      { label: "Results · TSV", onSelect: () => tsv.onSelect() },
      { label: "Results · JSON + metadata", onSelect: () => json.onSelect() },
    ];
  }, [dataset, release.releaseId, release.snapshotId, variantId]);

  const singleCohort = view.ancestries.length === 1;

  if (view.n === 0) {
    return (
      <div className="app-container pt-7">
        <div role="status" className="mx-auto max-w-xl rounded-[6px] border border-[#e2e4e8] bg-white p-8 text-center">
          <p className="text-sm leading-normal text-foreground/80">
            {singleCohort
              ? "No phenotype has a result supplied for this variant."
              : `No phenotype has a result supplied for this variant in any ${datasetGroupNoun(dataset)}.`}
          </p>
          <p className="mt-2 text-xs leading-normal text-muted-foreground">This is missing evidence, not a negative finding.</p>
        </div>
      </div>
    );
  }

  return (
    <>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">{announcement}</div>
      <div aria-live="polite" aria-atomic="true" className="sr-only">{resultsStatus}</div>
      {/* The design gives every button the pointer (and a disabled one the not-allowed cursor); Tailwind's reset leaves the arrow. Selects keep theirs. */}
      <div ref={rootRef} className="app-container pt-7 [&_button]:cursor-pointer [&_button:disabled]:cursor-not-allowed">
        <div className="grid items-start gap-6 min-[1100px]:grid-cols-[minmax(0,1fr)_360px]">
          {/* While the sheet is up the page behind it is out of reach of the keyboard and of assistive technology, as it is of the pointer. */}
          <div className="grid min-w-0 gap-4" inert={sheetShown}>
            <section aria-labelledby="evidence-heading" className="min-w-0 rounded-[6px] border border-[#e2e4e8] bg-white">
              <EvidenceHeader
                verdict={verdict}
                exportItems={exportItems}
                singleCohort={singleCohort}
                conditionalMainEffect={view.sourceTests.includes("ADD-CONDTL")}
              />
              <SignificantHitsStrip
                view={view}
                selected={selected}
                onSelect={select}
                onShowAllSignificant={() => {
                  if (view.n >= TOOLBAR_MIN_PHENOTYPES) {
                    dispatch({ type: "filter", patch: { significantOnly: true } });
                  }
                  const behavior = preferredScrollBehavior();
                  toolbarRef.current?.scrollIntoView?.({
                    behavior,
                    block: "start",
                  });
                }}
              />
              {state.landscapeOpen ? (
                <LandscapePlot
                  view={landscapeView}
                  selected={selected}
                  activeCategory={state.filter.category}
                  onCategorySelect={(categoryName) =>
                    dispatch({
                      type: "filter",
                      patch: { category: state.filter.category === categoryName ? "" : categoryName },
                    })
                  }
                  groupPresets={groupPresets}
                  activeGroupPreset={activePreset?.id ?? "all"}
                  onGroupPresetChange={setGroupPresetId}
                  onSelect={select}
                  onActivate={openDetails}
                />
              ) : null}
              <div ref={toolbarRef}>
                <ResultsToolbar view={view} filter={state.filter} onFilterChange={(patch) => dispatch({ type: "filter", patch })} />
              </div>
              <FilterLine filter={state.filter} onClear={() => dispatch({ type: "clearFilters" })} />
              <ResultsTable
                view={view}
                selection={selected}
                filter={state.filter}
                page={page}
                onSelect={select}
                onSortAncestry={(ancestry) => dispatch({ type: "sortByAncestry", ancestry })}
                onSortChange={(sort) => dispatch({ type: "filter", patch: { sort } })}
              />
              <ResultsCards view={view} selection={selected} page={page} onSelect={select} />
              {page.total === 0 ? (
                <EmptyRows filtered={describeFilters(state.filter) !== null} onClear={() => dispatch({ type: "clearFilters" })} />
              ) : null}
              {page.total > PAGE_SIZES[0] ? (
                <ResultsPager
                  page={page}
                  pageSize={state.pageSize}
                  onPageChange={(next) => dispatch({ type: "page", page: next })}
                  onPageSizeChange={(size) => dispatch({ type: "pageSize", size })}
                />
              ) : null}
              <ResultsLegend
                landscapeOpen={state.landscapeOpen}
                onToggleLandscape={() => dispatch({ type: "toggleLandscape" })}
                singleCohort={singleCohort}
              />
            </section>
            <DataNotes open={state.notesOpen} onToggle={() => dispatch({ type: "toggleNotes" })} releaseId={release.releaseId} snapshotId={release.snapshotId} />
          </div>
          <Inspector
            view={view}
            selection={selection}
            open={sheetShown}
            closeRef={closeRef}
            onClose={() => dispatch({ type: "sheet", open: false })}
            onFind={find}
            visibleAncestries={visibleAncestries}
            onShowAllGroups={() => setGroupPresetId("all")}
          />
        </div>
      </div>

      {sheetShown ? (
        <div
          aria-hidden="true"
          onClick={() => dispatch({ type: "sheet", open: false })}
          className="fixed inset-0 z-[55] bg-[#141028]/45 min-[1100px]:hidden"
        />
      ) : null}
    </>
  );
}
