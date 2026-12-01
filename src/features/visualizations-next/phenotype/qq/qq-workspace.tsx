"use client";

import { memo, useCallback, useId, useMemo, useRef, useState } from "react";
import { useDataset } from "@/components/DatasetProvider";
import { ExportMenu, type ExportItem } from "@/features/variant-page/export-menu";
import type {
  CapabilityResult,
  SearchParamRecord,
} from "@/features/visualizations-next/contracts";
import { getCapabilityCopy } from "@/features/visualizations-next/capabilities";
import { CapabilityNotice } from "@/features/visualizations-next/components/capability-notice";
import {
  VisualizationLiveRegion,
  visualizationLiveState,
} from "@/features/visualizations-next/components/visualization-live-region";
import { createExportMetadata } from "@/features/visualizations-next/export-metadata";
import {
  phenotypeDataExportDefinitions,
  routeExportActions,
  vectorPngExportAction,
  vectorSvgExportAction,
} from "@/features/visualizations-next/export/toolbar-actions";
import { boundExportFilenameStem, exportFilenamePart } from "@/features/visualizations-next/export/filename";
import { QqChart, type QqOffRange } from "@/features/visualizations-next/phenotype/qq/qq-chart";
import { QqRankInspector } from "@/features/visualizations-next/phenotype/qq/qq-inspector";
import type {
  QqPlotPoint,
  QqProjection,
  QqTableRow,
  QqWorkspaceData,
} from "@/features/visualizations-next/phenotype/qq/contracts";
import { QqTable } from "@/features/visualizations-next/phenotype/qq/qq-table";
import {
  deriveQqRows,
  type QqRowFilter,
  type QqRowSort,
} from "@/features/visualizations-next/phenotype/qq/qq-rows";
import { MATERIAL_EXCESS_Q, displayExcess } from "@/features/visualizations-next/phenotype/qq/qq-series";
import { describeQqViewport, qqScale } from "@/features/visualizations-next/phenotype/qq/qq-viewport";
import { fullViewport } from "@/features/visualizations-next/plot-viewport";
import { GENOME_WIDE_Q, type Ancestry } from "@/lib/constants";
import { cn, preferredScrollBehavior } from "@/lib/utils";

/** `QqTable`'s initial page size seed; updated whenever the reader switches to 50. */
const INITIAL_TABLE_PAGE_SIZE = 25;

const MemoExportMenu = memo(ExportMenu);
const MemoQqTable = memo(QqTable);

export function QqWorkspace({
  result,
  ancestryLabel,
  searchParams = {},
}: {
  result: CapabilityResult<QqWorkspaceData>;
  ancestryLabel: string;
  /** The server's params. Read from here rather than `useSearchParams` so this
   *  needs no Suspense boundary; the router is used only to write. */
  searchParams?: SearchParamRecord;
}) {
  const headingId = useId();
  if (result.status !== "ready") {
    const copy = getCapabilityCopy(result.code);
    const liveState = visualizationLiveState(
      result.status === "error" ? "retryable-error" : result.status === "empty" ? "empty" : "unavailable",
      `${copy.title}. ${copy.description} Next action: ${copy.nextAction}`,
    );
    return (
      <section
        aria-labelledby={headingId}
        data-visualization-workspace="true"
        className="min-w-0 rounded-[6px] border border-[#e2e4e8] bg-white"
      >
        <div className="border-b border-[#e2e4e8] px-4 py-3.5">
          <h2 id={headingId} className="text-base font-bold leading-[1.3]">QQ plot</h2>
          <p className="mt-[3px] text-xs text-muted-foreground">
            {`Expected versus observed association for ${ancestryLabel}`}
          </p>
        </div>
        <div className="grid min-w-0 gap-3 p-4">
          <div className="viz-next">
            <CapabilityNotice issue={result} announce={false} />
          </div>
          <p className="m-0 text-xs leading-5 text-muted-foreground">
            The QQ workspace requires a validated series artifact.
          </p>
        </div>
        <VisualizationLiveRegion state={liveState} />
      </section>
    );
  }
  return (
    <ReadyQqWorkspace
      key={`${result.data.model.trait}|${result.data.model.ancestry}`}
      result={result}
      ancestryLabel={ancestryLabel}
      searchParams={searchParams}
    />
  );
}

