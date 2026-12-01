import "server-only";

import { sourceAf, sourceMaf } from "@/lib/association-filters/frequency";
import { classifyVariant } from "@/lib/association-filters/variant-class";

import type { FilteredManhattanSourceDto } from "@/lib/plots/source-contracts";
import type { ManhattanSourcePoint } from "@/lib/plots/source-contracts";
import type { GeneLocusSourceResult } from "./gene-locus";
import type { PhewasSourceResult } from "./phewas";
import type { SeriesRow } from "./tabix";
import type { Dataset } from "@/lib/datasets";
import { chromosomeLengths } from "@/lib/genomics/genome-build";
import { canonicalVariantId, parseDecodedVariantId, type ParsedVariant } from "@/lib/variants";
import { GENOME_WIDE_SIG, PEAK_PVAL_THRESHOLD } from "@/lib/constants";
import { publicLocus, type PublicDatasetContext } from "./dataset-context";
import { PublicSourceError } from "./public-http";
import { publicManhattan, publicRegion, publicVariant } from "./public-source";
import { InvalidPublicData, PUBLIC_COHORT, publicLabels, type PublicAssociation, type PublicManhattan } from "./public-model";
import { scientificDigest } from "./provenance";

function hasSeries(context: PublicDatasetContext, trait: string, ancestry: string): boolean {
  return context.catalog.byTrait.get(trait)?.some((row) => row.ancestry === ancestry) ?? false;
}

export function publicSeriesRow(row: PublicAssociation): SeriesRow | null {
  const locus = publicLocus(row);
  if (!locus) return null;
  const caseAf = row.caseAf !== undefined ? sourceAf(row.caseAf) : null;
  const controlAf = row.controlAf !== undefined ? sourceAf(row.controlAf) : null;
  const extraStats =
    caseAf !== null || controlAf !== null
      ? {
          ...(caseAf !== null ? { case_af: caseAf } : {}),
          ...(controlAf !== null ? { control_af: controlAf } : {}),
        }
      : undefined;
  return {
    ...locus,
    beta: row.beta,
    se: row.se,
    af: sourceAf(row.af),
    maf: sourceMaf(row.maf),
    consequence: row.consequence,
    numSamples: row.samples,
    ...(row.sourceTest !== undefined ? { sourceTest: row.sourceTest } : {}),
    ...(extraStats ? { extraStats } : {}),
  };
}

/**
 * Cached SeriesRow[] derived from an immutable cached PublicAssociation[] array.
 * Keeps array identity stable across repeat regional loads and `/api/region/ld`,
 * so `payloadDigests` (WeakMap in `provenance.ts`) gets a 100% cache hit and LD
 * joins skip re-mapping thousands of rows.
 */
const cachedPublicSeriesRows = new WeakMap<readonly PublicAssociation[], SeriesRow[]>();

export async function publicSeriesRegion(
  context: PublicDatasetContext,
  trait: string,
  ancestry: string,
  chrom: string,
  start: number,
  end: number,
  signal?: AbortSignal,
): Promise<SeriesRow[] | null> {
  if (!hasSeries(context, trait, ancestry)) return null;
  const rows = signal
    ? await publicRegion(context.dataset, trait, {
        chrom,
        start,
        end,
      }, context.stratifications?.get(ancestry), signal)
    : await publicRegion(context.dataset, trait, {
        chrom,
        start,
        end,
      }, context.stratifications?.get(ancestry));
  let seriesRows = cachedPublicSeriesRows.get(rows);
  if (!seriesRows) {
    seriesRows = rows
      .map(publicSeriesRow)
      .filter((row): row is SeriesRow => row !== null);
    cachedPublicSeriesRows.set(rows, seriesRows);
  }
  return seriesRows;
}

export async function publicSeriesVariant(
  context: PublicDatasetContext,
  trait: string,
  ancestry: string,
  variant: ParsedVariant,
): Promise<SeriesRow | null> {
  if (!hasSeries(context, trait, ancestry)) return null;
  let source: Awaited<ReturnType<typeof publicVariant>>;
  try {
    source = await publicVariant(
      context.dataset,
      `${variant.chrom}-${variant.pos}-${variant.ref}-${variant.alt}`,
      context.stratifications?.get(ancestry),
    );
  } catch (error) {
    if (error instanceof PublicSourceError && error.reason === "not_found")
      return null;
    throw error;
  }
  const row = source.rows.find((row) => row.phenocode === trait);
  return row
    ? publicSeriesRow({
        ...row,
        ...variant,
        rsids: source.identity.rsids,
        genes: source.identity.genes,
      })
    : null;
}

