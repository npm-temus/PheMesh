import "server-only";
import type { Dataset } from "@/lib/datasets";
import { datasetCapabilities } from "@/lib/dataset-capabilities";
import type { GenomeBuild } from "@/lib/genomics/genome-build";
import { publicDatasetContext } from "@/lib/pheweb/dataset-context";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import { regionalResultSnapshot } from "@/lib/pheweb/result-snapshots";
import type { ResultSnapshot } from "@/lib/pheweb/provenance";
import { requireGenomeBuild } from "@/features/visualizations-next/contracts";

import {
  type Annotation,
  type GeneModelOutcome,
  type RegionContext,
  type RegionGene,
  type RegionLdResponse,
  type RegionRow,
  type RegionRowsResponse,
  type RegionWindow,
  type LdPopulation,
} from "@/features/regional-page/contracts";
import { joinLd, toPanelVariant } from "@/features/regional-page/ld";
import { portalCatalog, portalGenes, portalLd, portalRecomb, type PortalOutcome } from "@/features/regional-page/portal";
import { PORTAL_SOURCE_LABEL } from "@/features/regional-page/sources";
import { snapOut, spanOf } from "@/lib/genomics/region-window";
import { MAX_REGION_SPAN, type Ancestry } from "@/lib/constants";
import { phenocodeFor } from "@/lib/pheweb/catalog";
import { genesInWindow, resolveGene } from "@/lib/pheweb/genes";
import { isNoValidRelease } from "@/lib/pheweb/paths";
import { PublicSourceError } from "@/lib/pheweb/public-http";
import { getReleaseId } from "@/lib/pheweb/queries";
import { REGION_DENSITY_LIMIT } from "@/lib/pheweb/region";
import { SeriesRowLimitError, seriesRegion, type SeriesRow } from "@/lib/pheweb/tabix";

export type RowsFailure =
  | "series_missing"
  | "region_too_wide"
  | "density_limit_exceeded"
  | "no_valid_release"
  | "source_unavailable"
  | "source_invalid"
  | "unknown_failure";

export type RowsOutcome =
  | Readonly<{ status: "ready" | "empty"; response: RegionRowsResponse }>
  | Readonly<{ status: "failed"; code: RowsFailure }>;

export type RowsDeps = Readonly<{
  hasSeries: (trait: string, ancestry: Ancestry) => boolean;
  readRows: (trait: string, ancestry: Ancestry, window: RegionWindow, options?: { signal?: AbortSignal }) => Promise<readonly SeriesRow[] | null>;
  releaseId: () => string;
}>;

const defaultRowsDeps: RowsDeps = {
  hasSeries: (trait, ancestry) => phenocodeFor(trait, ancestry) !== null,
  readRows: (trait, ancestry, window, options) =>
    seriesRegion(
      trait,
      ancestry,
      window.chrom,
      window.start,
      window.end,
      options?.signal ? { maxRows: REGION_DENSITY_LIMIT, signal: options.signal } : { maxRows: REGION_DENSITY_LIMIT },
    ),
  releaseId: getReleaseId,
};

export function toRow(row: SeriesRow): RegionRow {
  return [row.pos, row.ref, row.alt, row.pval, row.beta, row.se, row.af, row.nearestGenes[0] ?? null, row.rsids[0] ?? null];
}

function rowsFailure(error: unknown): Extract<RowsOutcome, { status: "failed" }> {
  if (error instanceof SeriesRowLimitError || (typeof error === "object" && error !== null && "code" in error && error.code === "REGION_ROW_LIMIT")) {
    return { status: "failed", code: "density_limit_exceeded" };
  }
  if (isNoValidRelease(error)) return { status: "failed", code: "no_valid_release" };
  if (error instanceof PublicSourceError) {
    return { status: "failed", code: error.reason === "not_found" ? "series_missing" : "source_unavailable" };
  }
  if (typeof error === "object" && error !== null && "code" in error && error.code === "SOURCE_INVALID") return { status: "failed", code: "source_invalid" };
  console.error("[region] reading the rows of a window failed", error);
  return { status: "failed", code: "unknown_failure" };
}

type RowsRead = Readonly<{ status: "ready" | "empty"; response: RegionRowsResponse; seriesRows: readonly SeriesRow[] }>;

/**
 * Every association row of one series in a window, as the plot draws them.
 *
 * This is the counterpart of the old PheWeb `/api/region/<phenocode>/lz-results/`
 * (`get_pheno_region`): the same tabix range read, answered as compact tuples
 * rather than one object per variant. The span limit and the density guard are
 * enforced here rather than in the reader. The local export's `regionSource`
 * (lib/pheweb/region.ts) reads through the same reader and applies the same
 * MAX_REGION_SPAN and REGION_DENSITY_LIMIT.
 */
