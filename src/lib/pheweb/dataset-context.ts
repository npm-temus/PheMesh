import "server-only";
import { sourceAf, sourceMaf } from "@/lib/association-filters/frequency";

import { AsyncLocalStorage } from "node:async_hooks";
import { type Dataset } from "@/lib/datasets";
import { datasetCapabilities } from "@/lib/dataset-capabilities";
import { canonicalVariantId } from "@/lib/variants";
import { chromRank, normalizeChrom, PEAK_PVAL_THRESHOLD } from "@/lib/constants";
import type {
  PhewebCatalog,
  PhewebLocus,
  PhewebSeries,
  PhewebTopHit,
} from "./catalog";
import type { PublicAssociation, PublicManhattan, PublicQqStatus, PublicQqSummary } from "./public-model";
import { InvalidPublicData, PUBLIC_COHORT, parsePublicRegion, publicLabels } from "./public-model";
import { PublicSourceError } from "./public-http";
import {
  captureProvenance,
  getDatasetProvenance,
  recordSourceReceipt,
  withProvenanceCapture,
  type SourceReceipt,
} from "./provenance";
import type { GeneLocusAnnotation } from "./gene-locus";
import {
  publicGene,
  publicManhattan,
  publicPhenotypes,
  publicQqSummary,
  publicRegion,
  publicTopHits,
  publicStrata,
  publicGeneAnnotation,
} from "./public-source";

export type PublicDatasetContext = {
  dataset: Dataset;
  catalog: PhewebCatalog;
  plot: PublicManhattan | null;
  qq?: PublicQqSummary | null;
  qqStatus: PublicQqStatus;
  geneRows: PublicAssociation[] | null;
  geneAnnotation?: GeneLocusAnnotation | null;
  stratifications?: ReadonlyMap<string, string>;
  plotTrait?: string;
  plotStratum?: string;
};

const KEY = Symbol.for("pheweb.dataset-context.v1");
const PROVENANCE_CAPTURE = Symbol.for("pheweb.provenance-capture.v1");
function storage(): AsyncLocalStorage<PublicDatasetContext> {
  const scope = globalThis as typeof globalThis & {
    [KEY]?: AsyncLocalStorage<PublicDatasetContext>;
  };
  return (scope[KEY] ??= new AsyncLocalStorage<PublicDatasetContext>());
}

/** Run speculative cache pre-warms outside provenance capture so unused strata never pollute snapshots. */
function withoutProvenanceCapture<T>(run: () => Promise<T>): Promise<T> {
  const capture = (globalThis as typeof globalThis & {
    [PROVENANCE_CAPTURE]?: AsyncLocalStorage<unknown>;
  })[PROVENANCE_CAPTURE];
  return capture ? capture.exit(run) : run();
}

function captureIsolated<T>(run: () => Promise<T>): Promise<{ value: T; receipts: readonly SourceReceipt[] }> {
  return withoutProvenanceCapture(() => withProvenanceCapture(async () => run()));
}

/** Request-local: choosing a dataset never changes a process-wide active release. */
export function publicDatasetContext(): PublicDatasetContext | undefined {
  return storage().getStore();
}

export function publicLocus(row: PublicAssociation): PhewebLocus | null {
  if (
    !row.chrom ||
    row.pos === null ||
    !row.ref ||
    !row.alt ||
    row.pval === null
  )
    return null;
  return {
    variantId: canonicalVariantId({
      chrom: row.chrom,
      pos: row.pos,
      ref: row.ref,
      alt: row.alt,
    }),
    chrom: row.chrom,
    pos: row.pos,
    ref: row.ref,
    alt: row.alt,
    pval: row.pval,
    rsids: publicLabels(row.rsids),
    nearestGenes: publicLabels(row.genes),
  };
}