/**
 * One variant asked of each analysis group, in group order. A variant can be absent in one group
 * but present in another, so a group answering 404 is left out; any other failure fails the whole
 * lookup rather than being presented as scientifically missing results.
 */
export async function publicVariantByGroup<G>(
  dataset: Dataset,
  id: string,
  groups: readonly G[],
  sourceCode: (group: G) => string | undefined,
  signal?: AbortSignal,
): Promise<{ group: G; found: Awaited<ReturnType<typeof publicVariant>> }[]> {
  const results = await Promise.all(groups.map(async (group) => {
    const code = sourceCode(group);
    try {
      return { group, found: await (signal ? publicVariant(dataset, id, code, signal) : publicVariant(dataset, id, code)) };
    } catch (error) {
      if (error instanceof PublicSourceError && error.reason === "not_found") return null;
      throw error;
    }
  }));
  return results.filter((entry) => entry !== null);
}

export async function publicPhewas(
  context: PublicDatasetContext,
  variant: ParsedVariant,
  signal?: AbortSignal,
): Promise<PhewasSourceResult> {
  const id = `${variant.chrom}-${variant.pos}-${variant.ref}-${variant.alt}`;
  const supplied = await publicVariantByGroup(
    context.dataset, id, context.catalog.ancestries, (group) => context.stratifications?.get(group.id), signal,
  );
  if (supplied.length === 0) return { status: "variant_not_found" };
  // A variant identity has no p-value: associations live in its phenotype rows.
  const identity = supplied[0].found.identity;
  const byGroup = new Map(supplied.map(({ group, found }) => [group.id,
    new Map(found.rows.map((row) => [row.phenocode, row]))]));
  return {
    status: "ready",
    ancestries: context.catalog.ancestries,
    variant: {
      variant_id: canonicalVariantId(variant),
      ...variant,
      gene_name: publicLabels(identity.genes)[0] ?? null,
      rsids: publicLabels(identity.rsids),
      consequence: identity.consequence,
    },
    rows: context.catalog.traits.map((trait) => {
      const traitConsequence = [...byGroup.values()].map((group) => group.get(trait.trait)?.consequence)
        .find((value) => value != null);
      const stats = Object.fromEntries(context.catalog.ancestries.map((group) => {
        const row = byGroup.get(group.id)?.get(trait.trait);
        const series = context.catalog.byTrait.get(trait.trait)?.find((entry) => entry.ancestry === group.id);
        const suppliedRow = row?.pval != null;
        const seriesMatchesSamples =
          row?.samples == null ||
          (series?.numSamples != null && row.samples === series.numSamples) ||
          (series?.numCases != null && series?.numControls != null && row.samples === series.numCases + series.numControls);
        return [group.id, {
          ...(row?.sourceTest !== undefined ? { sourceTest: row.sourceTest } : {}),
          pval: row?.pval ?? null,
          beta: row?.beta ?? null,
          se: row?.se ?? null,
          af: sourceAf(row?.af),
          maf: sourceMaf(row?.maf),
          num_samples: suppliedRow ? (row.samples ?? series?.numSamples ?? null) : null,
          num_cases: suppliedRow ? (row.cases ?? (seriesMatchesSamples ? (series?.numCases ?? null) : null)) : null,
          num_controls: suppliedRow ? (row.controls ?? (seriesMatchesSamples ? (series?.numControls ?? null) : null)) : null,
        }];
      }));
      return {
        trait: trait.trait,
        trait_label: trait.traitLabel,
        category: trait.category,
        gene_name: publicLabels(identity.genes)[0] ?? null,
        consequence: traitConsequence ?? identity.consequence,
        num_ancestries_tested: Object.values(stats).filter((row) => row.pval !== null).length,
        stats,
      };
    }),
  };
}

