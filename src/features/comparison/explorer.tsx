"use client";
import { useEffect, useId, useState } from "react";
import { useDataset } from "@/components/DatasetProvider";
import { useDatasetFetch } from "@/lib/dataset-client";
import { useDatasetRouter } from "@/lib/dataset-router";
import { scopeDatasetHref } from "@/lib/datasets";
import { CopyCurrentView } from "@/features/sharing/copy-current-view";
import { sourceChangedNotice, INVALID_VIEW_NOTICE, sharedVariant } from "@/features/sharing/view-state";
import { RegionalPlot } from "@/features/regional-page/regional-plot";
import { RegionLegend } from "@/features/regional-page/region-legend";
import { useRegionContext, useRegionLd, FETCH_DEBOUNCE_MS } from "@/features/regional-page/use-region-data";
import { LD_POPULATIONS, ROW_P, variantIdOf, type LdPopulation, type RegionContext, type RegionWindow } from "@/features/regional-page/contracts";
import { geneRegionHref } from "@/features/regional-page/links";
import { variantHref } from "@/features/phenotype-page/links";
import { qOf } from "@/features/phenotype-page/locus";
import { leadIndex, rowKeyOfVariantId } from "@/features/regional-page/model";
import { panWindow, zoomWindow, formatWindowMb, sameWindow, flankWindow } from "@/lib/genomics/region-window";
import { ExportMenu } from "@/features/variant-page/export-menu";
import { routeExportActions } from "@/features/visualizations-next/export/toolbar-actions";
import { cn, focusRing } from "@/lib/utils";
import type { ComparisonPanel, ComparisonResult } from "./contracts";
import { comparisonApiHref, comparisonExportFilename, comparisonParams, comparisonViewHref, type ComparisonView } from "./state";
import { ComparisonTable } from "./table";
import { MiamiPlot } from "./miami-plot";

