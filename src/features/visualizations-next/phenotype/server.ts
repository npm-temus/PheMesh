import "server-only";

import { P_VALUE_FLOOR, createVisualizationMetadata, requireGenomeBuild, type CapabilityResult, type SearchParamRecord, type VisualizationMetadata, type VisualizationWarning } from "@/features/visualizations-next/contracts";
import { canonicalizeVisualizationSearchParams } from "@/features/visualizations-next/url-state";
import {
  GENOME_WIDE_P_VALUE,
  PEAK_CANDIDATE_P_VALUE,
  P_VALUE_FLOOR_Q,
  type ManhattanModel,
  type ManhattanPointModel,
  type ManhattanSourceDto,
  type ManhattanVariantEvidence,
} from "@/features/visualizations-next/phenotype/manhattan/contracts";
import { buildManhattanModel, detectPartialGenomeCoverage, focusManhattanModel, type PartialGenomeCoverage } from "@/features/visualizations-next/phenotype/manhattan/manhattan-model";
import { isAtPValueFloor } from "@/lib/pvalues";
import type { FilteredManhattanSourceDto, FilteredWorkspaceData } from "@/features/visualizations-next/phenotype/filtered/contracts";
import { variantMatchesAfFilterPreset, type AfFilterPresetId } from "@/lib/association-filters/presets";
import type { QqSourceDto, QqWorkspaceData } from "@/features/visualizations-next/phenotype/qq/contracts";
import { buildQqModel } from "@/features/visualizations-next/phenotype/qq/qq-model";
import type { Ancestry } from "@/lib/constants";
import { normalizeConsequenceCategory, type ConsequenceCategory } from "@/lib/consequences";
import { filteredManhattanSource, qqSource } from "@/lib/pheweb/plots";
import { getAncestries } from "@/lib/pheweb/queries";
import {
  seriesVariantEvidence,
  type SeriesVariantEvidenceResult,
} from "@/lib/pheweb/tabix";
import { PublicSourceError } from "@/lib/pheweb/public-http";
import { canonicalVariantId, parseDecodedVariantId } from "@/lib/variants";
import type { Dataset } from "@/lib/datasets";
import { buildResultSnapshot } from "@/lib/pheweb/provenance";
import { datasetIdentity, filteredResultSnapshot } from "@/lib/pheweb/result-snapshots";
import { readAfFilterState } from "./filtered/filter-state";


/**
 * The plot sources now come from a SCAN of the series file, not from a
 * precomputed artifact.
 *
 * PheWeb ships `manhattan/*.json` and `qq/*.json`, but neither carries the
 * per-bin counts, the 15 filter presets, or the per-stratum QQ intervals the QQ
 * chart draws — see `src/lib/pheweb/series-scan.ts`. One 1.6 s scan yields all
 * three exactly, and it is cached per series.
 *
 * The dependency seams are kept so tests can inject, but they now hand back
 * DTOs directly rather than artifact JSON that a mapper has to convert.
 */
export type PhenotypeWorkspaceDependencies = {
  qqSource: typeof qqSource;
  seriesVariantEvidence: typeof seriesVariantEvidence;
};

const defaultDependencies: PhenotypeWorkspaceDependencies = {
  qqSource,
  seriesVariantEvidence,
};

export type FilteredWorkspaceDependencies = {
  filteredManhattanSource: typeof filteredManhattanSource;
  seriesVariantEvidence: typeof seriesVariantEvidence;
};

const defaultFilteredDependencies: FilteredWorkspaceDependencies = {
  filteredManhattanSource,
  seriesVariantEvidence,
};

export function normalizePhenotypePageSearchParams(
  input: SearchParamRecord,
): { focus: string | null; filterPreset: AfFilterPresetId; consequenceCategory: ConsequenceCategory; frequencyNotice: "legacy_reset" | "invalid_reset" | null } {
  const stable = canonicalizeVisualizationSearchParams(input, ["focus", "csq"]);
  const { preset: filterPreset, frequencyNotice } = readAfFilterState(input);
  return {
    focus: stable.get("focus"), filterPreset, frequencyNotice,
    consequenceCategory: normalizeConsequenceCategory(stable.get("csq")),
  };
}