export function publicGeneSource(
  context: PublicDatasetContext,
): GeneLocusSourceResult {
  const rows = (context.geneRows ?? []).flatMap((row) =>
    row.phenocode && row.pval !== null
      ? [
          {
            trait: row.phenocode,
            trait_label: row.label,
            ancestry: row.stratum ?? PUBLIC_COHORT,
            best_pval: row.pval,
            best_variant_id: publicLocus(row)?.variantId ?? null,
            beta: row.beta,
            se: row.se,
            af: sourceAf(row.af),
            consequence: row.consequence,
          },
        ]
      : [],
  );
  if (rows.length === 0) return { status: "empty", gene: context.geneAnnotation ?? null };
  rows.sort((a, b) => a.best_pval - b.best_pval || a.trait.localeCompare(b.trait) || a.ancestry.localeCompare(b.ancestry));
  return { status: "ready", gene: context.geneAnnotation ?? null, rows, exactCount: rows.length };
}

export type PublicFocusStatus =
  | { readonly status: "not_requested" }
  | { readonly status: "ready"; readonly requestedVariantId: string; readonly retainedInPlot: boolean }
  | { readonly status: "unavailable"; readonly code: "variant_not_found"; readonly requestedVariantId: string };

/**
 * Resolve a single non-table `?focus=` variant for public `?plot=qq` without
 * building or serializing the full Manhattan workspace. Checks the already-loaded
 * `context.plot.variants` first (zero extra network calls), falling back to a
 * single `publicVariant` lookup only when absent from the plotted summary.
 */
export async function publicFocusVariant(
  context: PublicDatasetContext,
  trait: string,
  ancestry: string,
  focus: string,
): Promise<{
  row: SeriesRow | null;
  sig: number | null;
  focusStatus: PublicFocusStatus;
}> {
  const parsedFocus = parseDecodedVariantId(focus);
  if (!parsedFocus) {
    return {
      row: null,
      sig: null,
      focusStatus: { status: "unavailable", code: "variant_not_found", requestedVariantId: focus },
    };
  }
  const normalizedFocus = canonicalVariantId(parsedFocus);
  if (
    context.plot &&
    context.plotTrait === trait &&
    (!context.plotStratum || context.plotStratum === ancestry)
  ) {
    const plotted = context.plot.variants.find(
      (candidate) => publicLocus(candidate)?.variantId === normalizedFocus,
    );
    if (plotted) {
      const row = publicSeriesRow(plotted);
      if (row) {
        const isPeak = plotted.peak && row.pval <= PEAK_PVAL_THRESHOLD;
        return {
          row,
          sig: isPeak ? plotted.numSignificantInPeak : null,
          focusStatus: { status: "ready", requestedVariantId: normalizedFocus, retainedInPlot: true },
        };
      }
    }
  }
  if (!context.catalog) {
    return { row: null, sig: null, focusStatus: { status: "not_requested" } };
  }
  try {
    const row = await publicSeriesVariant(context, trait, ancestry, parsedFocus);
    if (!row) {
      return {
        row: null,
        sig: null,
        focusStatus: { status: "unavailable", code: "variant_not_found", requestedVariantId: normalizedFocus },
      };
    }
    return {
      row,
      sig: null,
      focusStatus: { status: "ready", requestedVariantId: normalizedFocus, retainedInPlot: false },
    };
  } catch (error) {
    if (error instanceof PublicSourceError) {
      return {
        row: null,
        sig: null,
        focusStatus:
          error.reason === "not_found"
            ? { status: "unavailable", code: "variant_not_found", requestedVariantId: normalizedFocus }
            : { status: "not_requested" },
      };
    }
    if (error instanceof InvalidPublicData) {
      return { row: null, sig: null, focusStatus: { status: "not_requested" } };
    }
    throw error;
  }
}

/**
 * Memoize FilteredManhattanSourceDto per immutable cached PublicManhattan object
 * so `payloadDigests` (WeakMap in `provenance.ts`) gets a 100% cache hit instead
 * of re-hashing the full Manhattan DTO via SHA-256 on every request/export.
 */
const cachedPublicManhattanDto = new WeakMap<PublicManhattan, Map<string, FilteredManhattanSourceDto>>();