export function publicHit(
  row: PublicAssociation,
  phenocode = row.phenocode,
): PhewebTopHit | null {
  const locus = publicLocus(row);
  if (!locus || !phenocode) return null;
  const caseAf = row.caseAf !== undefined ? sourceAf(row.caseAf) : null;
  const controlAf = row.controlAf !== undefined ? sourceAf(row.controlAf) : null;
  return {
    ...locus,
    phenocode: row.stratification ? `${phenocode}.${row.stratification}` : phenocode,
    trait: phenocode,
    ancestry: row.stratum ?? PUBLIC_COHORT,
    traitLabel: row.label ?? phenocode,
    category: row.category,
    beta: row.beta,
    se: row.se,
    af: sourceAf(row.af),
    maf: sourceMaf(row.maf),
    numSignificantInPeak: row.numSignificantInPeak,
    ...(row.consequence !== null ? { consequence: row.consequence } : {}),
    ...(caseAf !== null ? { caseAf } : {}),
    ...(controlAf !== null ? { controlAf } : {}),
    ...(row.sourceTest ? { sourceTest: row.sourceTest } : {}),
  };
}

export async function withPublicDataset<T>(
  dataset: Dataset,
  view: readonly string[],
  run: () => Promise<T>,
  options?: { signal?: AbortSignal },
): Promise<T> {
  return captureProvenance(() => loadPublicDataset(dataset, view, run, options?.signal));
}

/**
 * Non-mutating O(1) overlay over an immutable base ReadonlyMap where overrides
 * replace existing keys only (e.g., 1 trait or <=6 phenocode series in a 4,260-row
 * public catalog). Preserves base iteration order without cloning thousands of entries.
 */
class OverlayMap<K, V> implements ReadonlyMap<K, V> {
  constructor(
    private readonly base: ReadonlyMap<K, V>,
    private readonly overrides: ReadonlyMap<K, V>,
  ) {}

  get size(): number {
    return this.base.size;
  }

  get(key: K): V | undefined {
    return this.overrides.has(key) ? this.overrides.get(key) : this.base.get(key);
  }

  has(key: K): boolean {
    return this.overrides.has(key) || this.base.has(key);
  }

  *entries(): MapIterator<[K, V]> {
    for (const [key, value] of this.base.entries()) {
      yield [key, this.overrides.has(key) ? this.overrides.get(key)! : value];
    }
  }

  keys(): MapIterator<K> {
    return this.base.keys();
  }

  *values(): MapIterator<V> {
    for (const [key, value] of this.base.entries()) {
      yield this.overrides.has(key) ? this.overrides.get(key)! : value;
    }
  }

  forEach(callbackfn: (value: V, key: K, map: ReadonlyMap<K, V>) => void, thisArg?: unknown): void {
    for (const [key, value] of this.entries()) {
      callbackfn.call(thisArg, value, key, this);
    }
  }

  [Symbol.iterator](): MapIterator<[K, V]> {
    return this.entries();
  }
}

type BaseCatalogEntry = {
  readonly catalog: PhewebCatalog;
  readonly rowsByTrait: ReadonlyMap<string, readonly PublicAssociation[]>;
  readonly seriesIndexByPhenocode: ReadonlyMap<string, number>;
};

/**
 * Memoize the base PhewebCatalog built from an immutable cached `publicPhenotypes`
 * array so metadata, `/api/region/association`, `/api/region/ld`, catalog pages,
 * and `section === "pheno"` / `"region"` overlays do not rebuild 1,400-4,260+
 * series, maps, and provenance hashes on every request.
 */
const baseCatalogCache = new WeakMap<readonly PublicAssociation[], Map<string, BaseCatalogEntry>>();

type SpeculativeOutcome<V> = { ok: true; value: V } | { ok: false; error: unknown };
function settle<V>(promise: Promise<V>): Promise<SpeculativeOutcome<V>> {
  return promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
}

function compareTopHits(a: PhewebTopHit, b: PhewebTopHit): number {
  return (
    a.pval - b.pval ||
    chromRank(normalizeChrom(a.chrom)) - chromRank(normalizeChrom(b.chrom)) ||
    a.pos - b.pos ||
    (a.trait < b.trait ? -1 : a.trait > b.trait ? 1 : 0) ||
    (a.ancestry < b.ancestry ? -1 : a.ancestry > b.ancestry ? 1 : 0) ||
    (a.variantId < b.variantId ? -1 : a.variantId > b.variantId ? 1 : 0)
  );
}