export function ComparisonExplorer({ initial, initialView, expectedSnapshot, invalidView }: { initial: ComparisonResult; initialView: ComparisonView; expectedSnapshot: string | null; invalidView: boolean }) {
  const dataset = useDataset(), fetchImpl = useDatasetFetch(), router = useDatasetRouter();
  const rootId = useId();
  const [view, setView] = useState(initial.query.window);
  const [settings, setSettings] = useState(initialView);
  const query = { ...initial.query, window: view };
  const requestedHref = comparisonApiHref(dataset, query);
  const [shown, setShown] = useState({ href: comparisonApiHref(dataset, initial.query), result: initial });
  const [failure, setFailure] = useState<{ message: string; retryable: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (requestedHref === shown.href) return;
    const controller = new AbortController();
    const timer = setTimeout(() => { void (async () => {
      try {
        const response = await fetchImpl(requestedHref, { credentials: "same-origin", signal: controller.signal });
        if (response.status === 401 || response.status === 403) {
          if (!controller.signal.aborted) {
            setFailure({ message: "Your session expired. Sign in again to continue comparing.", retryable: false });
          }
          return;
        }
        if (!response.ok) throw new Error("The comparison could not be loaded.");
        const body = await response.json() as ComparisonResult;
        if (comparisonApiHref(dataset, body.query) !== requestedHref || body.datasetId !== dataset.id || body.genomeBuild !== dataset.genomeBuild) throw new Error("The comparison result did not match this request.");
        if (controller.signal.aborted) return;
        setShown({ href: requestedHref, result: body }); setFailure(null);
      } catch (error) {
        if (!controller.signal.aborted) {
          setFailure({ message: error instanceof Error ? error.message : "The comparison could not be loaded.", retryable: true });
        }
      }
    })(); }, FETCH_DEBOUNCE_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [requestedHref, shown.href, fetchImpl, dataset, attempt]);
  const failed = failure !== null && requestedHref !== shown.href;
  const loading = requestedHref !== shown.href && !failed;
  const current = requestedHref === shown.href ? shown.result : null;
  const move = (window: RegionWindow) => { setFailure(null); setView(window); setSettings((state) => ({ ...state, page: 1 })); };
  const selectedRow = current?.rows.find((row) => row.id === settings.selected);
  const selectedUnsupportedRegion = selectedRow?.chrom === "MT";
  const openRegion = () => { if (!selectedRow || selectedRow.chrom === "MT") return; router.push(comparisonViewHref(dataset, { ...initial.query, mode: "region", window: flankWindow(selectedRow.chrom, selectedRow.pos, initial.genomeBuild) }, { ...settings, selected: selectedRow.id, reference: sharedVariant(settings.reference, selectedRow.chrom), page: 1 })); };
  const changed = sourceChangedNotice(expectedSnapshot, sameWindowOrNull(initial.query.window, view) ? current?.snapshot.snapshotId : null);
  const exports = current ? routeExportActions((["csv", "tsv", "json"] as const).map((format) => { const params = comparisonParams(current.query); params.set("snapshot", current.snapshot.snapshotId); params.set("format", format); return { label: `Joined supplied rows · ${format.toUpperCase()}`, href: `${scopeDatasetHref(dataset, "/api/comparison/export")}?${params}`, filename: comparisonExportFilename(current.query.trait, current.query.mode, format) }; })) : [];
  const panLeftTarget = view ? panWindow(view, -.25, initial.genomeBuild) : null;
  const panRightTarget = view ? panWindow(view, .25, initial.genomeBuild) : null;
  const zoomInTarget = view ? zoomWindow(view, .5, initial.genomeBuild) : null;
  const zoomOutTarget = view ? zoomWindow(view, 2, initial.genomeBuild) : null;
  const canPanLeft = view !== null && panLeftTarget !== null && !sameWindow(panLeftTarget, view);
  const canPanRight = view !== null && panRightTarget !== null && !sameWindow(panRightTarget, view);
  const canZoomIn = view !== null && zoomInTarget !== null && !sameWindow(zoomInTarget, view);
  const canZoomOut = view !== null && zoomOutTarget !== null && !sameWindow(zoomOutTarget, view);
  return <div className="grid min-w-0 gap-5">
    <div data-visualization-export-live-region="true" role="status" aria-live="polite" aria-atomic="true" className="sr-only" />
    <div className="flex flex-wrap items-start justify-between gap-3"><CopyCurrentView buildHref={() => { if (!current) throw new Error("Comparison evidence is still loading"); return comparisonViewHref(dataset, query, settings, current.snapshot.snapshotId); }} />{exports.length ? <ExportMenu items={exports.filter((action) => current?.rows.length || action.label.endsWith("JSON"))} label="Download comparison" note="Joined supplied rows with both series identities. The JSON file includes the two source scopes, snapshots and supplied summary ranges." /> : null}</div>
    {invalidView ? <p role="status" className="rounded border bg-muted p-3 text-sm">{INVALID_VIEW_NOTICE}</p> : null}
    {changed ? <p role="status" className="rounded border bg-muted p-3 text-sm">{changed}</p> : null}
    <p className="text-sm text-muted-foreground">Ancestry and sex groups can overlap and are not independent replications. Different significance calls do not establish an effect difference. All estimates are the source’s main additive effects; ADD-CONDTL is conditional on an interaction model.</p>
    {view ? <div role="group" className="flex flex-wrap items-center gap-3 rounded border border-[#e2e4e8] bg-white p-3" aria-label="Shared region controls"><button type="button" className={cn("min-h-11 rounded border border-[#e2e4e8] bg-white px-3 hover:bg-muted disabled:opacity-40", focusRing)} disabled={!canPanLeft} onClick={() => { if (panLeftTarget) move(panLeftTarget); }}>Pan left</button><button type="button" className={cn("min-h-11 rounded border border-[#e2e4e8] bg-white px-3 hover:bg-muted disabled:opacity-40", focusRing)} disabled={!canZoomIn} onClick={() => { if (zoomInTarget) move(zoomInTarget); }}>Zoom in</button><button type="button" className={cn("min-h-11 rounded border border-[#e2e4e8] bg-white px-3 hover:bg-muted disabled:opacity-40", focusRing)} disabled={!canZoomOut} onClick={() => { if (zoomOutTarget) move(zoomOutTarget); }}>Zoom out</button><button type="button" className={cn("min-h-11 rounded border border-[#e2e4e8] bg-white px-3 hover:bg-muted disabled:opacity-40", focusRing)} disabled={!canPanRight} onClick={() => { if (panRightTarget) move(panRightTarget); }}>Pan right</button><span className="font-mono text-sm">{formatWindowMb(view)} · {initial.genomeBuild}</span><button type="button" className={cn("min-h-11 rounded border border-[#e2e4e8] bg-white px-3 hover:bg-muted disabled:opacity-40", focusRing)} disabled={!settings.selected} onClick={() => setSettings((state) => ({ ...state, reference: state.selected }))}>Use selected variant as LD reference</button></div> : <p className="text-xs text-muted-foreground">Common chromosome positions and matched mirrored −log₁₀(p) axes. Zero p-values are shown at the representable floor (323). Faint ranges retain the source summary; their counts are unknown.</p>}
    {failure ? <p role="alert" className="rounded border border-[#e2e4e8] bg-caution-soft p-3 text-sm">{failure.message}{failure.retryable ? <>{" "}<button type="button" className={cn("rounded underline", focusRing)} onClick={() => { setFailure(null); setAttempt((value) => value + 1); }}>Try again</button></> : null}</p> : null}
    {!current ? <p role="status">{failed ? "Comparison unavailable for this window." : "Loading both groups for this window…"}</p> : null}
    {view ? <RegionalPair result={shown.result} view={view} loading={loading} rowsFailed={failed} settings={settings} onSettings={setSettings} onView={move} /> : current ? <section className="overflow-hidden rounded border border-[#e2e4e8] bg-white"><div className="grid gap-3 p-4 sm:grid-cols-2">{current.panels.map((panel) => <PanelIdentity key={panel.group} panel={panel} />)}</div><MiamiPlot result={current} selected={settings.selected} onSelect={(selected) => setSettings((state) => ({ ...state, selected }))} onOpen={openRegion} rootId={rootId} />{selectedRow ? <div className="flex flex-wrap items-center gap-3 p-4 text-sm"><span className="break-all font-mono">Selected: {selectedRow.id}</span><button type="button" className={cn("min-h-11 rounded border border-[#e2e4e8] bg-white px-3 font-semibold hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40", focusRing)} disabled={selectedUnsupportedRegion} onClick={openRegion}>Open paired regional view</button>{selectedUnsupportedRegion ? <span className="text-xs text-muted-foreground">Paired regional views cover nuclear chromosomes 1-22, X, and Y only.</span> : null}</div> : null}</section> : null}
    {current ? <ComparisonTable result={current} selected={settings.selected} onSelect={(selected) => setSettings((state) => ({ ...state, selected }))} page={settings.page} onPage={(page) => setSettings((state) => ({ ...state, page }))} order={settings.order} onOrder={(order) => setSettings((state) => ({ ...state, order, page: 1 }))} /> : null}
    {current ? <p className="break-all text-xs text-muted-foreground">Comparison snapshot: {current.snapshot.snapshotId}. Coverage: {current.coverage.replaceAll("_", " ")}. {dataset.name} · {current.genomeBuild}.</p> : null}
  </div>;
}
const sameWindowOrNull = (a: RegionWindow | null, b: RegionWindow | null) => a === null || b === null ? a === b : sameWindow(a, b);
function PanelIdentity({ panel }: { panel: ComparisonPanel }) { return <div><h2 className="font-bold">{panel.label}</h2><p className="mt-1 text-xs text-muted-foreground">Main additive effect · {panel.identity.sourceTests.join(", ") || "source test not supplied"}</p>{panel.status === "unavailable" ? <p role="status" data-error-code={panel.code} className="mt-2 text-sm text-[#7a4a06]">This requested group is unavailable.</p> : <p className="mt-1 break-all text-xs text-muted-foreground">{panel.scope.replaceAll("_", " ")} · {panel.snapshot.snapshotId}</p>}</div>; }
function RegionalPair({ result, view, loading, rowsFailed, settings, onSettings, onView }: { result: ComparisonResult; view: RegionWindow; loading: boolean; rowsFailed: boolean; settings: ComparisonView; onSettings: React.Dispatch<React.SetStateAction<ComparisonView>>; onView: (view: RegionWindow) => void }) {
  const dataset = useDataset(), fetchImpl = useDatasetFetch();
  const context = useRegionContext(view, result.genomeBuild, { fetchImpl, scopeKey: dataset.id });
  let qMax = 10;
  for (const panel of result.panels) if (panel.status !== "unavailable") for (const row of panel.region?.rows ?? []) qMax = Math.max(qMax, qOf(row[ROW_P]));
  return <div className="grid gap-5" aria-busy={loading}>{result.panels.map((panel, side) => <RegionalPanel key={panel.group} panel={panel} result={result} view={view} loading={loading} rowsFailed={rowsFailed} context={context.context} contextFailed={context.failed} qMax={qMax} selected={settings.selected} reference={settings.reference} population={settings.populations[side]} onPopulation={(population) => onSettings((state) => ({ ...state, populations: side === 0 ? [population, state.populations[1]] : [state.populations[0], population] }))} onSelect={(selected) => onSettings((state) => ({ ...state, selected }))} onReference={(reference) => onSettings((state) => ({ ...state, reference }))} onView={onView} />)}</div>;
}
function RegionalPanel({ panel, result, view, loading, rowsFailed, context, contextFailed, qMax, selected, reference, population, onPopulation, onSelect, onReference, onView }: { panel: ComparisonPanel; result: ComparisonResult; view: RegionWindow; loading: boolean; rowsFailed: boolean; context: RegionContext | null; contextFailed: boolean; qMax: number; selected: string | null; reference: string | null; population: LdPopulation; onPopulation: (pop: LdPopulation) => void; onSelect: (id: string | null) => void; onReference: (id: string) => void; onView: (view: RegionWindow) => void }) {
  const dataset = useDataset(), fetchImpl = useDatasetFetch(), router = useDatasetRouter(), rootId = useId();
  const ld = useRegionLd({ trait: result.query.trait, ancestry: panel.group, window: panel.status === "unavailable" || !reference || loading || rowsFailed ? null : view, referenceId: reference, pop: population, fetchImpl, scopeKey: dataset.id });
  const rows = panel.status === "unavailable" ? [] : panel.region?.rows ?? [];
  const lead = leadIndex(rows);
  return <section className="overflow-hidden rounded border border-[#e2e4e8] bg-white"><div className="flex flex-wrap justify-between gap-3 p-4"><PanelIdentity panel={panel} /><label className="text-sm">LD population for {panel.label} <select aria-label={`LD population for ${panel.label}`} value={population} onChange={(event) => onPopulation(event.target.value as LdPopulation)} className={cn("min-h-11 rounded border border-[#e2e4e8] bg-white px-2", focusRing)}>{LD_POPULATIONS.map((pop) => <option key={pop}>{pop}</option>)}</select></label></div>{panel.status === "unavailable" ? null : <><RegionLegend referenceLabel={reference} pop={population} status={ld.status} offscreen={ld.offscreen} showKey onUseLead={lead >= 0 ? () => onReference(variantIdOf(view.chrom, rows[lead])) : null} onRetry={ld.retry} /><RegionalPlot genomeBuild={result.genomeBuild} rows={rows} chrom={view.chrom} view={view} dataWindow={panel.region!.window} context={context} contextFailed={contextFailed} ld={ld.status.state === "ready" ? ld.ld : null} referenceKey={rowKeyOfVariantId(reference, view.chrom)} genesFilter="coding" labelCatalog={false} selectedKey={rowKeyOfVariantId(selected, view.chrom)} highlightGene={null} qCeiling={qMax} title={`${result.traitLabel} · ${panel.label}`} ariaLabel={`Regional comparison for ${panel.label}. Pan and zoom are shared across both groups.`} loading={loading} rowsFailed={rowsFailed} exportRootId={rootId} onViewChange={onView} onSelect={(index) => onSelect(index === null ? null : variantIdOf(view.chrom, rows[index]))} onOpenVariant={(index) => router.push(variantHref(variantIdOf(view.chrom, rows[index]), result.query.trait))} onOpenGene={(name) => router.push(geneRegionHref(name, { trait: result.query.trait, ancestry: panel.group }))} /></>}</section>;
}
