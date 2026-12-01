"use client";

import type { ExportContentScope } from "@/features/visualizations-next/export-metadata";
import type { ExportMetadata } from "@/features/visualizations-next/export-metadata";
import type { ConsequenceCategory } from "@/lib/consequences";
import type { ExportDownloadClient } from "@/features/visualizations-next/export/download-client";
import type { AfFilterPresetId } from "@/lib/association-filters/presets";
import type { RegionState } from "@/features/visualizations-next/region/contracts";
import type { Ancestry } from "@/lib/constants";
import { scopeDatasetHref, type Dataset } from "@/lib/datasets";
import { datasetCapabilities } from "@/lib/dataset-capabilities";
import { boundExportFilenameStem, exportFilenamePart } from "@/features/visualizations-next/export/filename";

type ExportIdentity = Readonly<{ dataset?: Dataset; snapshotId?: string }>;

type DataFormat = "csv" | "tsv" | "json";
const DATA_FORMATS = ["csv", "tsv", "json"] as const;

export type DataExportDefinition = Readonly<{
  label: string;
  href: string;
  filename: string;
}>;

export type ToolbarExportAction = Readonly<{ label: string; onSelect: (announcementRoot?: ParentNode) => void }>;

const downloadClientPromises = new WeakMap<ParentNode, Promise<ReturnType<
  typeof import("@/features/visualizations-next/export/download-client")["createExportDownloadClient"]
>>>();
let generatedExportSequence = 0;
let activeExport: Readonly<{
  sequence: number;
  client: ExportDownloadClient;
  announcementRoot: ParentNode;
  filename: string;
  phase: "preparing" | "downloading";
  announce: (message: string, root?: ParentNode) => HTMLElement;
}> | null = null;

function claimExportGeneration(): number {
  const previous = activeExport;
  const sequence = ++generatedExportSequence;
  activeExport = null;
  if (previous) {
    try {
      if (previous.phase === "downloading") previous.client.cancel();
      else previous.announce(`Export cancelled: ${previous.filename}.`, previous.announcementRoot);
    } catch {
      // Cancellation already invalidates the prior toolbar generation.
    }
  }
  return sequence;
}

function isCurrentExportGeneration(sequence: number): boolean {
  return sequence === generatedExportSequence;
}

function nearestVisualizationAnnouncementRoot(
  element: Element | null,
  fallback: ParentNode,
): ParentNode {
  return element?.closest<HTMLElement>("[data-slot='visualization-persistent-stage']")
    ?? element?.closest<HTMLElement>("[data-visualization-workspace]")
    ?? fallback;
}

const FALLBACK_EXPORT_EVENT = "pheweb:visualization-export";