async function readRegionRows(
  trait: string,
  ancestry: Ancestry,
  window: RegionWindow,
  deps: RowsDeps,
  options?: { signal?: AbortSignal },
): Promise<Extract<RowsOutcome, { status: "failed" }> | RowsRead> {
  if (spanOf(window) > MAX_REGION_SPAN) return { status: "failed", code: "region_too_wide" };
  try {
    if (!deps.hasSeries(trait, ancestry)) return { status: "failed", code: "series_missing" };
    const rows = options?.signal
      ? await deps.readRows(trait, ancestry, window, options)
      : await deps.readRows(trait, ancestry, window);
    if (rows === null) return { status: "failed", code: "series_missing" };
    if (rows.length > REGION_DENSITY_LIMIT) return { status: "failed", code: "density_limit_exceeded" };
    const status = rows.length === 0 ? "empty" : "ready";
    const sourceTests = [...new Set(rows.flatMap((row) => (row.sourceTest ? [row.sourceTest] : [])))].sort();
    return {
      status,
      response: {
        status,
        trait,
        ancestry,
        window,
        count: rows.length,
        rows: rows.map(toRow),
        ...(sourceTests.length > 0 ? { sourceTests } : {}),
        releaseId: deps.releaseId(),
      },
      seriesRows: rows,
    };
  } catch (error) {
    return rowsFailure(error);
  }
}

/** The rows of a window together with their result snapshot, for pages, exports and comparisons. */
export async function loadRegionAssociationSource(
  trait: string,
  ancestry: Ancestry,
  window: RegionWindow,
  deps: RowsDeps = defaultRowsDeps,
  options?: { signal?: AbortSignal },
): Promise<Extract<RowsOutcome, { status: "failed" }> | RowsRead & Readonly<{ snapshot: ResultSnapshot }>> {
  const read = await readRegionRows(trait, ancestry, window, deps, options);
  if (read.status === "failed") return read;
  try {
    const snapshot = regionalResultSnapshot(publicDatasetContext()?.dataset ?? getLocalDataset(), { trait, ancestry, window, rows: read.seriesRows, releaseId: read.response.releaseId });
    return { ...read, response: { ...read.response, snapshotId: snapshot.snapshotId, releaseKind: snapshot.releaseKind, sources: snapshot.sources }, snapshot };
  } catch (error) {
    return rowsFailure(error);
  }
}

/** The browser receives compact tuples; exports share the same single validated read. */
export async function loadRegionRows(
  trait: string,
  ancestry: Ancestry,
  window: RegionWindow,
  deps: RowsDeps = defaultRowsDeps,
  options?: { signal?: AbortSignal },
): Promise<RowsOutcome> {
  const result = await loadRegionAssociationSource(trait, ancestry, window, deps, options);
  return result.status === "failed" ? result : { status: result.status, response: result.response };
}

/* ------------------------------------------------------------------ context */

export type ContextDeps = Readonly<{
  genes: (window: RegionWindow) => Promise<PortalOutcome<RegionGene[]>>;
  recomb: typeof portalRecomb;
  catalog: typeof portalCatalog;
  localGenes: (window: RegionWindow) => RegionGene[];
  /**
   * Whether `/gene/<name>` is the page of THIS gene. Not merely whether the name resolves to
   * something: the portal's gene list and ours are not the same list, and a name that is a
   * symbol there can be only an alias here, of a different gene.
   */
  hasGenePage: (gene: RegionGene, chrom: string) => boolean;
}>;

/**
 * Whether a gene drawn on the track is the gene `/gene/<name>` is the page of.
 *
 * The gene's own symbol, on its own chromosome, where the portal puts it. An alias is refused:
 * `MICE` (chromosome 6) is an alias of CASP14 (chromosome 19), `HLA-H` of HFE, `BCRP2` of DCAF5,
 * and a link on the track must open the gene it is drawn for, not whichever gene the alias
 * list hands back (about one link in two hundred, among the genes that have a page at all).
 */
export function linksToGenePage(gene: RegionGene, chrom: string): boolean {
  try {
    const resolution = resolveGene(gene.name);
    return resolution !== null && resolution.resolvedFrom === null && resolution.gene.chrom === chrom &&
      resolution.gene.start <= gene.end && resolution.gene.end >= gene.start;
  } catch {
    return false;
  }
}