export async function publicFilteredManhattan(
  context: PublicDatasetContext,
  trait: string,
  ancestry: string,
  preset: string,
  consequence: string,
  signal?: AbortSignal,
): Promise<FilteredManhattanSourceDto | null> {
  if (!hasSeries(context, trait, ancestry)) return null;
  if (
    preset !== "all:all" ||
    consequence !== "all" ||
    !context.dataset.genomeBuild
  )
    throw Object.assign(
      new Error("Full-series data is not supplied by this public summary."),
      { code: "CONSEQUENCE_ANNOTATIONS_UNAVAILABLE" },
    );
  const plot = context.plot && context.plotTrait === trait && (!context.plotStratum || context.plotStratum === ancestry)
    ? context.plot
    : signal
      ? await publicManhattan(context.dataset, trait, context.stratifications?.get(ancestry), signal)
      : await publicManhattan(context.dataset, trait, context.stratifications?.get(ancestry));
  const cacheKey = `${context.catalog.releaseId}|${context.dataset.id}|${context.dataset.publicApi}|${context.dataset.genomeBuild}|${context.dataset.name}|${trait}|${ancestry}|${preset}|${consequence}`;
  let byKey = cachedPublicManhattanDto.get(plot);
  const cached = byKey?.get(cacheKey);
  if (cached) return cached;
  const unique = new Map<string, ManhattanSourcePoint>();
  for (const row of plot.variants) {
    const value = publicSeriesRow(row);
    if (!value) continue;
    const id = canonicalVariantId(value);
    const isPeak = row.peak && value.pval <= PEAK_PVAL_THRESHOLD;
    const point: ManhattanSourcePoint = {
      ...value,
      recordId: id,
      associationId: null,
      q: value.pval === 0 ? 323 : Math.min(323, -Math.log10(value.pval)),
      geneName: value.nearestGenes[0] ?? null,
      isPeak,
      significantInPeak: isPeak ? row.numSignificantInPeak : null,
    };
    const existing = unique.get(id);
    // A trait/group/variant may carry different main-effect models. A plotted
    // summary cannot silently choose the last model or conflicting estimate.
    if (existing && scientificDigest(existing) !== scientificDigest(point)) throw new InvalidPublicData();
    if (!existing) unique.set(id, point);
  }
  const points = [...unique.values()];
  const peaks: ManhattanSourcePoint[] = [];
  const unbinned: ManhattanSourcePoint[] = [];
  let missingAf = 0;
  let snvVariants = 0, indelVariants = 0, otherVariants = 0;
  let genomeWideRepresentatives = 0;
  for (const row of points) {
    if (row.isPeak) {
      peaks.push(row);
      if (row.pval <= GENOME_WIDE_SIG) genomeWideRepresentatives += 1;
    } else {
      unbinned.push(row);
    }
    if (row.af === null) missingAf += 1;
    const kind = classifyVariant(row.ref, row.alt);
    if (kind === "snv") snvVariants += 1;
    else if (kind === "indel") indelVariants += 1;
    else otherVariants += 1;
  }
  const algorithmVersion =
    context.dataset.publicApi === "pheweb2"
      ? "public-pheweb2-summary-v1"
      : context.dataset.publicApi === "finngen"
        ? "public-finngen-summary-v1"
        : "public-pheweb-summary-v1";
  const dto: FilteredManhattanSourceDto = {
    algorithmVersion,
    manhattan: {
      recordUnit: "association_records",
      releaseId: context.catalog.releaseId,
      genomeBuild: context.dataset.genomeBuild,
      cohort: context.dataset.name,
      trait,
      ancestry,
      chromosomes: Object.entries(
        chromosomeLengths(context.dataset.genomeBuild),
      ).map(([name, length]) => ({ name, length })),
      parameters: {
        peakAlgorithmVersion: "public-source-reported",
        positionBinBp: 3_000_000,
        qBuckets: [],
      },
      counts: {
        testedVariants: points.length,
        binnedVariants: 0,
        displayedPeaks: peaks.length,
        displayedUnbinned: unbinned.length,
        representatives: peaks.length,
        secondaryRepresentatives: peaks.length,
        genomeWideRepresentatives,
      },
      peaks,
      unbinned,
      densityBins: [],
      summaryBins: plot.bins,
    },
    filter: {
      frequencyBasis: "source_af",
      publicSummary: true,
      preset: "all:all",
      variantClass: "all",
      consequenceCategory: "all",
      consequenceAvailable: false,
      afBand: { id: "all", min: null, max: null, includeMax: null },
      nullAfPolicy: "included",
      counts: {
        sourceVariants: points.length,
        eligibleVariants: points.length,
        excludedVariants: 0,
        eligibleDistinctLoci: points.length,
        snvVariants,
        indelVariants,
        otherVariants,
        sourceNullAfVariants: missingAf,
        eligibleNullAfVariants: missingAf,
      },
    },
  };
  if (!byKey) cachedPublicManhattanDto.set(plot, byKey = new Map());
  byKey.set(cacheKey, dto);
  return dto;
}
