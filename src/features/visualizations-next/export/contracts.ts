import type { ExportContentScope, ExportFormat } from "@/features/visualizations-next/export-metadata";
import type { RegionWindow } from "@/features/visualizations-next/region/contracts";
import { parseRegionWindow } from "@/features/visualizations-next/region/state";
import { isAncestrySlug, MAX_ANCESTRY_ID_LENGTH, type Ancestry } from "@/lib/ancestry";
import { canonicalVariantId, parseDecodedVariantId } from "@/lib/variants";
import { parseAfFilterPreset } from "@/lib/association-filters/presets";
import { parseConsequenceCategory, type ConsequenceCategory } from "@/lib/consequences";

export const EXPORT_LIMITS = Object.freeze({
  region: Object.freeze({ rows: 200_000, bytes: 128 * 1024 * 1024 }),
  phenotype: Object.freeze({ rows: 500_000, bytes: 64 * 1024 * 1024 }),
});

/** The PheWAS source reads at most this many phenotypes (`result_limit_exceeded` past it). */
const PHEWAS_PHENOTYPE_CAP = 10_000;
const PHEWAS_BYTES_PER_ANCESTRY = 16 * 1024 * 1024;

/**
 * A variant's PheWAS export holds one row per phenotype per ancestry, so its limit
 * follows the release's ancestry count instead of assuming one: a fixed 40,000 would
 * refuse a valid export from a release with a fifth ancestry once it had 8,000
 * phenotypes. For the sample's four ancestries it is the 40,000 rows and 64 MiB it
 * always was.
 */
export function phewasExportLimit(ancestryCount: number): Readonly<{ rows: number; bytes: number }> {
  const ancestries = Math.max(1, ancestryCount);
  return Object.freeze({ rows: PHEWAS_PHENOTYPE_CAP * ancestries, bytes: PHEWAS_BYTES_PER_ANCESTRY * ancestries });
}

export type ExportParseFailure = Readonly<{ ok: false; code: "invalid_request" }>;
export type ExportParseResult<T> = Readonly<{ ok: true; value: T }> | ExportParseFailure;

export type RegionExportRequest = Readonly<{
  family: "regional";
  format: "csv" | "tsv" | "json";
  scope: "exact_eligible_rows" | "source_rows";
  releaseId: string;
  snapshotId?: string;
  trait: string;
  ancestry: Ancestry;
  window: RegionWindow;
  focus: string | null;
  sort: "position" | "pvalue";
}>;

export type PhewasExportRequest = Readonly<{
  family: "phewas";
  format: "csv" | "tsv" | "json";
  scope: "exact_eligible_rows" | "source_rows";
  releaseId: string;
  snapshotId?: string;
  variant: Readonly<{ chrom: string; pos: number; ref: string; alt: string; variantId: string }>;
}>;

export type PhenotypeExportFamily =
  | "manhattan"
  | "filtered-manhattan"
  | "qq"
  | "distribution"
  | "genetic-correlations";

export type PhenotypeExportRequest = Readonly<{
  family: PhenotypeExportFamily;
  format: DataFormat;
  scope: ExportContentScope;
  releaseId: string;
  snapshotId?: string;
  trait: string;
  ancestry: Ancestry | null;
  filterPreset: string | null;
  consequenceCategory: ConsequenceCategory | null;
}>;

const INVALID = Object.freeze({ ok: false, code: "invalid_request" } as const);
type DataFormat = "csv" | "tsv" | "json";
const DATA_FORMATS = new Set<string>(["csv", "tsv", "json"]);
const MAX_REQUEST_TEXT_LENGTH = 512;
const MAX_VARIANT_TEXT_LENGTH = 2048;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/u;
const CORRELATION_SORTS = new Set([
  "pValue", "adjustedPValue", "oppositeTrait", "rg", "se", "method", "analysisRelease",
]);

/** Every query key is allowed and given once, and every required key is present. */
export function exactKeys(url: URL, allowed: ReadonlySet<string>, required: readonly string[]): boolean {
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1) return false;
  }
  return required.every((key) => url.searchParams.getAll(key).length === 1);
}