export type PhenotypePlotMode = "manhattan" | "qq";

export function resolvePhenotypePlot(input: SearchParamRecord): PhenotypePlotMode {
  return canonicalizeVisualizationSearchParams(input, ["plot"]).get("plot") === "qq"
    ? "qq"
    : "manhattan";
}


function mapEvidence(evidence: Extract<SeriesVariantEvidenceResult, { status: "ready" }>["data"]): ManhattanVariantEvidence {
  return {
    /* All four are null and always will be. PheWeb has exactly one row per
       (variant, series), so there is no source record to identify, no repeat to
       count, and no source ordering to report. The evidence rail renders them
       as absent rather than as zero. */
    associationId: null,
    associationRecordCount: null,
    sourceRank: null,
    sourceRecordNumber: null,
    variantId: evidence.variant_id,
    chrom: evidence.chrom,
    pos: evidence.pos,
    ref: evidence.ref,
    alt: evidence.alt,
    pval: evidence.pval,
    beta: evidence.beta,
    se: evidence.se,
    af: evidence.af,
    maf: evidence.maf,
    geneName: evidence.gene_name,
    consequence: evidence.consequence,
  };
}

function mapPointEvidence(point: ManhattanPointModel): ManhattanVariantEvidence {
  return {
    associationId: null,
    associationRecordCount: null,
    sourceRank: null,
    sourceRecordNumber: null,
    variantId: point.variantId,
    chrom: point.chrom,
    pos: point.pos,
    ref: point.ref,
    alt: point.alt,
    pval: point.pval,
    beta: point.beta,
    se: point.se,
    af: point.af,
    maf: point.maf,
    geneName: point.geneName ?? point.nearestGenes[0] ?? null,
    consequence: point.consequence,
  };
}

export function classifyPhenotypeSourceError(
  error: unknown,
): "no_valid_release" | "series_missing" | "query_timeout" | "release_object_missing" | "source_not_supplied" | "source_invalid" | "query_busy" | null {
  if (error instanceof PublicSourceError) {
    return error.reason === "unavailable" ? "query_timeout" : "series_missing";
  }
  const candidate = typeof error === "object" && error !== null
    ? error as { code?: unknown; name?: unknown }
    : null;
  const code = typeof candidate?.code === "string"
    ? candidate.code
    : typeof candidate?.name === "string" ? candidate.name : "";
  if (code === "SOURCE_INVALID") return "source_invalid";
  if (code === "QUERY_BUSY") return "query_busy";
  if (code === "NO_VALID_RELEASE") return "no_valid_release";
  if (code === "SERIES_MISSING") return "series_missing";
  if (code === "CONSEQUENCE_ANNOTATIONS_UNAVAILABLE") return "source_not_supplied";
  if (["RELEASE_OBJECT_MISSING", "ENOENT", "NoSuchKey"].includes(code)) return "release_object_missing";
  if (["QUERY_TIMEOUT", "ETIMEDOUT", "ECONNABORTED"].includes(code)) return "query_timeout";
  return null;
}

function issueFrom(error: unknown): CapabilityResult<never> {
  const code = classifyPhenotypeSourceError(error);
  if (code === null) throw error;
  if (code === "no_valid_release" || code === "series_missing" || code === "source_not_supplied" || code === "source_invalid") {
    return { status: "unavailable", code, metadata: null };
  }
  return { status: "error", code, retryable: true, metadata: null };
}

function issueFromExactSource(
  result: Exclude<SeriesVariantEvidenceResult, { status: "ready" } | { code: "variant_not_found" }>,
): CapabilityResult<never> {
  if (result.status === "unavailable") {
    return { status: "unavailable", code: result.code, metadata: null };
  }
  return { ...result, metadata: null };
}