function announceFallbackExportError(message: string, root: ParentNode): void {
  try {
    const owner = "createElement" in root
      ? root as Document
      : (root as Node).ownerDocument ?? (typeof document !== "undefined" ? document : null);
    if (!owner) return;
    const detail = Object.freeze({
      message,
      kind: "export-failure" as const,
      politeness: "assertive" as const,
      isError: true,
      busy: false,
      root,
    });
    const CustomEventCtor = owner.defaultView?.CustomEvent ?? globalThis.CustomEvent;
    let handledVisibly = false;
    if (typeof CustomEventCtor === "function") {
      const event = new CustomEventCtor(FALLBACK_EXPORT_EVENT, {
        detail,
        bubbles: true,
        cancelable: true,
      });
      if ("dispatchEvent" in root && typeof root.dispatchEvent === "function") {
        root.dispatchEvent(event);
        handledVisibly = event.defaultPrevented;
      } else {
        owner.dispatchEvent(event);
        handledVisibly = event.defaultPrevented;
      }
      if (!handledVisibly && root !== owner && "isConnected" in root && !(root as Node).isConnected) {
        const fallbackEvent = new CustomEventCtor(FALLBACK_EXPORT_EVENT, {
          detail,
          bubbles: true,
          cancelable: true,
        });
        owner.dispatchEvent(fallbackEvent);
        handledVisibly = fallbackEvent.defaultPrevented;
      }
    }
    const documentRoot = "createElement" in root;
    let region = root.querySelector<HTMLElement>(
      "[data-visualization-export-live-region]:not([data-visualization-live-region])",
    );
    if (!region) {
      region = owner.createElement("div");
      region.dataset.visualizationExportLiveRegion = "true";
      region.dataset.visualizationExportOwned = "true";
      region.setAttribute("role", "status");
      region.setAttribute("aria-live", "polite");
      region.setAttribute("aria-atomic", "true");
      Object.assign(region.style, {
        position: "absolute",
        width: "1px",
        height: "1px",
        padding: "0",
        margin: "-1px",
        overflow: "hidden",
        clip: "rect(0, 0, 0, 0)",
        whiteSpace: "nowrap",
        border: "0",
      });
      if (documentRoot) owner.body.append(region);
      else root.appendChild(region);
    }
    if (region.dataset.visualizationExportOwned === "true") {
      region.setAttribute("role", handledVisibly ? "status" : "alert");
    }
    region.setAttribute("aria-live", handledVisibly ? "polite" : "assertive");
    region.setAttribute("aria-atomic", "true");
    region.setAttribute("aria-busy", "false");
    region.dataset.liveKind = "export-failure";
    region.dataset.exportPending = "false";
    region.dataset.exportMessage = message;
    region.dataset.exportKind = "export-failure";
    region.dataset.exportPriority = "assertive";
    region.textContent = handledVisibly ? "" : message;
  } catch {
    // Fallback announcement must never throw unhandled errors.
  }
}

async function downloadClient(announcementRoot: ParentNode = document) {
  let promise = downloadClientPromises.get(announcementRoot);
  if (!promise) {
    const owner = "createElement" in announcementRoot
      ? announcementRoot as Document
      : (announcementRoot as Node).ownerDocument ?? document;
    promise = import("@/features/visualizations-next/export/download-client")
      .then(({ announceVisualizationExport, createExportDownloadClient }) => {
        const client = createExportDownloadClient({
          document: owner,
          announcer: (message, options) => (
            options
              ? announceVisualizationExport(message, announcementRoot, options)
              : announceVisualizationExport(message, announcementRoot)
          ),
        });
        return client;
      })
      .catch((error: unknown) => {
        downloadClientPromises.delete(announcementRoot);
        throw error;
      });
    downloadClientPromises.set(announcementRoot, promise);
  }
  return await promise;
}

function markExportStarted(value: NonNullable<typeof activeExport>): void {
  activeExport = value;
}

function markDownloadStarted(sequence: number): void {
  if (activeExport?.sequence === sequence) activeExport = { ...activeExport, phase: "downloading" };
}

function markDownloadSettled(sequence: number): void {
  if (activeExport?.sequence === sequence) activeExport = null;
}

export function routeExportActions(
  definitions: readonly DataExportDefinition[],
): readonly ToolbarExportAction[] {
  return definitions.map((definition) => ({
    label: definition.label,
    onSelect: (announcementRoot = document) => {
      const sequence = claimExportGeneration();
      void (async () => {
        let announceVisualizationExport: typeof import("@/features/visualizations-next/export/download-client")["announceVisualizationExport"] | null = null;
        let downloadClientOwnsFailure = false;
        try {
          ({ announceVisualizationExport } = await import("@/features/visualizations-next/export/download-client"));
          if (!isCurrentExportGeneration(sequence)) return;
          const client = await downloadClient(announcementRoot);
          if (!isCurrentExportGeneration(sequence)) return;
          markExportStarted({ sequence, client, announcementRoot, filename: definition.filename, phase: "downloading", announce: announceVisualizationExport });
          try {
            downloadClientOwnsFailure = true;
            await client.download({
              url: definition.href,
              filename: definition.filename,
            });
          } finally {
            markDownloadSettled(sequence);
          }
          if (!isCurrentExportGeneration(sequence)) return;
        } catch {
          if (!downloadClientOwnsFailure && isCurrentExportGeneration(sequence)) {
            const message = `${definition.label} failed.`;
            if (announceVisualizationExport) {
              announceVisualizationExport(message, announcementRoot, { politeness: "assertive", isError: true });
            } else {
              announceFallbackExportError(message, announcementRoot);
            }
          }
          markDownloadSettled(sequence);
        }
      })();
    },
  }));
}

