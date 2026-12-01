import type { Dataset } from "@/lib/datasets";
import type { ReleaseKind, SourceReceipt } from "@/lib/pheweb/provenance";
import { P_VALUE_FLOOR_Q } from "@/lib/constants";

export type VisualizationFamily =
  | "manhattan"
  | "qq"
  | "filtered-manhattan"
  | "phewas"
  | "regional"
  | "gene-locus"
  | "distribution"
  | "genetic-correlations";

export type CapabilityCode =
  | "no_valid_release"
  | "source_not_supplied"
  | "suppressed_by_policy"
  | "trait_not_in_source"
  | "series_missing"
  | "variant_not_found"
  | "release_object_missing"
  | "no_result_supplied"
  | "no_matching_variants"
  | "query_timeout"
  | "query_busy"
  | "reference_panel_unmatched"
  | "source_invalid"
  | "result_limit_exceeded"
  | "unknown_failure";

export type GenomeBuildStatus = {
  value: "GRCh37" | "GRCh38";
  attestation: "configured_unattested" | "source_attested";
  sourceVersion?: string;
};

export type VisualizationWarning = { code: string; message: string };

export type VisualizationCounts = {
  tested: number | null;
  eligible: number | null;
  included: number | null;
  displayed: number | null;
  aggregated: number | null;
};

export type ThresholdMetadata = {
  id: string;
  label: string;
  pValue: number;
  boundary: "<" | "<=";
  method: string;
  alpha: number | null;
  denominator: number | null;
  family: string;
};

export type AggregationMetadata = {
  kind: "none" | "binned";
  dimensions: readonly string[];
  retainedPointRule: string | null;
};

export type ProvenanceMetadata = {
  releaseId: string;
  datasetId?: string;
  snapshotId?: string;
  releaseKind?: ReleaseKind;
  sources?: readonly SourceReceipt[];
  sourceVersion: string | null;
  transformVersions: Readonly<Record<string, string>>;
  genomeBuild: GenomeBuildStatus;
  ancestry: string | null;
  cohort: string | null;
};

export type VisualizationMetadata = {
  family: VisualizationFamily;
  provenance: ProvenanceMetadata;
  counts: VisualizationCounts;
  thresholds: readonly ThresholdMetadata[];
  aggregation: AggregationMetadata;
  pValueFloor: { negLog10: 323; wording: "at_or_below_floor" };
  warnings: readonly VisualizationWarning[];
};

export type CapabilityResult<T> =
  | { status: "ready"; data: T; metadata: VisualizationMetadata }
  | {
      status: "empty";
      code: "no_result_supplied" | "no_matching_variants";
      metadata: VisualizationMetadata | null;
    }
  | {
      status: "unavailable";
      code: Exclude<
        CapabilityCode,
        "no_result_supplied" | "no_matching_variants" | "release_object_missing" | "query_timeout" | "query_busy" | "unknown_failure"
      >;
      metadata: VisualizationMetadata | null;
    }
  | {
      status: "error";
      code: "release_object_missing" | "query_timeout" | "query_busy" | "unknown_failure";
      retryable: true;
      metadata: VisualizationMetadata | null;
    };

export type CapabilityIssue = Exclude<CapabilityResult<never>, { status: "ready" }>;

export type SearchParamRecord = Record<string, string | string[] | undefined>;

export const P_VALUE_FLOOR = Object.freeze({
  negLog10: P_VALUE_FLOOR_Q,
  wording: "at_or_below_floor",
} as const);

const COUNT_KEYS = ["tested", "eligible", "included", "displayed", "aggregated"] as const;
const VISUALIZATION_FAMILIES = [
  "manhattan",
  "qq",
  "filtered-manhattan",
  "phewas",
  "regional",
  "gene-locus",
  "distribution",
  "genetic-correlations",
] as const satisfies readonly VisualizationFamily[];
const THRESHOLD_BOUNDARIES = ["<", "<="] as const;
const GENOME_BUILD_VALUES = ["GRCh37", "GRCh38"] as const;
const GENOME_BUILD_FIELD = "genomeBuild.value";
const GENOME_BUILD_ATTESTATIONS = ["configured_unattested", "source_attested"] as const;
const AGGREGATION_KINDS = ["none", "binned"] as const;