const defaultContextDeps = (build: GenomeBuild): ContextDeps => ({
  genes: (window) => portalGenes(window, { build }),
  recomb: (window) => portalRecomb(window, { build }),
  catalog: (window) => portalCatalog(window, { build }),
  localGenes: (window) =>
    genesInWindow(window.chrom, window.start, window.end).map((gene) => ({
      id: gene.geneId,
      name: gene.name,
      type: null,
      start: gene.start,
      end: gene.end,
      strand: null,
      exons: [],
      transcriptId: null,
      linked: true,
    })),
  hasGenePage: linksToGenePage,
});

/** The grid context windows are asked on: the plot's own (`contextWindowFor`). */
const CONTEXT_GRID_BP = 10_000;

const ok = <T>(outcome: Extract<PortalOutcome<T>, { status: "ok" }>, genomeBuild: GenomeBuild): Annotation<T> => ({ status: "ok", source: PORTAL_SOURCE_LABEL, genomeBuild, resourceVersion: null, value: outcome.value });

/**
 * Gene models, recombination rate and catalog hits for a window.
 *
 * Each layer stands alone: one failing never takes the others down, and the
 * association scatter does not wait on any of them. The genes are the one layer
 * with a local answer. When the portal's gene models cannot be had, the track is
 * drawn from the local gene list instead -- names and spans, with no strand and
 * no exons -- and says so (`fallback`), rather than the plot losing its gene
 * track. The other two have no local source and are simply unavailable.
 */
export async function loadRegionContext(
  dataset: Dataset,
  requested: RegionWindow,
  deps?: ContextDeps,
  options?: { signal?: AbortSignal },
): Promise<RegionContext> {
  const build = requireGenomeBuild(dataset.genomeBuild);
  const readers = deps ?? defaultContextDeps(build);
  /* On the grid the reader's plot asks on (`contextWindowFor`), whatever was asked: an exact window per
     request would be an upstream call and a cache entry for every base pair of difference. The answer
     says what it covers, which is the snapped window, and the plot reads coverage from that. */
  const window = snapOut(requested, CONTEXT_GRID_BP, build);
  const capabilities = datasetCapabilities(dataset).annotations;
  const disabled = { status: "unavailable", reason: "disabled" } as const;
  const aborted = { status: "unavailable", reason: "timeout" } as const;
  const [genes, recomb, catalog] = options?.signal?.aborted
    ? [capabilities.genes ? aborted : disabled, capabilities.recomb ? aborted : disabled, capabilities.catalog ? aborted : disabled]
    : await Promise.all([
        capabilities.genes ? readers.genes(window) : disabled,
        capabilities.recomb ? readers.recomb(window) : disabled,
        capabilities.catalog ? readers.catalog(window) : disabled,
      ]);
  let genesLayer: Annotation<readonly RegionGene[]>;
  if (genes.status === "ok") {
    genesLayer = ok({ status: "ok", value: genes.value.map((gene) => ({ ...gene, linked: dataset.source === "local" && readers.hasGenePage(gene, window.chrom) })) }, build);
  } else {
    let local: RegionGene[] = [];
    try {
      local = dataset.source === "local" ? readers.localGenes(window) : [];
    } catch {
      local = [];
    }
    genesLayer = local.length > 0
      ? {
          status: "fallback",
          source: "Local gene list",
          note: genes.reason === "disabled"
            ? "Gene models are switched off on this server, so genes are drawn from the local list: names and spans only, without exons or strand."
            : "The LocusZoom portal could not be reached, so genes are drawn from the local list: names and spans only, without exons or strand.",
          value: local,
        }
      : { status: "unavailable", reason: genes.reason };
  }
  return {
    window,
    genes: genesLayer,
    recomb: recomb.status === "ok" ? ok(recomb, build) : recomb,
    catalog: catalog.status === "ok" ? ok(catalog, build) : catalog,
  };
}

/* --------------------------------------------------------------- gene model */

export type GeneModelDeps = Readonly<{
  genes?: (window: RegionWindow, build?: GenomeBuild) => Promise<PortalOutcome<RegionGene[]>>;
  build?: GenomeBuild | null;
  genomeBuild?: GenomeBuild | null;
}>;

/** The portal versions Ensembl ids (`ENSG00000244734.4`); the local gene list does not. */
const ensemblBase = (id: string | null): string | null => (id === null ? null : id.split(".")[0]);

/**
 * One gene's model from the portal, for the gene page that has no regional plot to carry it.
 *
 * The gene's own span is what is asked for, so the answer is a handful of records, and the gene
 * is picked out by symbol, or by Ensembl id when the portal's symbol differs from the local list's.
 * The old PheWeb page had no gene model of its own either: its browser asked this same portal.
 */