/**
 * The generation, cancellation and announcement skeleton every blob export
 * shares. `produceBlob` owns only what differs between them — locating its own
 * stage inside `root`, throwing when that stage is unavailable, and rendering.
 * It returns null when `isCurrent` reports the run was superseded while its
 * renderer module was loading, which keeps that generation guard exactly where
 * each hand-written copy had it: after the dynamic import, before the render.
 */
export function blobExportAction(
  input: Readonly<{ label: string; rootId: string; filename: string }>,
  produceBlob: (root: HTMLElement | null, isCurrent: () => boolean) => Promise<Blob | null>,
): ToolbarExportAction {
  return {
    label: input.label,
    onSelect: (announcementRoot = document) => {
      const sequence = claimExportGeneration();
      void (async () => {
        let announceVisualizationExport: typeof import("@/features/visualizations-next/export/download-client")["announceVisualizationExport"] | null = null;
        let downloadClientOwnsFailure = false;
        try {
          ({ announceVisualizationExport } = await import("@/features/visualizations-next/export/download-client"));
          if (!isCurrentExportGeneration(sequence)) return;
          const root = document.getElementById(input.rootId);
          const scope = nearestVisualizationAnnouncementRoot(root, announcementRoot);
          const client = await downloadClient(scope);
          if (!isCurrentExportGeneration(sequence)) return;
          client.cancel();
          if (!isCurrentExportGeneration(sequence)) return;
          announceVisualizationExport(`Preparing ${input.label}.`, scope);
          markExportStarted({ sequence, client, announcementRoot: scope, filename: input.filename, phase: "preparing", announce: announceVisualizationExport });
          const blob = await produceBlob(root, () => isCurrentExportGeneration(sequence));
          if (blob === null || !isCurrentExportGeneration(sequence)) return;
          markDownloadStarted(sequence);
          try {
            downloadClientOwnsFailure = true;
            await client.downloadBlob({ blob, filename: input.filename });
          } finally {
            markDownloadSettled(sequence);
          }
          if (!isCurrentExportGeneration(sequence)) return;
        } catch {
          if (!downloadClientOwnsFailure && isCurrentExportGeneration(sequence)) {
            const root = document.getElementById(input.rootId);
            const scope = nearestVisualizationAnnouncementRoot(root, announcementRoot);
            if (announceVisualizationExport) {
              announceVisualizationExport(`${input.label} failed.`, scope);
            } else {
              announceFallbackExportError(`${input.label} failed.`, scope);
            }
          }
          markDownloadSettled(sequence);
        }
      })();
    },
  };
}

export function canvasPngExportAction(input: Readonly<{
  label: string;
  rootId: string;
  metadata: ExportMetadata;
  filename: string;
  scale: 1 | 2;
}>): ToolbarExportAction {
  return blobExportAction(input, async (root, isCurrent) => {
    const canvas = root?.querySelector?.("canvas");
    const svgOverlay = root?.querySelector?.("svg");
    if (!(canvas instanceof HTMLCanvasElement) || !(svgOverlay instanceof SVGSVGElement)) {
      throw new TypeError("Canvas export stage is unavailable");
    }
    const { renderCanvasPng } = await import("@/features/visualizations-next/export/canvas-export");
    if (!isCurrent()) return null;
    return await renderCanvasPng({ canvas, svgOverlay, metadata: input.metadata, scale: input.scale });
  });
}

export function vectorSvgExportAction(input: Readonly<{
  label: string;
  rootId: string;
  metadata: ExportMetadata;
  filename: string;
}>): ToolbarExportAction {
  return blobExportAction(input, async (root, isCurrent) => {
    const svg = root?.querySelector("svg");
    if (!(svg instanceof SVGSVGElement)) throw new TypeError("Vector export stage is unavailable");
    const { renderVectorSvg } = await import("@/features/visualizations-next/export/svg-export");
    if (!isCurrent()) return null;
    return await renderVectorSvg({ svg, metadata: input.metadata });
  });
}