function isDataFormat(value: string | null): value is DataFormat {
  return value !== null && DATA_FORMATS.has(value);
}

function safeRequired(url: URL, key: string, maximumLength = MAX_REQUEST_TEXT_LENGTH): string | null {
  const value = url.searchParams.get(key)?.trim() ?? "";
  return value.length > 0 && value.length <= maximumLength && !CONTROL_CHARACTERS.test(value) ? value : null;
}

function safeOptional(url: URL, key: string, maximumLength = MAX_REQUEST_TEXT_LENGTH): string | null | undefined {
  if (!url.searchParams.has(key)) return null;
  const value = url.searchParams.get(key)?.trim() ?? "";
  if (value.length === 0 || value.length > maximumLength || CONTROL_CHARACTERS.test(value)) return undefined;
  return value;
}

function canonicalFocus(url: URL): string | null | undefined {
  const value = safeOptional(url, "focus", MAX_VARIANT_TEXT_LENGTH);
  if (value === null || value === undefined) return value;
  const parsed = parseDecodedVariantId(value);
  return parsed ? canonicalVariantId(parsed) : undefined;
}

export function parseRegionExportRequest(url: URL): ExportParseResult<RegionExportRequest> {
  const allowed = new Set(["format", "scope", "release", "snapshot", "trait", "ancestry", "region", "focus", "sort"]);
  if (!exactKeys(url, allowed, ["format", "scope", "release", "trait", "ancestry", "region"])) return INVALID;
  const format = url.searchParams.get("format") as ExportFormat | null;
  const scope = url.searchParams.get("scope");
  const releaseId = safeRequired(url, "release", 200);
  const snapshotId = safeOptional(url, "snapshot", 200);
  if (snapshotId === undefined) return INVALID;
  const trait = safeRequired(url, "trait");
  const ancestry = url.searchParams.get("ancestry")?.trim() ?? "";
  const parsedWindow = parseRegionWindow(url.searchParams.get("region") ?? "");
  const focus = canonicalFocus(url);
  const sort = url.searchParams.get("sort")?.trim() || "position";
  if (
    !isDataFormat(format) || (scope !== "exact_eligible_rows" && scope !== "source_rows") ||
    !releaseId || !trait || !isAncestrySlug(ancestry) || parsedWindow.status !== "ready" ||
    focus === undefined || (sort !== "position" && sort !== "pvalue")
  ) return INVALID;
  return { ok: true, value: Object.freeze({
    family: "regional", format, scope, releaseId, ...(snapshotId ? { snapshotId } : {}), trait, ancestry,
    window: Object.freeze({ ...parsedWindow.window }), focus, sort,
  }) };
}

export function parsePhewasExportRequest(url: URL): ExportParseResult<PhewasExportRequest> {
  const keys = new Set(["format", "scope", "release", "snapshot", "variant"]);
  // Strict: a link from the earlier page, which named an `ancestry` and a `mode`, is refused rather than answered with a different file.
  if (!exactKeys(url, keys, ["format", "scope", "release", "variant"])) return INVALID;
  const format = url.searchParams.get("format") as ExportFormat | null;
  const scope = url.searchParams.get("scope");
  const releaseId = safeRequired(url, "release", 200);
  const snapshotId = safeOptional(url, "snapshot", 200);
  if (snapshotId === undefined) return INVALID;
  const variantText = safeRequired(url, "variant", MAX_VARIANT_TEXT_LENGTH);
  const parsedVariant = variantText ? parseDecodedVariantId(variantText) : null;
  if (!isDataFormat(format) || (scope !== "exact_eligible_rows" && scope !== "source_rows") || !releaseId || !parsedVariant) return INVALID;
  return { ok: true, value: Object.freeze({
    family: "phewas", format, scope, releaseId, ...(snapshotId ? { snapshotId } : {}),
    variant: Object.freeze({ ...parsedVariant, variantId: canonicalVariantId(parsedVariant) }),
  }) };
}