function validateRows(
  list: readonly PublicAssociation[],
  order: ReadonlyMap<string, number>,
  stratifications: ReadonlyMap<string, string>,
): void {
  for (const row of list) {
    if (!order.has(row.stratum ?? PUBLIC_COHORT)) throw new InvalidPublicData();
    if (row.stratum && row.stratification && stratifications.get(row.stratum) !== row.stratification)
      throw new InvalidPublicData();
  }
}

function buildBaseCatalogEntry(
  dataset: Dataset,
  rows: readonly PublicAssociation[],
  groups: Awaited<ReturnType<typeof publicStrata>>,
  order: ReadonlyMap<string, number>,
  stratifications: ReadonlyMap<string, string>,
): BaseCatalogEntry {
  validateRows(rows, order, stratifications);
  const rowsByTrait = new Map<string, PublicAssociation[]>();
  const series: PhewebSeries[] = rows.map((row) => {
    const trait = row.phenocode!;
    const phenocode = row.stratification ? `${trait}.${row.stratification}` : trait;
    const ancestry = row.stratum ?? PUBLIC_COHORT;
    const best = publicLocus(row);
    const rawList = rowsByTrait.get(trait);
    if (rawList) rawList.push(row);
    else rowsByTrait.set(trait, [row]);
    return {
      phenocode,
      trait,
      ancestry,
      traitLabel: row.label ?? trait,
      category: row.category,
      numSamples: row.samples,
      numCases: row.cases,
      numControls: row.controls,
      numPeaks: row.peaks ?? 0,
      secondaryNumPeaks: 0,
      candidateCountSupplied: false,
      gcLambdaAtHundredth: row.lambdaHundred,
      lambdaGC: null,
      numVariantsTested: null,
      best,
      bestEffect: best
        ? {
            beta: row.beta,
            se: row.se,
            af: row.af,
          }
        : null,
      ...(row.sourceTest ? { sourceTest: row.sourceTest } : {}),
    };
  });
  for (const list of rowsByTrait.values()) {
    if (list.length > 1) {
      list.sort((a, b) => (order.get(a.stratum ?? PUBLIC_COHORT) ?? 0) - (order.get(b.stratum ?? PUBLIC_COHORT) ?? 0));
    }
  }
  series.sort((a, b) => (order.get(a.ancestry) ?? 0) - (order.get(b.ancestry) ?? 0));
  const byTrait = new Map<string, PhewebSeries[]>();
  const byPhenocode = new Map<string, PhewebSeries>();
  const seriesIndexByPhenocode = new Map<string, number>();
  for (let i = 0; i < series.length; i += 1) {
    const row = series[i];
    const list = byTrait.get(row.trait) ?? [];
    if (list.some((other) => other.ancestry === row.ancestry)) throw new InvalidPublicData();
    list.push(row);
    byTrait.set(row.trait, list);
    byPhenocode.set(row.phenocode, row);
    seriesIndexByPhenocode.set(row.phenocode, i);
  }
  const categories = new Map<string, number>();
  for (const list of byTrait.values()) {
    const category = list[0].category;
    if (category) categories.set(category, (categories.get(category) ?? 0) + 1);
  }
  const release = getDatasetProvenance(dataset);
  const catalog: PhewebCatalog = {
    releaseId: release.releaseId,
    releaseKind: release.releaseKind,
    ancestriesStamp: dataset.id,
    ancestries: groups,
    series,
    traits: [...byTrait].map(([trait, list]) => ({
      trait,
      traitLabel: list[0].traitLabel,
      category: list[0].category,
      ancestries: list.map((row) => row.ancestry),
    })),
    topHits: [],
    categories,
    byPhenocode,
    byTrait,
  };
  return { catalog, rowsByTrait, seriesIndexByPhenocode };
}