function ReadyQqWorkspace({
  result,
  ancestryLabel,
  searchParams,
}: {
  result: Extract<CapabilityResult<QqWorkspaceData>, { status: "ready" }>;
  ancestryLabel: string;
  searchParams: SearchParamRecord;
}) {
  const model = result.data.model;
  const dataset = useDataset();
  const exportRootId = useId();
  const headingId = useId();
  const focusSelectedRef = useRef<(() => void) | null>(null);
  const tableSectionRef = useRef<HTMLElement | null>(null);

  /*
   * `?qqRank=` IS ENTRY-ONLY CLIENT STATE, mirroring `?focus=` in PhenotypeExplorer.
   */
  const requestedId = (() => {
    const raw = searchParams.qqRank;
    return typeof raw === "string" ? raw : Array.isArray(raw) ? raw[0] : undefined;
  })();
  const rowById = useMemo(() => {
    const map = new Map<string, QqTableRow>();
    for (const row of model.tableRows) map.set(row.id, row);
    return map;
  }, [model.tableRows]);
  const defaultId = useMemo(
    () => model.tableRows.find((row) => row.seriesId === model.series[0].id)?.id ?? model.tableRows[0].id,
    [model.tableRows, model.series],
  );
  const committedId = requestedId && rowById.has(requestedId) ? requestedId : defaultId;
  const [selection, setSelection] = useState<{ baseId: string; selectedId: string }>(() => ({
    baseId: committedId,
    selectedId: committedId,
  }));
  if (selection.baseId !== committedId) {
    setSelection({ baseId: committedId, selectedId: committedId });
  }
  const selectedId = selection.baseId === committedId ? selection.selectedId : committedId;

  const select = useCallback((id: string) => {
    setSelection((current) =>
      current.selectedId === id ? current : { ...current, selectedId: id },
    );
  }, []);

  /*
   * ONE SERIES ON SCREEN, DERIVED FROM THE SELECTION.
   * The chart, the table, the inspector and the export metadata all describe
   * the SAME series, and the selected rank already names it.
   */
  const [projection, setProjection] = useState<QqProjection>("quantile");
  const [tableFilter, setTableFilter] = useState<QqRowFilter>("all");
  const [tableSort, setTableSort] = useState<QqRowSort>("rank");
  const [hoveredRowId, setHoveredRowId] = useState<string | null>(null);
  const selectedSeriesId = rowById.get(selectedId)?.seriesId ?? model.series[0].id;
  const series = useMemo(
    () => model.series.find((candidate) => candidate.id === selectedSeriesId) ?? model.series[0],
    [model.series, selectedSeriesId],
  );
  const [tablePageSize, setTablePageSize] = useState<25 | 50>(INITIAL_TABLE_PAGE_SIZE);
  const [visibleWindow, setVisibleWindow] = useState(() =>
    describeQqViewport(
      model.frame,
      qqScale(model.frame, model.series[0], "quantile"),
      fullViewport(model.frame),
      "quantile",
    ));
  const [offRange, setOffRange] = useState<QqOffRange>({ above: 0, below: 0, left: 0, right: 0 });
  const handleOffRangeChange = useCallback((next: QqOffRange) => {
    setOffRange((current) =>
      current.above === next.above
      && current.below === next.below
      && current.left === next.left
      && current.right === next.right
        ? current
        : next,
    );
  }, []);
  const thresholdViewKey = `${series.id}|${projection}|${series.domain.x}|${series.domain.y}|${model.trait}|${model.ancestry}`;
  const fullThresholdDrawn = series.curve && (projection === "quantile"
    ? series.domain.y >= GENOME_WIDE_Q
    : Math.min(series.domain.x, GENOME_WIDE_Q - series.deviationDomain.low)
      > Math.max(0, GENOME_WIDE_Q - series.deviationDomain.high));
  const [thresholdState, setThresholdState] = useState<{ key: string; drawn: boolean }>(() => ({
    key: thresholdViewKey,
    drawn: fullThresholdDrawn,
  }));
  const thresholdDrawn = thresholdState.key === thresholdViewKey
    ? thresholdState.drawn
    : fullThresholdDrawn;
  const handleThresholdDrawnChange = useCallback(
    (drawn: boolean) => {
      setThresholdState((current) =>
        current.key === thresholdViewKey && current.drawn === drawn
          ? current
          : { key: thresholdViewKey, drawn },
      );
    },
    [thresholdViewKey],
  );

  const selectSeries = useCallback((id: string) => {
    const first = deriveQqRows(model.tableRows, { seriesId: id, filter: tableFilter, sort: tableSort })[0]
      ?? model.tableRows.find((row) => row.seriesId === id);
    if (first) select(first.id);
  }, [model.tableRows, tableFilter, tableSort, select]);

  const visibleRows = useMemo(
    () => deriveQqRows(model.tableRows, {
      seriesId: series.id,
      filter: tableFilter,
      sort: tableSort,
    }),
    [model.tableRows, series.id, tableFilter, tableSort],
  );
  const seriesRowCount = useMemo(
    () => model.tableRows.filter((row) => row.seriesId === series.id).length,
    [model.tableRows, series.id],
  );
  const selectedIndex = useMemo(
    () => visibleRows.findIndex((row) => row.id === selectedId),
    [visibleRows, selectedId],
  );
  const selectedRow =
    (selectedIndex >= 0 ? visibleRows[selectedIndex] : undefined)
    ?? rowById.get(selectedId)
    ?? visibleRows[0]
    ?? model.tableRows[0];
  const resolvedSelectedId = selectedRow.id;
  const resolvedSelectedIndex = selectedRow.id === selectedId
    ? selectedIndex
    : visibleRows.findIndex((row) => row.id === resolvedSelectedId);
  const selectionHidden = resolvedSelectedIndex < 0;

  const selectRow = useCallback((row: QqTableRow) => select(row.id), [select]);
  const selectPoint = useCallback((point: QqPlotPoint) => select(point.id), [select]);

  const selectionPage = resolvedSelectedIndex < 0 ? 1 : Math.floor(resolvedSelectedIndex / tablePageSize) + 1;
  const [tableState, setTableState] = useState({ page: selectionPage, selectionId: resolvedSelectedId });
  if (tableState.selectionId !== resolvedSelectedId) {
    setTableState({ page: selectionPage, selectionId: resolvedSelectedId });
  }
  const tablePage = tableState.selectionId === resolvedSelectedId ? tableState.page : selectionPage;
  const handleFilterChange = useCallback((nextFilter: QqRowFilter) => {
    setTableFilter(nextFilter);
    setTableState({ page: 1, selectionId: resolvedSelectedId });
  }, [resolvedSelectedId]);
  const handleSortChange = useCallback((nextSort: QqRowSort) => {
    setTableSort(nextSort);
    setTableState({ page: 1, selectionId: resolvedSelectedId });
  }, [resolvedSelectedId]);
  const handlePageChange = useCallback(
    (page: number) => setTableState({ page, selectionId: resolvedSelectedId }),
    [resolvedSelectedId],
  );
  const handleRowHover = useCallback((row: QqTableRow | null) => {
    const next = row?.id ?? null;
    setHoveredRowId((current) => (current === next ? current : next));
  }, []);

  const stepSelection = useCallback(
    (delta: -1 | 1) => {
      const next = visibleRows[resolvedSelectedIndex + delta];
      if (next) select(next.id);
    },
    [visibleRows, resolvedSelectedIndex, select],
  );

  const handleCentrePlot = useCallback(() => {
    focusSelectedRef.current?.();
  }, []);

  const handleLocateInTable = useCallback(() => {
    setTableState({ page: selectionPage, selectionId: resolvedSelectedId });
    const section = tableSectionRef.current;
    if (!section) return;
    const behavior = preferredScrollBehavior();
    const row = section.querySelector<HTMLElement>('tr[data-state="selected"]') ?? section;
    row.scrollIntoView?.({ block: "nearest", behavior });
    row.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  }, [selectionPage, resolvedSelectedId]);

  const selectedSummary = `Selected ${selectedRow.seriesLabel} rank ${selectedRow.rank.toLocaleString("en-US")}, observed −log10(p) ${selectedRow.observedQ.toFixed(4)}, ${
    displayExcess(selectedRow.bandExcess) === 0
      ? "inside its own 95% interval"
      : `${Math.abs(selectedRow.bandExcess).toFixed(4)} ${selectedRow.bandExcess > 0 ? "over" : "under"} its own 95% interval`
  }.`;

  const exportItems = useMemo<ExportItem[]>(() => {
    const imageMetadata = (format: "png" | "svg") => createExportMetadata({
      format,
      releaseId: result.metadata.provenance.releaseId,
      normalizedState: { trait: model.trait, ancestry: model.ancestry, focus: resolvedSelectedId },
      visualization: result.metadata,
      content: {
        scope: "displayed_subset",
        rowCount: series.points.length,
        truncated: false,
        parts: [{ name: "drawn_series_ranks", scope: "displayed_subset", rowCount: series.points.length }],
      },
      scientificParameters: {
        confidence: model.parameters.confidence,
        algorithmVersion: model.parameters.algorithmVersion,
        overallCount: model.parameters.overallCount,
        strata: series.kind === "stratum"
          ? [{
              ...model.parameters.strata[model.series.indexOf(series) - 1],
              label: series.label,
              color: series.color,
              drawn: true,
            }]
          : [],
        lambda: { ...model.parameters.lambda },
        visibleWindow,
        projection,
        selectedSeries: {
          id: series.id,
          label: series.label,
          kind: series.kind,
          count: series.count,
          color: series.color,
          drawnRanks: series.stats.drawnRanks,
          curve: series.curve,
        },
        thresholdDrawn,
        tableFilter,
        tableSort,
        tableRowCount: visibleRows.length,
        materialExcessThreshold: MATERIAL_EXCESS_Q,
        materialAbove: series.stats.aboveMaterial,
        materialBelow: series.stats.belowMaterial,
        offRange: { ...offRange },
        perSeriesNullVerified: model.perSeriesNullVerified,
        displayedRankCount: model.displayedRankCount,
        selection: { id: resolvedSelectedId, rowKind: "qq-rank" },
        suppliedRankRule: result.metadata.aggregation.retainedPointRule,
      },
      render: { width: model.frame.width, height: model.frame.height, scale: format === "png" ? 2 : 1, devicePixelRatio: 1 },
    });
    const baseStem = `${exportFilenamePart(model.trait)}-${exportFilenamePart(model.ancestry)}-qq-${exportFilenamePart(series.id)}-${projection}`;
    const pngFilename = `${boundExportFilenameStem(`${baseStem}-2x`)}.png`;
    const svgFilename = `${boundExportFilenameStem(baseStem)}.svg`;
    const actions = [
      vectorPngExportAction({
        label: "Chart PNG (2×)", rootId: exportRootId,
        metadata: imageMetadata("png"), filename: pngFilename, scale: 2,
      }),
      vectorSvgExportAction({
        label: "Chart SVG", rootId: exportRootId,
        metadata: imageMetadata("svg"), filename: svgFilename,
      }),
      ...routeExportActions(phenotypeDataExportDefinitions({
        dataset,
        snapshotId: result.metadata.provenance.snapshotId,
        family: "qq", releaseId: result.metadata.provenance.releaseId,
        trait: model.trait, ancestry: model.ancestry as Ancestry,
      })),
    ];
    return actions.map((action) => ({
      label: action.label,
      onSelect: () => action.onSelect(),
    }));
  }, [
    dataset,
    exportRootId,
    model,
    offRange,
    projection,
    resolvedSelectedId,
    result.metadata,
    series,
    tableFilter,
    tableSort,
    thresholdDrawn,
    visibleRows.length,
    visibleWindow,
  ]);

  const liveState = useMemo(
    () => visualizationLiveState("selection", selectedSummary),
    [selectedSummary],
  );

  return (
    <div className="min-w-0" data-visualization-workspace="true">
      <div className="grid items-start gap-6 min-[1100px]:grid-cols-[minmax(0,1fr)_352px]">
        <div className="grid min-w-0 gap-6">
          <section
            aria-labelledby={headingId}
            className="min-w-0 rounded-[6px] border border-[#e2e4e8] bg-white"
          >
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 rounded-t-[5px] border-b border-[#e2e4e8] px-4 py-3.5">
              <div className="min-w-0">
                <h2 id={headingId} className="text-base font-bold leading-[1.3]">QQ plot</h2>
                <p className="mt-[3px] text-xs text-muted-foreground">
                  {`${ancestryLabel} · ${series.count.toLocaleString("en-US")} variants · ${series.stats.drawnRanks.toLocaleString("en-US")} sampled ranks`}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                {model.lambda.value !== null ? (
                  <div className="flex items-center gap-1.5">
                    {series.kind === "stratum" ? (
                      <span className="text-[11px] font-medium text-[#3f2c75]">
                        Overall cohort
                      </span>
                    ) : null}
                    <dl className="m-0 inline-flex items-baseline gap-1 rounded-[6px] border border-[#584199]/30 bg-[#584199]/[.08] px-2.5 py-1 font-mono text-xs tabular-nums text-[#3f2c75]">
                      <dt className="text-[11px] font-medium">λ<sub>GC</sub></dt>
                      <dd className={cn("m-0 font-semibold")}>
                        {model.lambda.value.toFixed(3)}
                      </dd>
                    </dl>
                  </div>
                ) : null}
                <MemoExportMenu
                  label="Export QQ"
                  items={exportItems}
                  note="Downloads the displayed QQ chart or the full supplied QQ artifact."
                />
              </div>
            </div>

            <div id={exportRootId}>
              <QqChart
                model={model}
                trait={model.trait}
                ancestryLabel={ancestryLabel}
                seriesId={series.id}
                projection={projection}
                selectedId={resolvedSelectedId}
                highlightedId={hoveredRowId}
                onSelect={selectPoint}
                onSeriesChange={selectSeries}
                onProjectionChange={setProjection}
                onViewportChange={setVisibleWindow}
                onOffRangeChange={handleOffRangeChange}
                onThresholdDrawnChange={handleThresholdDrawnChange}
                focusSelectedRef={focusSelectedRef}
              />
            </div>

            <details className="rounded-b-[5px] border-t border-[#eceef2] bg-[#fafbff] px-4 py-2 text-xs text-muted-foreground">
              <summary className="cursor-pointer select-none py-0.5 font-medium text-[#4b5563] hover:text-[#584199]">
                Methods &amp; sampling notes
              </summary>
              <p className="m-0 pb-1.5 pt-2 leading-[1.55] text-muted-foreground">
                {model.lambda.summary}{" "}
                {model.parameters.lambda.medianAutosomalPValue === null ? null : (
                  <>
                    Median autosomal p-value {model.parameters.lambda.medianAutosomalPValue.toFixed(4)}, which is what λ<sub>GC</sub> is computed from.{" "}
                  </>
                )}
                Frequency strata use folded AF, min(AF, 1 − AF). Each series is ranked against its own record count, with its own expected quantiles and its own {(model.confidence * 100).toFixed(0)}% interval, so exactly one is drawn at a time. {series.stats.drawnRanks.toLocaleString("en-US")} of {series.count.toLocaleString("en-US")} ranks are drawn, log-sampled, so the density of marks is not the density of results. The expected and observed axes are scaled independently, so the identity line is not a 45° diagonal. {model.lambda.qualification} The CSV export is the full artifact, not the filtered table.
              </p>
            </details>
          </section>

          <MemoQqTable
            rows={visibleRows}
            seriesLabel={series.label}
            totalRows={seriesRowCount}
            filter={tableFilter}
            onFilterChange={handleFilterChange}
            sort={tableSort}
            onSortChange={handleSortChange}
            selectedId={resolvedSelectedId}
            selectionHidden={selectionHidden}
            onSelect={selectRow}
            page={tablePage}
            onPageChange={handlePageChange}
            onPageSizeChange={setTablePageSize}
            onRowHover={handleRowHover}
            sectionRef={tableSectionRef}
          />
        </div>

        <QqRankInspector
          row={selectedRow}
          series={series}
          model={model}
          position={resolvedSelectedIndex}
          total={visibleRows.length}
          onStep={stepSelection}
          onCentrePlot={handleCentrePlot}
          onLocateInTable={handleLocateInTable}
        />
      </div>

      <VisualizationLiveRegion state={liveState} />
    </div>
  );
}