export function manhattanMetadata(source: ManhattanSourceDto, displayed: number, floorActive: boolean, dataset: Dataset): VisualizationMetadata {
  const warnings: VisualizationWarning[] = [];
  if (floorActive) {
    warnings.push({ code: "p_value_floor", message: "At least one p-value is plotted at or below the representable floor." });
  }
  const partialCoverage = detectPartialGenomeCoverage(source);
  if (partialCoverage) {
    warnings.push({ code: "partial_genome_coverage", message: partialCoverage.message });
  }
  return createVisualizationMetadata({
    family: "manhattan",
    provenance: {
      releaseId: source.releaseId,
      sourceVersion: "association-record-v2",
      transformVersions: {
        peaks: source.parameters.peakAlgorithmVersion,
        density: `${source.parameters.positionBinBp}-bp-bins`,
      },
      genomeBuild: { value: requireGenomeBuild(source.genomeBuild), attestation: "configured_unattested" },
      ancestry: source.ancestry,
      cohort: source.cohort ?? dataset.name,
    },
    counts: {
      tested: source.counts.testedVariants,
      eligible: source.counts.testedVariants,
      included: source.counts.testedVariants,
      displayed,
      aggregated: source.counts.binnedVariants,
    },
    thresholds: [
      {
        id: "genome-wide",
        label: "Genome-wide significance",
        pValue: GENOME_WIDE_P_VALUE,
        boundary: "<=",
        method: "fixed genome-wide convention",
        alpha: null,
        denominator: null,
        family: source.recordUnit === "association_records" ? "all tested association records" : "all tested variants",
      },
      {
        id: "peak-candidate",
        label: "Peak candidate",
        pValue: PEAK_CANDIDATE_P_VALUE,
        boundary: "<=",
        method: "connected within 200,000 bp",
        alpha: null,
        denominator: null,
        family: source.recordUnit === "association_records" ? "all tested association records" : "all tested variants",
      },
    ],
    aggregation: {
      kind: "binned",
      dimensions: ["chromosome", "position", "-log10(p)"],
      retainedPointRule: "Retain every supplied lead and strongest representative.",
    },
    pValueFloor: P_VALUE_FLOOR,
    warnings,
  });
}

export function qqMetadata(source: QqSourceDto, dataset: Dataset): VisualizationMetadata {
  const snapshot = buildResultSnapshot({
    dataset: datasetIdentity(dataset, source.releaseId),
    query: { family: "qq", trait: source.trait, ancestry: source.ancestry, effectKind: "additive" },
    transformVersions: { qq: source.algorithmVersion },
    payload: source,
  });
  const displayed = source.overall.points.length;
  const pointAtFloor = (point: { pval: number; observedQ: number }): boolean =>
    isAtPValueFloor(point.pval, point.observedQ, P_VALUE_FLOOR_Q);
  const floorActive =
    source.overall.points.some(pointAtFloor) ||
    source.strata.some((stratum) => stratum.points.some(pointAtFloor));
  return createVisualizationMetadata({
    family: "qq",
    provenance: {
      releaseId: source.releaseId,
      datasetId: dataset.id,
      snapshotId: snapshot.snapshotId,
      releaseKind: snapshot.releaseKind,
      sources: snapshot.sources,
      sourceVersion: "association-record-v2",
      transformVersions: { qq: source.algorithmVersion },
      genomeBuild: { value: requireGenomeBuild(source.genomeBuild), attestation: "configured_unattested" },
      ancestry: source.ancestry,
      cohort: dataset.name,
    },
    counts: {
      tested: source.counts.testedVariants,
      eligible: source.counts.testedVariants,
      included: source.overall.count,
      displayed,
      aggregated: Math.max(0, source.overall.count - displayed),
    },
    /* The chart has always drawn the genome-wide line and the exported legend
       has never named it: `exportLegendEntries` builds one row per threshold
       and this was empty, so the downloaded image carried a red dashed rule
       with no caption. Same shape as the Manhattan's own entry above. */
    thresholds: [
      {
        id: "genome-wide",
        label: "Genome-wide significance",
        pValue: GENOME_WIDE_P_VALUE,
        boundary: "<=",
        method: "fixed genome-wide convention",
        alpha: null,
        denominator: null,
        family: "all tested association records",
      },
    ],
    aggregation: {
      kind: "binned",
      dimensions: ["rank"],
      retainedPointRule: "Retain only deterministic ranks supplied by the validated QQ artifact.",
    },
    pValueFloor: P_VALUE_FLOOR,
    warnings: floorActive
      ? [{ code: "p_value_floor", message: "At least one p-value is plotted at or below the representable floor." }]
      : [],
  });
}