function overlayTraitCatalog(
  baseEntry: BaseCatalogEntry,
  trait: string | undefined,
  plotStratum: string,
  plot: PublicManhattan | null,
  qqByStratum: ReadonlyMap<string, { count: number | null; lambda: number | null }>,
): PhewebCatalog {
  if (!plot && qqByStratum.size === 0) return baseEntry.catalog;
  const reportedPeaks =
    plot?.variants.filter(
      (row) => row.peak && row.pval !== null && row.pval <= PEAK_PVAL_THRESHOLD,
    ) ?? [];
  const topHits =
    plot && trait
      ? reportedPeaks
          .map((row) => publicHit(row, trait))
          .filter((row): row is PhewebTopHit => row !== null)
      : [];
  if (topHits.length > 1) topHits.sort(compareTopHits);
  const strongestHit = new Map<string, PhewebTopHit>();
  for (const hit of topHits) {
    const key = `${hit.phenocode}\0${hit.ancestry}\0${hit.variantId}`;
    if (!strongestHit.has(key)) strongestHit.set(key, hit);
  }
  const strongestPlotVariantByStratum = new Map<string, PublicAssociation>();
  if (plot) {
    for (const row of plot.variants) {
      // publicLocus's own null test, without building a locus for every plotted variant.
      if (row.pval === null || !row.chrom || row.pos === null || !row.ref || !row.alt) continue;
      const stratum = row.stratum ?? PUBLIC_COHORT;
      const existing = strongestPlotVariantByStratum.get(stratum);
      if (!existing || row.pval < existing.pval!) {
        strongestPlotVariantByStratum.set(stratum, row);
      }
    }
  }
  const baseTraitSeries = trait ? baseEntry.catalog.byTrait.get(trait) : undefined;
  if (!trait || !baseTraitSeries || baseTraitSeries.length === 0) {
    return topHits.length > 0 ? { ...baseEntry.catalog, topHits } : baseEntry.catalog;
  }
  let anyChanged = false;
  const updatedTraitSeries = baseTraitSeries.map((entry) => {
    const plotSeries = entry.ancestry === plotStratum;
    const seriesQq = qqByStratum.get(entry.ancestry) ?? null;
    // Some upstreams (e.g. FinnGen `/api/phenos`) omit per-trait lead variants
    // in the catalog list; derive the lead locus from the loaded Manhattan plot
    // so the phenotype summary bar and About table accurately reflect evidence.
    const derivedLeadHit =
      entry.best === null && plot && plotSeries
        ? topHits.find((hit) => hit.ancestry === entry.ancestry) ?? null
        : null;
    const derivedLeadRow =
      entry.best === null && plot && plotSeries && !derivedLeadHit
        ? strongestPlotVariantByStratum.get(entry.ancestry) ?? null
        : null;
    const best =
      entry.best ??
      (derivedLeadHit
        ? {
            variantId: derivedLeadHit.variantId,
            chrom: derivedLeadHit.chrom,
            pos: derivedLeadHit.pos,
            ref: derivedLeadHit.ref,
            alt: derivedLeadHit.alt,
            pval: derivedLeadHit.pval,
            rsids: derivedLeadHit.rsids,
            nearestGenes: derivedLeadHit.nearestGenes,
          }
        : derivedLeadRow
          ? publicLocus(derivedLeadRow)
          : null);
    const effect = best
      ? strongestHit.get(`${entry.phenocode}\0${entry.ancestry}\0${best.variantId}`) ?? derivedLeadHit
      : null;
    const secondaryNumPeaks = plot && plotSeries ? reportedPeaks.length : 0;
    const candidateCountSupplied = plot !== null && plotSeries;
    const lambdaGC = seriesQq?.lambda ?? null;
    const numVariantsTested = seriesQq?.count ?? null;
    const bestEffect =
      best && effect
        ? {
            beta: effect.beta ?? entry.bestEffect?.beta ?? null,
            se: effect.se ?? entry.bestEffect?.se ?? null,
            af: effect.af ?? entry.bestEffect?.af ?? null,
          }
        : best && derivedLeadRow
          ? {
              beta: derivedLeadRow.beta,
              se: derivedLeadRow.se,
              af: derivedLeadRow.af,
            }
          : entry.bestEffect;
    const plotSourceTest =
      plot && plotSeries
        ? (plot.variants.find((row) => row.sourceTest === "ADD-CONDTL")?.sourceTest ??
          plot.variants.find((row) => row.sourceTest)?.sourceTest ??
          null)
        : null;
    const sourceTest = entry.sourceTest ?? plotSourceTest;
    if (
      best === entry.best &&
      secondaryNumPeaks === entry.secondaryNumPeaks &&
      candidateCountSupplied === entry.candidateCountSupplied &&
      lambdaGC === entry.lambdaGC &&
      numVariantsTested === entry.numVariantsTested &&
      bestEffect === entry.bestEffect &&
      sourceTest === (entry.sourceTest ?? null)
    ) {
      return entry;
    }
    anyChanged = true;
    return {
      ...entry,
      best,
      secondaryNumPeaks,
      candidateCountSupplied,
      lambdaGC,
      numVariantsTested,
      bestEffect,
      ...(sourceTest ? { sourceTest } : {}),
    };
  });
  if (!anyChanged) {
    return topHits.length > 0 ? { ...baseEntry.catalog, topHits } : baseEntry.catalog;
  }
  const series = baseEntry.catalog.series.slice();
  const phenocodeOverrides = new Map<string, PhewebSeries>();
  for (const entry of updatedTraitSeries) {
    const index = baseEntry.seriesIndexByPhenocode.get(entry.phenocode);
    if (index !== undefined) series[index] = entry;
    phenocodeOverrides.set(entry.phenocode, entry);
  }
  const byTrait = new OverlayMap<string, readonly PhewebSeries[]>(
    baseEntry.catalog.byTrait,
    new Map([[trait, updatedTraitSeries]]),
  );
  const byPhenocode = new OverlayMap<string, PhewebSeries>(
    baseEntry.catalog.byPhenocode,
    phenocodeOverrides,
  );
  return {
    ...baseEntry.catalog,
    series,
    topHits,
    byPhenocode,
    byTrait,
  };
}