export function vectorPngExportAction(input: Readonly<{
  label: string;
  rootId: string;
  metadata: ExportMetadata;
  filename: string;
  scale: 1 | 2;
}>): ToolbarExportAction {
  return blobExportAction(input, async (root, isCurrent) => {
    const svgOverlay = root?.querySelector("svg");
    if (!(svgOverlay instanceof SVGSVGElement) || !input.metadata.render) {
      throw new TypeError("Vector PNG export stage is unavailable");
    }
    const canvas = document.createElement("canvas");
    canvas.width = input.metadata.render.width;
    canvas.height = input.metadata.render.height;
    try {
      const { renderCanvasPng } = await import("@/features/visualizations-next/export/canvas-export");
      if (!isCurrent()) return null;
      return await renderCanvasPng({ canvas, svgOverlay, metadata: input.metadata, scale: input.scale });
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  });
}

function labelFor(noun: string, format: DataFormat): string {
  return format === "json"
    ? `${noun.replace(/ rows$/u, "")} data + metadata JSON`
    : `${noun} ${format.toUpperCase()}`;
}

function href(pathname: string, entries: readonly (readonly [string, string | null])[], dataset?: Dataset): string {
  const search = new URLSearchParams();
  for (const [key, value] of entries) if (value !== null) search.set(key, value);
  const value = `${pathname}?${search.toString()}`;
  return dataset ? scopeDatasetHref(dataset, value) : value;
}

export function buildRegionExportHref(input: ExportIdentity & Readonly<{
  releaseId: string;
  format: DataFormat;
  state: RegionState;
}>): string {
  return href("/api/visualizations/region/export", [
    ["format", input.format],
    ["scope", input.dataset ? datasetCapabilities(input.dataset).coverage : "exact_eligible_rows"],
    ["release", input.releaseId],
    ["snapshot", input.snapshotId ?? null],
    ["trait", input.state.trait],
    ["ancestry", input.state.ancestry],
    ["region", `${input.state.window.chrom}:${input.state.window.start}-${input.state.window.end}`],
    ["focus", input.state.focus],
    ["sort", input.state.sort],
  ], input.dataset);
}

export function regionDataExportDefinitions(input: ExportIdentity & Readonly<{
  releaseId: string;
  state: RegionState;
}>): readonly DataExportDefinition[] {
  // The ancestry is part of the name: the region page switches it in place, and two strata of one window must not download under one name.
  const stem = boundExportFilenameStem(
    `${exportFilenamePart(input.state.trait)}-${exportFilenamePart(input.state.ancestry)}-${input.state.window.chrom}-${input.state.window.start}-${input.state.window.end}-region`,
  );
  return DATA_FORMATS.map((format) => ({
    label: labelFor(input.dataset?.source === "public" ? "Source window rows" : "Exact window rows", format),
    href: buildRegionExportHref({ ...input, format }),
    filename: `${stem}.${format}`,
  }));
}

/** The whole variant: every phenotype with a result in any ancestry, each ancestry tested against its own family. */
export function buildPhewasExportHref(input: ExportIdentity & Readonly<{
  releaseId: string;
  format: DataFormat;
  variantId: string;
}>): string {
  return href("/api/visualizations/phewas/export", [
    ["format", input.format],
    ["scope", input.dataset ? datasetCapabilities(input.dataset).coverage : "exact_eligible_rows"],
    ["release", input.releaseId],
    ["snapshot", input.snapshotId ?? null],
    ["variant", input.variantId],
  ], input.dataset);
}

export function phewasDataExportDefinitions(input: ExportIdentity & Readonly<{
  releaseId: string;
  variantId: string;
}>): readonly DataExportDefinition[] {
  const stem = boundExportFilenameStem(`${exportFilenamePart(input.variantId)}-phewas-all`);
  return DATA_FORMATS.map((format) => ({
    label: labelFor("Variant results", format),
    href: buildPhewasExportHref({ ...input, format }),
    filename: `${stem}.${format}`,
  }));
}

type PhenotypeBase = ExportIdentity & Readonly<{
  format: DataFormat;
  releaseId: string;
  trait: string;
}>;

type PhenotypeExportInput =
  | (PhenotypeBase & Readonly<{
      family: "manhattan" | "qq";
      scope: "displayed_subset" | "source_rows";
      ancestry: Ancestry;
    }>)
  | (PhenotypeBase & Readonly<{
      family: "manhattan";
      scope: "aggregate_bins";
      ancestry: Ancestry;
    }>)
  | (PhenotypeBase & Readonly<{
      family: "filtered-manhattan";
      scope: "displayed_subset" | "aggregate_bins" | "source_rows";
      ancestry: Ancestry;
      afFilterPreset: AfFilterPresetId;
      consequenceCategory?: ConsequenceCategory;
    }>)
  | (PhenotypeBase & Readonly<{
      family: "distribution";
      scope: "aggregate_bins";
    }>)
  | (PhenotypeBase & Readonly<{
      family: "genetic-correlations";
      scope: "source_rows";
      ancestry: Ancestry;
    }>)
  | (PhenotypeBase & Readonly<{
      family: "genetic-correlations";
      scope: "exact_eligible_rows";
      ancestry: Ancestry;
      filter: string;
      sort: "pValue" | "adjustedPValue" | "oppositeTrait" | "rg" | "se" | "method" | "analysisRelease";
      direction: "asc" | "desc";
    }>);

export function buildPhenotypeExportHref(input: PhenotypeExportInput): string {
  const ancestry = "ancestry" in input ? input.ancestry : null;
  const afFilterPreset = "afFilterPreset" in input ? input.afFilterPreset : null;
  const consequenceCategory = "consequenceCategory" in input ? input.consequenceCategory : "all";
  const correlationFilter = "filter" in input && input.family === "genetic-correlations" && input.filter
    ? input.filter
    : null;
  const correlationSort = "sort" in input ? input.sort : null;
  const correlationDirection = "direction" in input ? input.direction : null;
  return href("/api/visualizations/phenotype/export", [
    ["family", input.family],
    ["format", input.format],
    ["scope", input.scope as ExportContentScope],
    ["release", input.releaseId],
    ["snapshot", input.snapshotId ?? null],
    ["trait", input.trait],
    ["ancestry", ancestry],
    ["afFilterPreset", afFilterPreset],
    ["csq", consequenceCategory && consequenceCategory !== "all" ? consequenceCategory : null],
    ["gcFilter", correlationFilter],
    ["gcSort", correlationSort],
    ["gcDirection", correlationDirection],
  ], input.dataset);
}

type PhenotypeDefinitionInput = ExportIdentity & (
  | Readonly<{ family: "manhattan"; releaseId: string; trait: string; ancestry: Ancestry }>
  | Readonly<{ family: "qq"; releaseId: string; trait: string; ancestry: Ancestry }>
  | Readonly<{ family: "filtered-manhattan"; releaseId: string; trait: string; ancestry: Ancestry; afFilterPreset: AfFilterPresetId; consequenceCategory?: ConsequenceCategory }>
  | Readonly<{ family: "distribution"; releaseId: string; trait: string }>
  | Readonly<{
      family: "genetic-correlations"; releaseId: string; trait: string; ancestry: Ancestry;
      filter: string; sort: "pValue" | "adjustedPValue" | "oppositeTrait" | "rg" | "se" | "method" | "analysisRelease";
      direction: "asc" | "desc";
    }>);

export function phenotypeDataExportDefinitions(
  input: PhenotypeDefinitionInput,
): readonly DataExportDefinition[] {
  if (input.dataset?.source === "public" && (input.family === "manhattan" || input.family === "filtered-manhattan")) {
    const stem = `${exportFilenamePart(input.trait)}-${exportFilenamePart(input.ancestry)}-public`;
    return ([{ scope: "displayed_subset", noun: "Reported plotted rows", part: "points" }, { scope: "source_rows", noun: "Source summary ranges", part: "ranges" }] as const)
      .flatMap(({ scope, noun, part }) => DATA_FORMATS.map((format) => ({
        label: labelFor(noun, format),
        href: buildPhenotypeExportHref({
          ...input,
          family: "filtered-manhattan",
          afFilterPreset: "all:all",
          consequenceCategory: "all",
          format,
          scope,
        }),
        filename: `${boundExportFilenameStem(`${stem}-${part}`)}.${format}`,
      })));
  }
  const scopes: readonly Readonly<{ scope: ExportContentScope; noun: string }>[] = input.family === "manhattan" || input.family === "filtered-manhattan"
    ? [
        { scope: "displayed_subset", noun: "Retained plotted rows" },
        { scope: "aggregate_bins", noun: "Aggregate bins" },
      ]
    : input.family === "genetic-correlations"
      ? [
          { scope: "source_rows", noun: "Validated source rows" },
          { scope: "exact_eligible_rows", noun: "All filtered rows" },
        ]
      : [{
          scope: input.family === "distribution" ? "aggregate_bins" : "displayed_subset",
          noun: input.family === "distribution" ? "Aggregate distribution cells" : "Supplied rank rows",
        }];
  // `download-client` puts this name on the anchor's `download` attribute, which
  // wins over the route's Content-Disposition, so each stem below must mirror
  // the matching `filenameStem` in app/api/visualizations/phenotype/export/route.ts
  // exactly — including that route's own spelling split, where manhattan and
  // filtered interpolate the underscored scope while qq hardcodes a hyphenated
  // one. The route answers genetic-correlations and distribution with 422
  // source_unavailable, so no file is ever saved under their stems. Ancestry and
  // afFilterPreset are part of the stem because without them an ancestry or
  // preset switch re-downloads under a name the browser has already used.
  const trait = exportFilenamePart(input.trait);
  const ancestry = "ancestry" in input ? exportFilenamePart(input.ancestry) : "";
  return scopes.flatMap(({ scope, noun }) => DATA_FORMATS.map((format): DataExportDefinition => {
    let exportHref: string;
    let stem: string;
    if (input.family === "filtered-manhattan") {
      exportHref = buildPhenotypeExportHref({ ...input, format, scope: scope as "displayed_subset" | "aggregate_bins" });
      stem = boundExportFilenameStem(`${trait}-${ancestry}-filtered-${exportFilenamePart(input.afFilterPreset)}${input.consequenceCategory && input.consequenceCategory !== "all" ? `-${input.consequenceCategory}` : ""}-${scope}`);
    } else if (input.family === "genetic-correlations") {
      exportHref = scope === "source_rows"
        ? buildPhenotypeExportHref({
            dataset: input.dataset,
            snapshotId: input.snapshotId,
            family: input.family,
            format,
            scope,
            releaseId: input.releaseId,
            trait: input.trait,
            ancestry: input.ancestry,
          })
        : buildPhenotypeExportHref({ ...input, format, scope: "exact_eligible_rows" });
      stem = boundExportFilenameStem(`${trait}-${ancestry}-genetic-correlations-${scope}`);
    } else if (input.family === "distribution") {
      exportHref = buildPhenotypeExportHref({ ...input, format, scope: "aggregate_bins" });
      stem = boundExportFilenameStem(`${trait}-distribution-aggregate-bins`);
    } else if (input.family === "qq") {
      exportHref = buildPhenotypeExportHref({ ...input, format, scope: "displayed_subset" });
      stem = boundExportFilenameStem(`${trait}-${ancestry}-qq-displayed-subset`);
    } else if (input.family === "manhattan") {
      exportHref = buildPhenotypeExportHref({ ...input, format, scope: scope as "displayed_subset" | "aggregate_bins" });
      stem = boundExportFilenameStem(`${trait}-${ancestry}-manhattan-${scope}`);
    } else {
      throw new TypeError("Unsupported phenotype export family");
    }
    return {
      label: labelFor(noun, format),
      href: exportHref,
      filename: `${stem}.${format}`,
    };
  }));
}