export function filteredMetadata(
  source: FilteredManhattanSourceDto,
  displayed: number,
  floorActive: boolean,
  dataset: Dataset,
  partialCoverageOverride?: PartialGenomeCoverage | null,
): VisualizationMetadata {
  const snapshot = filteredResultSnapshot(dataset, source);
  // A public summary supplies points and ranges; the local scan counts and bins every eligible variant.
  const basis: Readonly<{
    sourceVersion: string; transformVersions: Readonly<Record<string, string>>;
    tested: number | null; eligible: number | null; aggregated: number | null;
    family: string; peakMethod: string; retainedPointRule: string;
  }> = source.filter.publicSummary ? {
    sourceVersion: source.algorithmVersion,
    transformVersions: {
      filtered: source.algorithmVersion,
      peaks: source.manhattan.parameters.peakAlgorithmVersion,
      summary: "source-reported-q-ranges-v1",
    },
    tested: null,
    eligible: null,
    aggregated: null,
    family: "source-reported association points",
    peakMethod: "source-reported peaks; p-value convention for candidate status",
    retainedPointRule: "Retain the source's individually reported points and summary ranges; density counts are not supplied.",
  } : {
    sourceVersion: "association-record-v2",
    transformVersions: {
      filtered: source.algorithmVersion,
      consequence: "vep-category-v1",
      peaks: source.manhattan.parameters.peakAlgorithmVersion,
      density: `${source.manhattan.parameters.positionBinBp}-bp-bins`,
    },
    tested: source.filter.counts.sourceVariants,
    eligible: source.filter.counts.eligibleVariants,
    aggregated: source.manhattan.counts.binnedVariants,
    family: "eligible filtered variants",
    peakMethod: "connected within an inclusive 200,000 bp join distance",
    retainedPointRule: "Retain every recomputed peak and the strongest eligible variants.",
  };
  return createVisualizationMetadata({
    family: "filtered-manhattan",
    provenance: {
      releaseId: source.manhattan.releaseId,
      datasetId: dataset.id,
      snapshotId: snapshot.snapshotId,
      releaseKind: snapshot.releaseKind,
      sources: snapshot.sources,
      sourceVersion: basis.sourceVersion,
      transformVersions: basis.transformVersions,
      genomeBuild: { value: requireGenomeBuild(source.manhattan.genomeBuild), attestation: "configured_unattested" },
      ancestry: source.manhattan.ancestry,
      cohort: source.manhattan.cohort ?? dataset.name,
    },
    counts: {
      tested: basis.tested,
      eligible: basis.eligible,
      included: source.filter.counts.eligibleVariants,
      displayed,
      aggregated: basis.aggregated,
    },
    thresholds: [
      {
        id: "genome-wide",
        label: "Genome-wide significance",
        pValue: GENOME_WIDE_P_VALUE,
        boundary: "<=",
        method: "fixed genome-wide convention",
        alpha: null,
        denominator: null,
        family: basis.family,
      },
      {
        id: "peak-candidate",
        label: "Peak candidate",
        pValue: PEAK_CANDIDATE_P_VALUE,
        boundary: "<=",
        method: basis.peakMethod,
        alpha: null,
        denominator: null,
        family: basis.family,
      },
    ],
    aggregation: {
      kind: "binned",
      dimensions: ["chromosome", "position", "-log10(p)"],
      retainedPointRule: basis.retainedPointRule,
    },
    pValueFloor: P_VALUE_FLOOR,
    warnings: (() => {
      const list: VisualizationWarning[] = [];
      if (floorActive) {
        list.push({ code: "p_value_floor", message: "At least one eligible p-value is plotted at or below the representable floor." });
      }
      const isUnfiltered = source.filter.preset === "all:all" && source.filter.consequenceCategory === "all";
      const partialCoverage = partialCoverageOverride !== undefined
        ? partialCoverageOverride
        : (isUnfiltered || source.filter.publicSummary)
          ? detectPartialGenomeCoverage(source.manhattan)
          : null;
      if (partialCoverage) {
        list.push({ code: "partial_genome_coverage", message: partialCoverage.message });
      }
      return list;
    })(),
  });
}