function phenotypeAllowedFields(family: PhenotypeExportFamily, scope: string | null): Set<string> {
  const common = ["family", "format", "scope", "release", "snapshot", "trait"];
  switch (family) {
    case "manhattan":
    case "qq": return new Set([...common, "ancestry"]);
    case "filtered-manhattan": return new Set([...common, "ancestry", "afFilterPreset", "csq"]);
    case "distribution": return new Set(common);
    case "genetic-correlations": return new Set(scope === "exact_eligible_rows"
      ? [...common, "ancestry", "gcFilter", "gcSort", "gcDirection"]
      : [...common, "ancestry"]);
  }
}

function validFormatScope(family: PhenotypeExportFamily, format: DataFormat, scope: ExportContentScope): boolean {
  if (family === "manhattan" || family === "filtered-manhattan") {
    return scope === "displayed_subset" || scope === "aggregate_bins" || scope === "source_rows";
  }
  if (family === "qq") {
    return scope === "displayed_subset";
  }
  if (family === "distribution") {
    return scope === "aggregate_bins";
  }
  return scope === "source_rows" || scope === "exact_eligible_rows";
}

export function parsePhenotypeExportRequest(url: URL): ExportParseResult<PhenotypeExportRequest> {
  const family = url.searchParams.get("family") as PhenotypeExportFamily | null;
  if (!family || !["manhattan", "filtered-manhattan", "qq", "distribution", "genetic-correlations"].includes(family)) return INVALID;
  const scope = url.searchParams.get("scope") as ExportContentScope | null;
  const allowed = phenotypeAllowedFields(family, scope);
  if (!exactKeys(url, allowed, ["family", "format", "scope", "release", "trait"])) return INVALID;
  const format = url.searchParams.get("format");
  const releaseId = safeRequired(url, "release", 200);
  const snapshotId = safeOptional(url, "snapshot", 200);
  if (snapshotId === undefined) return INVALID;
  const trait = safeRequired(url, "trait");
  // A release may name its strata freely. Use the same bounded identity field as
  // the trait, rather than the old fixed-list ancestry names' 32-character cap.
  const ancestryText = safeOptional(url, "ancestry", MAX_ANCESTRY_ID_LENGTH);
  const needsAncestry = family !== "distribution";
  const ancestry = ancestryText && isAncestrySlug(ancestryText) ? ancestryText : null;
  const filterPreset = safeOptional(url, "afFilterPreset", 96);
  const parsedPreset = parseAfFilterPreset(filterPreset);
  const consequence = safeOptional(url, "csq", 8);
  const consequenceCategory = parseConsequenceCategory(consequence === null ? "all" : consequence);
  // The genetic-correlation table-state keys are validated although no such rows
  // are supplied, so a malformed table-state link stays a 400 rather than a 422.
  const correlationFilter = safeOptional(url, "gcFilter", 100);
  const correlationSort = safeOptional(url, "gcSort", 32);
  const correlationDirection = safeOptional(url, "gcDirection", 8);
  if (
    !isDataFormat(format) || !scope || !releaseId || !trait || !validFormatScope(family, format, scope) ||
    ancestryText === undefined || (needsAncestry && ancestry === null) ||
    filterPreset === undefined || (family === "filtered-manhattan" && !parsedPreset) ||
    (family === "filtered-manhattan" && !consequenceCategory) ||
    correlationFilter === undefined || correlationSort === undefined || correlationDirection === undefined ||
    (family === "genetic-correlations" && correlationSort !== null && !CORRELATION_SORTS.has(correlationSort)) ||
    (correlationDirection !== null && correlationDirection !== "asc" && correlationDirection !== "desc")
  ) return INVALID;
  return { ok: true, value: Object.freeze({
    family, format, scope, releaseId, ...(snapshotId ? { snapshotId } : {}), trait, ancestry,
    filterPreset: family === "filtered-manhattan" ? parsedPreset!.id : null,
    consequenceCategory: family === "filtered-manhattan" ? consequenceCategory : null,
  }) };
}