export async function loadGeneModel(
  gene: Readonly<{
    name: string;
    chrom: string;
    start: number;
    end: number;
    id: string | null;
    build?: GenomeBuild | null;
    genomeBuild?: GenomeBuild | null;
  }>,
  deps?: GeneModelDeps,
): Promise<GeneModelOutcome> {
  const explicitBuild =
    gene.build !== undefined
      ? gene.build
      : gene.genomeBuild !== undefined
        ? gene.genomeBuild
        : deps?.build !== undefined
          ? deps.build
          : deps?.genomeBuild;
  if (explicitBuild === null) return { status: "unavailable", reason: "disabled" };
  const window: RegionWindow = { chrom: gene.chrom, start: gene.start, end: gene.end };
  const outcome = deps?.genes
    ? (explicitBuild !== undefined ? await deps.genes(window, explicitBuild) : await deps.genes(window))
    : await portalGenes(window, explicitBuild !== undefined ? { build: explicitBuild } : {});
  if (outcome.status !== "ok") return { status: "unavailable", reason: outcome.reason };
  const wanted = ensemblBase(gene.id);
  const found =
    outcome.value.find((candidate) => candidate.name === gene.name) ??
    (wanted === null ? undefined : outcome.value.find((candidate) => ensemblBase(candidate.id) === wanted));
  return found
    ? { status: "ok", gene: found, source: PORTAL_SOURCE_LABEL, ...(explicitBuild !== undefined ? { genomeBuild: explicitBuild } : {}) }
    : { status: "absent" };
}

/* ----------------------------------------------------------------------- LD */

export type LdOutcome =
  | Readonly<{ status: "ok"; response: RegionLdResponse }>
  | Readonly<{ status: "failed"; code: RowsFailure | "invalid_reference" }>;

export type LdDeps = Readonly<{
  rows: (trait: string, ancestry: Ancestry, window: RegionWindow, options?: { signal?: AbortSignal }) => Promise<RowsOutcome>;
  ld: typeof portalLd;
}>;

// LD colours rows; it never reports their snapshot, so it reads them without hashing them.
const defaultLdDeps: LdDeps = {
  rows: (trait, ancestry, window, options) => readRegionRows(trait, ancestry, window, defaultRowsDeps, options),
  ld: (input) => portalLd(input),
};

/**
 * r² between a reference variant and the rows of the window, as colours need it.
 *
 * Joined here and not in the browser: the LD server answers every variant of its
 * panel in the window (18,803 for ALL over 400 kb, 1.5 MB), the great majority of
 * which this series never tested, and the plot needs the few hundred that it did.
 * What leaves this route is the matched r² only.
 */
export async function loadRegionLd(
  input: Readonly<{ dataset: Dataset; trait: string; ancestry: Ancestry; window: RegionWindow; ref: string; pop: LdPopulation; signal?: AbortSignal }>,
  deps: LdDeps = defaultLdDeps,
): Promise<LdOutcome> {
  const { trait, ancestry, window, ref, pop, signal } = input;
  const variant = toPanelVariant(ref);
  if (variant === null || variant.chrom !== window.chrom) return { status: "failed", code: "invalid_reference" };
  const unavailable = (reason: Extract<RegionLdResponse, { status: "unavailable" }>["reason"]): LdOutcome =>
    ({ status: "ok", response: { status: "unavailable", ref, pop, reason } });
  if (!datasetCapabilities(input.dataset).annotations.ld) return unavailable("disabled");
  const build = requireGenomeBuild(input.dataset.genomeBuild);
  if (variant.pos < window.start || variant.pos > window.end) return unavailable("ref_not_in_window");

  const rows = signal
    ? await deps.rows(trait, ancestry, window, { signal })
    : await deps.rows(trait, ancestry, window);
  if (rows.status === "failed") return rows;

  /* The swapped orientation is another name for the same variant only when both alleles are one base: an
     indel's swap is its twin (an insertion's deletion), whose r² to anything is not this variant's. */
  const panelVariants = variant.ref.length === variant.alt.length ? [variant.panel, variant.swapped] : [variant.panel];
  const result = await deps.ld({ window, pop, panelVariants, build });
  if (result.status === "unavailable") return unavailable(result.reason === "disabled" ? "disabled" : "service_unavailable");
  if (result.status === "empty") return unavailable("ref_not_in_panel");
  const { entries, matched } = joinLd(rows.response.rows, result.value.columns, variant);
  return {
    status: "ok",
    response: { status: "ready", ref, pop, panel: result.value.panel, genomeBuild: build, source: PORTAL_SOURCE_LABEL, entries, matched, total: rows.response.count },
  };
}