/* `loadManhattanWorkspace` lived here. The phenotype page's Manhattan plot is
   served by `loadFilteredManhattanWorkspace`: at the default `all:all` preset
   the two artifacts' density bins and threshold points are byte-identical, and
   only the filtered one carries the AF/variant-class controls. */

/** Load the local series QQ workspace (`?plot=qq`). */
export async function loadQqWorkspace(
  input: { dataset: Dataset; trait: string; ancestry: Ancestry },
  dependencies: PhenotypeWorkspaceDependencies = defaultDependencies,
): Promise<CapabilityResult<QqWorkspaceData>> {
  try {
    const source = await dependencies.qqSource(input.trait, input.ancestry);
    if (!source) return { status: "unavailable", code: "series_missing", metadata: null };
    const model = buildQqModel(source, getAncestries());
    const metadata = qqMetadata(source, input.dataset);
    return { status: "ready", data: { model }, metadata };
  } catch (error) {
    return issueFrom(error);
  }
}

/**
 * The page's Manhattan model, built once per source object. `filteredManhattanSource` hands every
 * request the same memoized source (plots.ts `filteredSources`, public-adapter
 * `cachedPublicManhattanDto`) and the model is a pure function of it apart from its three focus
 * fields, so only those are recomputed per request. Like the source, the model is shared between
 * requests and must not be mutated: derive a copy (`{ ...model, ... }`), never assign to it.
 */
const pageManhattanModels = new WeakMap<ManhattanSourceDto, ManhattanModel>();

function pageManhattanModel(source: ManhattanSourceDto, focus: string | null): ManhattanModel {
  let model = pageManhattanModels.get(source);
  if (model === undefined) {
    model = buildManhattanModel(source, { focus: null });
    pageManhattanModels.set(source, model);
  }
  return focus === null ? model : focusManhattanModel(model, focus);
}