async function loadPublicDataset<T>(
  dataset: Dataset,
  view: readonly string[],
  run: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const section = view[0];
  const pheweb2 = dataset.publicApi === "pheweb2";
  const supportsTopHits = datasetCapabilities(dataset).topHits;
  // Catalog pages and association views need phenotype definitions. A gene
  // summary, top-hits listing, autocomplete or disabled annotation endpoint
  // already has its own source and must not wait for unrelated endpoints.
  const needsCatalog =
    !section ||
    ["phenotypes", "pheno", "variant", "region"].includes(section) ||
    (section === "api" && view[1] === "region" && view[2] === "association") ||
    (pheweb2 && section === "gene");
  const skipQq = section === "pheno" && (view[3] === "manhattan" || view[3] === "manhattan-only");
  // For single-stratum public datasets (PheWeb 1 and FinnGen) when a stratum is named,
  // Manhattan and QQ endpoints do not depend on `publicPhenotypes` or `publicStrata`,
  // so launch them concurrently to eliminate the cold 2-stage waterfall.
  const speculativeSingleStratumPheno =
    section === "pheno" &&
    !pheweb2 &&
    typeof view[1] === "string" &&
    view[1].length > 0 &&
    typeof view[2] === "string" &&
    view[2].length > 0;
  const loadQq = async (
    phenocode: string,
    stratification?: string,
  ): Promise<{ summary: PublicQqSummary | null; status: PublicQqStatus }> => {
    try {
      const summary = signal
        ? await publicQqSummary(dataset, phenocode, stratification, signal)
        : await publicQqSummary(dataset, phenocode, stratification);
      return { summary, status: "ready" };
    } catch (error) {
      if (error instanceof InvalidPublicData) {
        return { summary: null, status: "invalid" };
      }
      if (error instanceof PublicSourceError && error.reason === "not_found") {
        return { summary: null, status: "not_found" };
      }
      return { summary: null, status: "unavailable" };
    }
  };
  const [rows, sourceHits, geneRows, groups, geneAnnotation, speculativePlot, speculativeQq] = await Promise.all([
    needsCatalog ? (signal ? publicPhenotypes(dataset, signal) : publicPhenotypes(dataset)) : [],
    section === "top-hits" && supportsTopHits ? (signal ? publicTopHits(dataset, signal) : publicTopHits(dataset)) : [],
    view[0] === "gene" ? (signal ? publicGene(dataset, view[1], signal) : publicGene(dataset, view[1])) : null,
    signal ? publicStrata(dataset, signal) : publicStrata(dataset),
    section === "gene" ? (signal ? publicGeneAnnotation(dataset, view[1], signal) : publicGeneAnnotation(dataset, view[1])).catch(() => null) : null,
    speculativeSingleStratumPheno
      ? settle(
          captureIsolated(() =>
            signal ? publicManhattan(dataset, view[1], undefined, signal) : publicManhattan(dataset, view[1]),
          ),
        )
      : null,
    speculativeSingleStratumPheno && !skipQq ? captureIsolated(() => loadQq(view[1])) : null,
  ]);
  const order = new Map(groups.map((group, index) => [group.id, index]));
  const stratifications = new Map<string, string>();
  for (const group of groups) {
    if (group.sourceCode !== undefined) stratifications.set(group.id, group.sourceCode);
  }
  const canUseBaseCatalog = needsCatalog && rows.length > 0 && sourceHits.length === 0;
  if (canUseBaseCatalog) {
    if (geneRows) validateRows(geneRows, order, stratifications);
    const baseCacheKey = `${dataset.id}|${dataset.url}|${dataset.publicApi}|${dataset.genomeBuild ?? ""}|${groups
      .map((g) => `${g.id}:${g.label}:${g.pooled}:${g.sourceCode ?? ""}`)
      .join(",")}`;
    let byKey = baseCatalogCache.get(rows);
    let baseEntry = byKey?.get(baseCacheKey);
    if (!baseEntry) {
      baseEntry = buildBaseCatalogEntry(dataset, rows, groups, order, stratifications);
      if (!byKey) baseCatalogCache.set(rows, byKey = new Map());
      byKey.set(baseCacheKey, baseEntry);
    }
    if (section !== "pheno" && section !== "region") {
      return storage().run({
        dataset,
        catalog: baseEntry.catalog,
        plot: null,
        qq: null,
        qqStatus: "not_found",
        geneRows,
        geneAnnotation,
        stratifications,
        plotTrait: undefined,
        plotStratum: PUBLIC_COHORT,
      }, run);
    }
    const trait = view[1];
    const traitRows = trait ? (baseEntry.rowsByTrait.get(trait) ?? []) : [];
    const hasAnyLocus = traitRows.some((row) => publicLocus(row) !== null);
    const hasEvidence = (row: PublicAssociation) => (hasAnyLocus ? publicLocus(row) !== null : row.pval !== null);
    const manhattanOnly = section === "pheno" && view[3] === "manhattan-only";
    const requested = manhattanOnly
      ? traitRows.find((row) => (row.stratum ?? PUBLIC_COHORT) === view[2])
      : view[2]
        ? traitRows.find((row) => (row.stratum ?? PUBLIC_COHORT) === view[2] && hasEvidence(row))
        : undefined;
    const selected = manhattanOnly
      ? requested
      : requested ?? traitRows.find(hasEvidence) ?? traitRows[0];
    const plotStratum = selected?.stratum ?? PUBLIC_COHORT;
    const loadPlot = section === "pheno" && selected !== undefined;
    // FinnGen `/api/phenos` omits per-trait lead variants (`pval` is always null),
    // so every cataloged FinnGen trait row still carries QQ and regional summaries.
    const regionQqRows =
      section === "region"
        ? dataset.publicApi === "finngen"
          ? traitRows
          : traitRows.filter((row) => row.pval !== null)
        : [];
    const regionWindowHint = section === "region" && typeof view[2] === "string" ? parsePublicRegion(view[2]) : null;
    const regionAsked = section === "region" && typeof view[3] === "string" && view[3].length > 0 ? view[3] : null;
    const regionTarget = regionQqRows.length > 0
      ? (regionAsked ? traitRows.find((row) => (row.stratum ?? PUBLIC_COHORT) === regionAsked && hasEvidence(row)) : undefined)
        ?? traitRows.find(hasEvidence)
        ?? regionQqRows[0]
      : undefined;

    let plot: PublicManhattan | null = null;
    let qqResult: { summary: PublicQqSummary | null; status: PublicQqStatus } = {
      summary: null,
      status: "not_found",
    };
    let regionQqEntries: readonly (readonly [string, PublicQqSummary | null])[] = [];

    if (loadPlot && speculativePlot !== null) {
      if (!speculativePlot.ok) throw speculativePlot.error;
      for (const receipt of speculativePlot.value.receipts) recordSourceReceipt(receipt);
      plot = speculativePlot.value.value;
      if (!skipQq) {
        if (speculativeQq !== null) {
          for (const receipt of speculativeQq.receipts) recordSourceReceipt(receipt);
          qqResult = speculativeQq.value;
        } else {
          qqResult = await loadQq(trait, selected?.stratification);
        }
      }
    } else if (loadPlot || regionQqRows.length > 0 || (regionWindowHint && regionTarget)) {
      [plot, qqResult, regionQqEntries] = await Promise.all([
        loadPlot
          ? (signal ? publicManhattan(dataset, trait, selected?.stratification, signal) : publicManhattan(dataset, trait, selected?.stratification))
          : null,
        loadPlot && !skipQq
          ? loadQq(trait, selected?.stratification)
          : Promise.resolve<{ summary: PublicQqSummary | null; status: PublicQqStatus }>({
              summary: null,
              status: "not_found",
            }),
        regionQqRows.length > 0
          ? Promise.all(
              regionQqRows.map(async (row) => [
                row.stratum ?? PUBLIC_COHORT,
                await (signal
                  ? publicQqSummary(dataset, trait, row.stratification, signal)
                  : publicQqSummary(dataset, trait, row.stratification)
                ).catch(() => null),
              ] as const),
            )
          : Promise.resolve([]),
        // Warm the regional association payload in parallel with QQ outside the caller's provenance
        // scope so an unused stratum never pollutes ResultSnapshot.sources; public-http still records
        // the receipt via deliver(cached) when the page actually consumes the region.
        regionWindowHint && regionTarget
          ? withoutProvenanceCapture(() =>
              signal
                ? publicRegion(dataset, trait, regionWindowHint, regionTarget.stratification, signal)
                : publicRegion(dataset, trait, regionWindowHint, regionTarget.stratification),
            ).catch(() => null)
          : Promise.resolve(null),
      ]);
    }
    const qq = qqResult.summary;
    const qqStatus = qqResult.status;
    const qqByStratum = new Map<string, { count: number | null; lambda: number | null }>();
    if (qq) qqByStratum.set(plotStratum, qq);
    for (const [stratum, summary] of regionQqEntries) {
      if (summary) qqByStratum.set(stratum, summary);
    }
    const catalog = overlayTraitCatalog(baseEntry, trait, plotStratum, plot, qqByStratum);
    return storage().run({
      dataset,
      catalog,
      plot,
      qq,
      qqStatus,
      geneRows,
      geneAnnotation,
      stratifications,
      plotTrait: section === "pheno" ? trait : undefined,
      plotStratum,
    }, run);
  }
  validateRows(rows, order, stratifications);
  validateRows(sourceHits, order, stratifications);
  if (geneRows) validateRows(geneRows, order, stratifications);
  const topHits = sourceHits
    .map((row) => publicHit(row))
    .filter((row): row is PhewebTopHit => row !== null);
  topHits.sort(compareTopHits);
  const release = getDatasetProvenance(dataset);
  const catalog: PhewebCatalog = {
    releaseId: release.releaseId,
    releaseKind: release.releaseKind,
    ancestriesStamp: dataset.id,
    ancestries: groups,
    series: [],
    traits: [],
    topHits,
    categories: new Map(),
    byPhenocode: new Map(),
    byTrait: new Map(),
  };
  return storage().run({
    dataset,
    catalog,
    plot: null,
    qq: null,
    qqStatus: "not_found",
    geneRows,
    geneAnnotation,
    stratifications,
    plotTrait: section === "pheno" ? view[1] : undefined,
    plotStratum: PUBLIC_COHORT,
  }, run);
}

/** Scope only a server data load. Render returned page models outside this callback. */
export function withDatasetData<T>(
  dataset: Dataset,
  view: readonly string[],
  load: () => Promise<T>,
  options?: { signal?: AbortSignal },
): Promise<T> {
  return dataset.source === "public" ? withPublicDataset(dataset, view, load, options) : captureProvenance(load);
}
