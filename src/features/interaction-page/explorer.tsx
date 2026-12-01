"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from "lucide-react";
import PValue from "@/components/PValue";
import { Inspector } from "@/features/phenotype-page/inspector";
import { LocusPlot, type StepAction } from "@/features/phenotype-page/locus-plot";
import { locusLabel } from "@/features/phenotype-page/locus";
import { pageOf } from "@/features/regional-page/model";
import { SELECTED_ROW } from "@/features/variant-page/controls";
import { ExportMenu } from "@/features/variant-page/export-menu";
import { formatBeta, formatFreq, formatSe } from "@/features/variant-page/format";
import { createExportDownloadClient, type ExportDownloadClient } from "@/features/visualizations-next/export/download-client";
import { cn, focusRing, preferredScrollBehavior } from "@/lib/utils";
import { interactionSummaryExportFilename, type InteractionPageData } from "./contracts";
import { interactionPresentation } from "./model";
import { useInspectorSheet } from "@/features/phenotype-page/use-inspector-sheet";

const missing = "Not supplied";
const noLayout = () => {};
const control = "min-h-11 rounded-[6px] border border-[#e2e4e8] bg-white px-3 text-[13px] sm:min-h-[38px]";
const selectedLocusButton = (root: HTMLElement | null) => root?.querySelector<HTMLElement>('button[aria-pressed="true"]') ?? null;
const compareDeterministic = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The ordinary chart and inspector shell, with an explicit interaction model. */
export function InteractionExplorer({ data }: { data: InteractionPageData }) {
  const { loci, sourceById, model } = useMemo(() => interactionPresentation(data), [data]);
  const lociById = useMemo(() => new Map(loci.map((locus) => [locus.id, locus])), [loci]);
  const plotId = useId();
  const tableRef = useRef<HTMLElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const skipRestoreFocusRef = useRef(false);
  const downloader = useRef<ExportDownloadClient | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("p");
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(loci[0]?.id ?? null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [locateToken, setLocateToken] = useState(0);
  const [exportMessage, setExportMessage] = useState("");
  const [selectionMessage, setSelectionMessage] = useState("");
  const selected = selectedId ? lociById.get(selectedId) ?? null : null;
  const selectedSource = selectedId ? sourceById.get(selectedId) : undefined;
  const closeSheet = useCallback(() => setSheetOpen(false), []);
  const { desktop, sheetShown } = useInspectorSheet({ open: sheetOpen, close: closeSheet, rootRef, closeRef, openerRef, selectedControl: selectedLocusButton, skipRestoreFocusRef });

  // Built once per result, not on every keystroke or comparison.
  const searchText = useMemo(() => loci.map((locus) => `${locus.id} ${locus.rsids.join(" ")} ${locus.genes.join(" ")}`.toLowerCase()), [loci]);
  const bandIndex = useMemo(() => new Map(model.bands.map((band, index) => [band.chrom, index])), [model.bands]);
  const ordered = useMemo(() => {
    const text = query.trim().toLowerCase();
    return loci.filter((_, index) => !text || searchText[index].includes(text)).sort((a, b) => {
      if (sort === "position") return (bandIndex.get(a.chrom) ?? -1) - (bandIndex.get(b.chrom) ?? -1) || a.pos - b.pos || compareDeterministic(a.id, b.id);
      if (sort === "gene") return compareDeterministic(a.genes[0] ?? "\uffff", b.genes[0] ?? "\uffff") || a.p - b.p || compareDeterministic(a.id, b.id);
      return a.p - b.p || compareDeterministic(a.id, b.id);
    });
  }, [loci, searchText, query, sort, bandIndex]);
  const { rows: visible, page: currentPage, pages: totalPages } = pageOf(ordered, page, pageSize);
  const position = ordered.findIndex((locus) => locus.id === selectedId);

  useEffect(() => () => downloader.current?.cancel(), []);

  useEffect(() => {
    if (locateToken === 0) return;
    const behavior = preferredScrollBehavior();
    const locatedButton = tableRef.current?.querySelector<HTMLElement>('button[aria-pressed="true"]') ?? null;
    if (locatedButton) {
      locatedButton.focus({ preventScroll: true });
    }
    const scrollTarget = locatedButton && locatedButton.getClientRects().length > 0 ? locatedButton : tableRef.current;
    scrollTarget?.scrollIntoView?.({ behavior, block: "start" });
  }, [locateToken]);

  const select = useCallback((id: string, open = false, opener?: HTMLElement) => {
    const locus = lociById.get(id);
    if (!locus) return;
    setSelectedId(id);
    setSelectionMessage(`Selected interaction variant ${locusLabel(locus)}, interaction p ${locus.atFloor ? "at or below the numeric floor" : locus.p.toExponential(2)}.`);
    if (open && !desktop) {
      openerRef.current = opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      setSheetOpen(true);
    }
  }, [lociById, desktop]);
  const stepPlot = (action: StepAction) => {
    const current = loci.findIndex((locus) => locus.id === selectedId);
    const index = action === "first" ? 0 : action === "last" ? loci.length - 1 : Math.max(0, Math.min(loci.length - 1, current + (action === "previous" ? -1 : 1)));
    if (loci[index]) select(loci[index].id);
  };
  const locate = () => {
    if (position >= 0) setPage(Math.floor(position / pageSize) + 1);
    else {
      setQuery(""); setSort("p");
      setPage(Math.floor(Math.max(0, loci.findIndex((locus) => locus.id === selectedId)) / pageSize) + 1);
    }
    if (sheetShown) {
      skipRestoreFocusRef.current = true;
      openerRef.current = null;
    }
    setSheetOpen(false);
    setLocateToken((token) => token + 1);
  };
  const url = `/api/datasets/${encodeURIComponent(data.datasetId)}/interactions/${encodeURIComponent(data.trait)}/export?${new URLSearchParams({ term: data.interaction, group: data.group, snapshot: data.snapshotId })}`;
  const exportFilename = interactionSummaryExportFilename(data);
  const exportItems = [{ label: "Supplied interaction summary · JSON", onSelect: () => {
    downloader.current ??= createExportDownloadClient({ announcer: setExportMessage });
    void downloader.current.download({ url, filename: exportFilename }).catch(() => {});
  } }];
  const exportNote = "Source-reported variants and position ranges, with model and snapshot provenance. This is a partial summary; a complete interaction GWAS file is not supplied.";
  return <div ref={rootRef}>
    <div role="status" aria-live="polite" className="sr-only">{selectionMessage}</div>
    {exportMessage ? <p role="status" className="mb-4 rounded-[6px] border border-[#e2e4e8] bg-white px-4 py-3 text-sm">{exportMessage}</p> : null}
    <div className="grid items-start gap-6 min-[1100px]:grid-cols-[minmax(0,1fr)_352px]">
      <div className="grid min-w-0 gap-8" inert={sheetShown}>
        <section aria-labelledby={`${plotId}-title`} className="min-w-0 overflow-hidden rounded-[6px] border border-[#e2e4e8] bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e2e4e8] px-4 py-3.5">
            <div><h2 id={`${plotId}-title`} className="text-[17px] font-bold">Manhattan plot</h2><p className="mt-1 text-xs text-muted-foreground">Genotype × {data.interaction} · {data.groupLabel}</p></div>
            <ExportMenu items={exportItems} note={exportNote} />
          </div>
          <div className="p-3 sm:p-4">
            <LocusPlot model={model} title={`Genotype × ${data.interaction} interaction p-values`} selectedId={selectedId} lookup={(id) => lociById.get(id)} exportRootId={plotId}
              ariaLabel={`Interaction Manhattan plot for ${data.label}, genotype by ${data.interaction}, ${data.groupLabel}`} interaction
              onSelect={(point, opener) => select(point.variantId, true, opener)} onStep={stepPlot} onActivate={(opener) => { if (selectedId) select(selectedId, true, opener); }} onLayout={noLayout} />
          </div>
          <div className="border-t border-[#e2e4e8] bg-[#fafbfc] px-4 py-3 text-[11px] leading-5 text-muted-foreground">
            <p>{loci.length.toLocaleString("en-US")} individually reported {loci.length === 1 ? "variant" : "variants"} · {data.ranges.length.toLocaleString("en-US")} source position {data.ranges.length === 1 ? "bin" : "bins"} · {data.genomeBuild}</p>
            <p>Faint marks are supplied position ranges with unknown variant counts. Dashed lines at p = 5 × 10⁻⁸ and 10⁻⁶ are conventional reference guides; the source does not supply an interaction multiplicity correction.</p>
            <p>Choose a point to inspect it. Arrow keys step through every reported variant, strongest first; Enter opens its details.</p>
            {model.axisBreak.active ? <p>{model.axisBreak.label}</p> : null}
            {loci.some((locus) => locus.atFloor) ? <p>Zero p-values indicate results at or below the numeric floor, plotted at −log₁₀(p) = 323.</p> : null}
          </div>
        </section>

        <section id="reported-variants" ref={tableRef} className="min-w-0 scroll-mt-24 overflow-hidden rounded-[6px] border border-[#e2e4e8] bg-white" aria-labelledby="interaction-table-title">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e2e4e8] px-4 py-3.5"><div><h2 id="interaction-table-title" className="text-[17px] font-bold">Reported variants</h2><p className="mt-1 text-xs text-muted-foreground">Every individually supplied row in this interaction summary.</p></div><ExportMenu items={exportItems} note={exportNote} /></div>
          <div className="flex flex-wrap items-center gap-3 border-b border-[#e2e4e8] bg-[#fafbfc] p-3 sm:px-4">
            <label className="relative min-w-[200px] flex-1"><span className="sr-only">Find a reported variant, rsID or nearest gene</span><SearchIcon aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><input type="search" value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} placeholder="Variant, rsID or nearest gene" className={cn(control, "w-full pl-9", focusRing)} /></label>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">Sort<select value={sort} onChange={(event) => { setSort(event.target.value); setPage(1); }} className={cn(control, focusRing)}><option value="p">Interaction p</option><option value="position">Position</option><option value="gene">Nearest gene</option></select></label>
          </div>
          <div role="region" aria-label="Reported interaction variants scroll region" tabIndex={0} className="relative overflow-x-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#584199]"><table className="w-full text-left text-[13px]"><caption className="sr-only">Individually reported interaction associations</caption>
            <thead className="border-b border-[#e2e4e8] text-[10px] uppercase tracking-[0.06em] text-[#4b5563]"><tr>{["Variant", "Nearest gene", "Interaction p", "Interaction β", "SE", "Source AF", "N"].map((label) => <th key={label} scope="col" className="whitespace-nowrap px-3 py-3 font-semibold first:pl-4">{label}</th>)}</tr></thead>
            <tbody>{visible.map((locus) => <tr key={locus.id} className={cn("border-b border-[#e2e4e8] last:border-b-0 hover:bg-[#f9f8fc]", locus.id === selectedId && SELECTED_ROW)}>
              <td className="px-3 py-2.5 pl-4"><button type="button" aria-label={locus.id} aria-pressed={locus.id === selectedId} onClick={(event) => select(locus.id, true, event.currentTarget)} className={cn("min-h-11 scroll-mt-24 text-left font-mono text-[12px] font-semibold text-[#584199] hover:underline sm:min-h-[38px]", focusRing)}>{locusLabel(locus)}{locus.rsids.length ? <span className="mt-1 block text-[11px] font-normal text-muted-foreground">{locus.rsids.slice(0, 2).join(", ")}</span> : null}</button></td>
              <td className="px-3 py-2.5 text-xs">{locus.genes.join(", ") || "—"}</td><td className="px-3 py-2.5"><PValue pval={locus.p} className="text-[12px]" /></td><td className="px-3 py-2.5 font-mono tabular-nums">{locus.beta === null ? missing : formatBeta(locus.beta)}</td><td className="px-3 py-2.5 font-mono tabular-nums">{locus.se === null ? missing : formatSe(locus.se)}</td><td className="px-3 py-2.5 font-mono tabular-nums">{locus.af === null ? missing : formatFreq(locus.af)}</td><td className="px-3 py-2.5 font-mono tabular-nums">{sourceById.get(locus.id)?.samples?.toLocaleString("en-US") ?? missing}</td>
            </tr>)}</tbody>
          </table></div>
          {visible.length === 0 ? <p className="p-6 text-sm text-muted-foreground">{query ? "No reported variants match this search." : "This summary supplies position ranges without individual variant rows."}</p> : null}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#e2e4e8] bg-[#fafbfc] px-4 py-3 text-xs text-muted-foreground"><span>{ordered.length ? `${((currentPage - 1) * pageSize + 1).toLocaleString("en-US")}-${Math.min(currentPage * pageSize, ordered.length).toLocaleString("en-US")} of ${ordered.length.toLocaleString("en-US")} reported variants` : "0 reported variants"}</span><div className="flex flex-wrap items-center gap-2"><label className="mr-2 flex items-center gap-2">Rows<select value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1); }} className={cn(control, "px-2", focusRing)}>{[25, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}</select></label><button type="button" aria-label="Previous page of reported variants" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)} className={cn(control, "inline-flex min-h-11 min-w-11 items-center justify-center px-2 disabled:opacity-40 sm:min-h-[38px] sm:min-w-[38px]", focusRing)}><ChevronLeftIcon className="size-4" /></button><span className="tabular-nums">{currentPage.toLocaleString("en-US")} / {totalPages.toLocaleString("en-US")}</span><button type="button" aria-label="Next page of reported variants" disabled={currentPage >= totalPages} onClick={() => setPage(currentPage + 1)} className={cn(control, "inline-flex min-h-11 min-w-11 items-center justify-center px-2 disabled:opacity-40 sm:min-h-[38px] sm:min-w-[38px]", focusRing)}><ChevronRightIcon className="size-4" /></button></div></div>
        </section>

        <section className="min-w-0 rounded-[6px] border border-[#e2e4e8] bg-white p-4 sm:p-5" aria-labelledby="interaction-about-title"><h2 id="interaction-about-title" className="text-[17px] font-bold">About this interaction analysis</h2><p className="mt-3 text-[13px] leading-6 text-muted-foreground">β is the supplied genotype × {data.interaction} coefficient. Covariate coding, reference group and outcome scale are not inferred. This summary can omit associations; its retained rows do not define independent loci or the full number of variants tested. Interaction regional and variant-wide drill-down are unavailable here.</p><dl className="mt-4 grid gap-x-6 gap-y-3 text-xs sm:grid-cols-2"><div><dt className="text-muted-foreground">Source test</dt><dd className="mt-1 break-words font-mono">{data.sourceTest ?? missing}</dd></div><div><dt className="text-muted-foreground">Source analysis group</dt><dd className="mt-1 font-mono">{data.groupCode}</dd></div><div><dt className="text-muted-foreground">Analysis N</dt><dd className="mt-1 font-mono">{data.samples?.toLocaleString("en-US") ?? missing}</dd></div><div><dt className="text-muted-foreground">Genome build</dt><dd className="mt-1 font-mono">{data.genomeBuild}</dd></div></dl><p className="mt-3 text-xs leading-5 text-muted-foreground">Per-variant N is shown only when supplied for that row. Analysis groups can overlap.</p><details className="mt-4 border-t border-[#e2e4e8] pt-4 text-xs text-muted-foreground"><summary className="cursor-pointer font-semibold text-foreground/80">Result provenance</summary><dl className="mt-3 space-y-3"><div><dt>Release identity ({data.releaseKind.replaceAll("_", " ")})</dt><dd className="mt-1 break-all font-mono">{data.releaseId}</dd></div><div><dt>Result snapshot</dt><dd className="mt-1 break-all font-mono">{data.snapshotId}</dd></div></dl></details></section>
      </div>
      <Inspector genomeBuild={data.genomeBuild} locus={selected} missing={null} ancestry={data.group} trait={data.trait} position={position} total={ordered.length} open={sheetShown} closeRef={closeRef} onClose={() => setSheetOpen(false)} onStep={(delta) => { const next = ordered[position + delta]; if (next) select(next.id); }} onLocate={locate}
        interaction={{ term: data.interaction, sourceTest: data.sourceTest, samples: selectedSource?.samples ?? null, groupLabel: data.groupLabel }} />
    </div>
    {sheetShown ? <div aria-hidden="true" onClick={() => setSheetOpen(false)} className="fixed inset-0 z-[55] bg-[#140f28]/45 min-[1100px]:hidden" /> : null}
  </div>;
}