function assertNonEmpty(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${field} must not be empty or blank`);
  }
}

function assertOneOf<const Values extends readonly string[]>(
  value: unknown,
  values: Values,
  field: string,
): asserts value is Values[number] {
  if (typeof value !== "string" || !values.includes(value as Values[number])) {
    throw new TypeError(`${field} is invalid; it must be one of: ${values.join(", ")}`);
  }
}

export function requireGenomeBuild(value: unknown): GenomeBuildStatus["value"] {
  assertOneOf(value, GENOME_BUILD_VALUES, GENOME_BUILD_FIELD);
  return value;
}

/** Whether `error` is the TypeError a missing or unrecognized genome build raises here (requireGenomeBuild, metadata validation). */
export function isInvalidGenomeBuildError(error: unknown): error is TypeError {
  return error instanceof TypeError && error.message.startsWith(`${GENOME_BUILD_FIELD} `);
}

/**
 * The source generation export provenance names for a dataset's supplied rows:
 * PheWeb's own per-series files locally, or the public API they came through.
 * Named rather than derived, because it is stamped into export provenance and a
 * second generation would have to change it deliberately. One rule, so the
 * regional and PheWAS files taken from one page agree.
 */
export function datasetSourceVersion(dataset: Pick<Dataset, "source" | "publicApi">): string {
  if (dataset.source === "local") return "pheweb-series-row-v1";
  if (dataset.publicApi === "pheweb2") return "public-pheweb2-api-v1";
  if (dataset.publicApi === "finngen") return "public-finngen-api-v1";
  if (dataset.publicApi === "remote_tabix") return "public-remote-tabix-v1";
  return "public-pheweb-api-v1";
}

function assertNullableSafeCount(value: number | null, field: string): void {
  if (value !== null && (!Number.isSafeInteger(value) || value < 0)) {
    throw new TypeError(`${field} must be null or a nonnegative safe integer`);
  }
}

function assertFiniteProbability(value: number, field: string, allowZero: boolean): void {
  const minimumIsValid = allowZero ? value >= 0 : value > 0;
  if (!Number.isFinite(value) || !minimumIsValid || value > 1) {
    throw new TypeError(`${field} must be a finite probability ${allowZero ? "between" : "greater than zero and at most"} 1`);
  }
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/**
 * Runtime validation at the point scientific metadata enters the shared UI.
 * The function returns the same serializable shape so it can be used directly
 * at server data boundaries.
 */
export function createVisualizationMetadata(input: VisualizationMetadata): VisualizationMetadata {
  assertOneOf(input.family, VISUALIZATION_FAMILIES, "family");
  assertNonEmpty(input.provenance.releaseId, "provenance.releaseId");
  if (input.provenance.datasetId !== undefined) assertNonEmpty(input.provenance.datasetId, "provenance.datasetId");
  if (input.provenance.snapshotId !== undefined) assertNonEmpty(input.provenance.snapshotId, "provenance.snapshotId");
  if (input.provenance.releaseKind !== undefined) assertOneOf(input.provenance.releaseKind, ["manifest", "upstream_release", "live_fingerprint"] as const, "provenance.releaseKind");
  for (const source of input.provenance.sources ?? []) {
    assertNonEmpty(source.sourceId, "source.sourceId");
    assertNonEmpty(source.contentDigest, "source.contentDigest");
    assertNonEmpty(source.retrievedAt, "source.retrievedAt");
    assertOneOf(source.identityKind, ["content", "live_file"] as const, "source.identityKind");
  }
  if (input.provenance.sourceVersion !== null) {
    assertNonEmpty(input.provenance.sourceVersion, "provenance.sourceVersion");
  }
  if (input.provenance.ancestry !== null) {
    assertNonEmpty(input.provenance.ancestry, "provenance.ancestry");
  }
  if (input.provenance.cohort !== null) {
    assertNonEmpty(input.provenance.cohort, "provenance.cohort");
  }
  assertOneOf(input.provenance.genomeBuild.value, GENOME_BUILD_VALUES, GENOME_BUILD_FIELD);
  assertOneOf(
    input.provenance.genomeBuild.attestation,
    GENOME_BUILD_ATTESTATIONS,
    "genomeBuild.attestation",
  );
  if (input.provenance.genomeBuild.sourceVersion !== undefined) {
    assertNonEmpty(input.provenance.genomeBuild.sourceVersion, "genomeBuild.sourceVersion");
  }

  for (const key of COUNT_KEYS) {
    assertNullableSafeCount(input.counts[key], `counts.${key}`);
  }

  const orderedPairs: ReadonlyArray<readonly [keyof VisualizationCounts, keyof VisualizationCounts]> = [
    ["tested", "eligible"],
    ["eligible", "included"],
    ["included", "displayed"],
  ];
  for (const [largerKey, smallerKey] of orderedPairs) {
    const larger = input.counts[largerKey];
    const smaller = input.counts[smallerKey];
    if (larger !== null && smaller !== null && smaller > larger) {
      throw new TypeError(`counts.${smallerKey} must not exceed counts.${largerKey}`);
    }
  }

  for (const threshold of input.thresholds) {
    assertNonEmpty(threshold.id, "threshold.id");
    assertNonEmpty(threshold.label, "threshold.label");
    assertNonEmpty(threshold.method, "threshold.method");
    assertNonEmpty(threshold.family, "threshold.family");
    assertOneOf(threshold.boundary, THRESHOLD_BOUNDARIES, `threshold ${threshold.id} boundary`);
    assertFiniteProbability(threshold.pValue, `threshold ${threshold.id} pValue`, false);
    if (threshold.alpha !== null) {
      assertFiniteProbability(threshold.alpha, `threshold ${threshold.id} alpha`, true);
    }
    assertNullableSafeCount(threshold.denominator, `threshold ${threshold.id} denominator`);
  }

  if (
    input.pValueFloor.negLog10 !== P_VALUE_FLOOR.negLog10 ||
    input.pValueFloor.wording !== P_VALUE_FLOOR.wording
  ) {
    throw new TypeError("p-value floor metadata must use -log10(p) 323 and at_or_below_floor wording");
  }

  assertOneOf(input.aggregation.kind, AGGREGATION_KINDS, "aggregation.kind");
  for (const dimension of input.aggregation.dimensions) {
    assertNonEmpty(dimension, "aggregation dimension");
  }
  if (input.aggregation.kind === "none") {
    if (input.aggregation.dimensions.length > 0 || input.aggregation.retainedPointRule !== null) {
      throw new TypeError("non-aggregated metadata cannot declare bin dimensions or a retained-point rule");
    }
  } else {
    if (input.aggregation.dimensions.length === 0) {
      throw new TypeError("binned aggregation must declare at least one dimension");
    }
    if (!input.aggregation.retainedPointRule?.trim()) {
      throw new TypeError("binned aggregation must declare its retained-point rule");
    }
  }

  for (const warning of input.warnings) {
    assertNonEmpty(warning.code, "warning.code");
    assertNonEmpty(warning.message, `warning ${warning.code} message`);
  }

  if (input.provenance.genomeBuild.attestation === "source_attested") {
    assertNonEmpty(input.provenance.genomeBuild.sourceVersion ?? "", "genomeBuild.sourceVersion");
  }
  for (const [name, version] of Object.entries(input.provenance.transformVersions)) {
    assertNonEmpty(name, "transform name");
    assertNonEmpty(version, `transform ${name} version`);
  }

  const metadata: VisualizationMetadata = {
    family: input.family,
    provenance: {
      ...(input.provenance.datasetId ? { datasetId: input.provenance.datasetId } : {}),
      ...(input.provenance.snapshotId ? { snapshotId: input.provenance.snapshotId } : {}),
      ...(input.provenance.releaseKind ? { releaseKind: input.provenance.releaseKind } : {}),
      ...(input.provenance.sources ? { sources: input.provenance.sources.map((source) => ({ ...source })) } : {}),
      releaseId: input.provenance.releaseId,
      sourceVersion: input.provenance.sourceVersion,
      transformVersions: { ...input.provenance.transformVersions },
      genomeBuild: { ...input.provenance.genomeBuild },
      ancestry: input.provenance.ancestry,
      cohort: input.provenance.cohort,
    },
    counts: { ...input.counts },
    thresholds: input.thresholds.map((threshold) => ({ ...threshold })),
    aggregation: {
      kind: input.aggregation.kind,
      dimensions: [...input.aggregation.dimensions],
      retainedPointRule: input.aggregation.retainedPointRule,
    },
    pValueFloor: { ...input.pValueFloor },
    warnings: input.warnings.map((warning) => ({ ...warning })),
  };

  return deepFreeze(metadata);
}