export async function loadFilteredManhattanWorkspace(
  input: { dataset: Dataset; signal?: AbortSignal; trait: string; ancestry: Ancestry; preset: AfFilterPresetId; focus: string | null; consequenceCategory?: ConsequenceCategory },
  dependencies: FilteredWorkspaceDependencies = defaultFilteredDependencies,
): Promise<CapabilityResult<FilteredWorkspaceData>> {
  try {
    const consequenceCategory = input.consequenceCategory ?? "all";
    const source = await dependencies.filteredManhattanSource(
      input.trait,
      input.ancestry,
      input.preset,
      consequenceCategory,
      { signal: input.signal },
    );
    if (!source) return { status: "unavailable", code: "series_missing", metadata: null };
    if (consequenceCategory !== "all" && !source.filter.consequenceAvailable) {
      return { status: "unavailable", code: "source_not_supplied", metadata: null };
    }
    if (source.filter.consequenceCategory !== consequenceCategory) {
      throw new TypeError("Filtered source consequence category does not match the request");
    }
    if (source.filter.preset !== input.preset) {
      throw new TypeError(`Filtered source preset ${source.filter.preset} does not match ${input.preset}`);
    }
    /* `input.focus` came off `URLSearchParams`, so it is already decoded --
       decoding it again threw `URIError` on `?focus=%`, and because that is not
       a source error `issueFrom` rethrew it into the server component as a 500,
       fourteen lines above the branch that renders a bad focus gracefully. */
    const parsedFocus = input.focus ? parseDecodedVariantId(input.focus) : null;
    const normalizedFocus = parsedFocus ? canonicalVariantId(parsedFocus) : input.focus;
    const model = pageManhattanModel(source.manhattan, normalizedFocus);
    const metadata = filteredMetadata(source, model.points.length, model.pValueFloor.active, input.dataset);
    if (!input.focus) {
      return {
        status: "ready",
        data: { model, filter: source.filter, selectedEvidence: null, focusStatus: { status: "not_requested" } },
        metadata,
      };
    }
    if (!parsedFocus || !normalizedFocus) {
      return {
        status: "ready",
        data: {
          model,
          filter: source.filter,
          selectedEvidence: null,
          focusStatus: { status: "unavailable", code: "variant_not_found", requestedVariantId: input.focus },
        },
        metadata,
      };
    }
    if (source.filter.publicSummary) {
      const plotted = model.points.find((point) => point.variantId === normalizedFocus);
      if (plotted) {
        return {
          status: "ready",
          data: {
            model,
            filter: source.filter,
            selectedEvidence: mapPointEvidence(plotted),
            focusStatus: { status: "ready", requestedVariantId: normalizedFocus, retainedInPlot: true },
          },
          metadata,
        };
      }
    }
    let exact: SeriesVariantEvidenceResult;
    try {
      exact = await dependencies.seriesVariantEvidence(input.trait, input.ancestry, parsedFocus);
    } catch (error) {
      if (error instanceof PublicSourceError) {
        return {
          status: "ready",
          data: {
            model,
            filter: source.filter,
            selectedEvidence: null,
            focusStatus: error.reason === "not_found"
              ? { status: "unavailable", code: "variant_not_found", requestedVariantId: normalizedFocus }
              : { status: "not_requested" },
          },
          metadata,
        };
      }
      throw error;
    }
    if (exact.status !== "ready" && exact.code !== "variant_not_found") return issueFromExactSource(exact);
    if (exact.status !== "ready") {
      return {
        status: "ready",
        data: {
          model,
          filter: source.filter,
          selectedEvidence: null,
          focusStatus: { status: "unavailable", code: "variant_not_found", requestedVariantId: normalizedFocus },
        },
        metadata,
      };
    }
    const exactIdentity = canonicalVariantId(exact.data);
    if (exactIdentity !== normalizedFocus || exact.data.variant_id !== normalizedFocus) {
      throw new TypeError(`Exact evidence identity ${exact.data.variant_id}/${exactIdentity} does not match requested focus ${normalizedFocus}`);
    }
    if (!variantMatchesAfFilterPreset(exact.data, input.preset, consequenceCategory)) {
      return {
        status: "ready",
        data: {
          model: {
            ...model,
            selectedPoint: null,
            requestedFocus: null,
            requestedFocusFound: true,
          },
          filter: source.filter,
          selectedEvidence: null,
          focusStatus: { status: "ineligible", requestedVariantId: normalizedFocus },
        },
        metadata,
      };
    }
    return {
      status: "ready",
      data: {
        model,
        filter: source.filter,
        selectedEvidence: mapEvidence(exact.data),
        focusStatus: { status: "ready", requestedVariantId: normalizedFocus, retainedInPlot: model.requestedFocusFound },
      },
      metadata,
    };
  } catch (error) {
    return issueFrom(error);
  }
}
