import type { RegionGene } from "@/features/regional-page/contracts";
import { CHROM_ORDER, normalizeChrom } from "@/lib/constants";
import type { DatasetAncestryGroup, DatasetLdPopulation } from "@/lib/datasets";
import type { CohortOverlapWarning } from "@/lib/genomics/allele-alignment";
import type { ColocResult } from "@/lib/genomics/coloc";
import type { ColocEligibilityDecision } from "@/lib/genomics/coloc-eligibility";
import type { GenomeBuild } from "@/lib/genomics/genome-build";
import type { SourceReceipt } from "@/lib/pheweb/provenance-types";

export const MAX_COLOC_WINDOW_KB = 500;
export const DEFAULT_COLOC_WINDOW_KB = 500;

export interface ParsedColocQuery {
  readonly dataset1: string;
  readonly trait1: string;
  readonly stratum1?: string;
  readonly dataset2: string;
  readonly trait2: string;
  readonly stratum2?: string;
  readonly chrom: string;
  readonly pos: number;
  /** Optional queried variant REF/ALT alleles on `build` for speculative parallel 1000G LD prefetch. */
  readonly ref?: string;
  readonly alt?: string;
  /** Optional explicit coordinate build of `(chrom, pos)`. Defaults to dataset1's build (or GRCh38). */
  readonly build?: GenomeBuild;
  readonly windowKb: number;
  readonly minCsCoverage?: number;
  readonly allowHla: boolean;
  readonly allowOverlap?: boolean;
  readonly allowPvalTruncated?: boolean;
  readonly includeLd: boolean;
}

export interface ColocLiftoverStats {
  readonly fromBuild: GenomeBuild;
  readonly toBuild: GenomeBuild;
  readonly centerLiftedPos: number;
  readonly attemptedSnps: number;
  readonly liftedSnps: number;
  readonly unmappedSnps: number;
  readonly minusStrandComplementedSnps: number;
}

export type ColocLdFetchStatus = "ok" | "empty" | "disabled" | "unavailable" | "skipped";

export interface ColocCohortMeta {
  readonly datasetId: string;
  readonly datasetName: string;
  readonly shortName: string;
  readonly ancestryGroup: DatasetAncestryGroup;
  readonly genomeBuild: GenomeBuild | null;
  readonly phenocode: string;
  readonly label: string | null;
  readonly category: string | null;
  readonly stratum: string | null;
  readonly eligibility: ColocEligibilityDecision;
  readonly ldPopulation: DatasetLdPopulation;
  readonly ldStatus: ColocLdFetchStatus;
  readonly ldMatchedSnps: number;
  /** Target-build variant ID (`chrom:pos:ref:alt`) used as the 1000G LD anchor for this cohort. */
  readonly ldRefVariantId?: string | null;
  readonly fetchedWindow: Readonly<{ chrom: string; start: number; end: number }> | null;
  readonly liftover: ColocLiftoverStats | null;
  readonly elapsedMs: number;
  readonly error?: string;
}

export interface ColocApiResponse {
  readonly schemaVersion: "phemesh-global-coloc-v1";
  readonly status: "ok" | "coverage_gate_failed" | "blocked" | "blocked_overlap" | "ineligible" | "error";
  readonly snapshotId: string;
  readonly queriedAt: string;
  readonly completedAt: string;
  readonly targetBuild: GenomeBuild;
  readonly window: Readonly<{ chrom: string; start: number; end: number; centerPos: number; windowKb: number }>;
  readonly cohort1: ColocCohortMeta;
  readonly cohort2: ColocCohortMeta;
  readonly overlaps: readonly CohortOverlapWarning[];
  readonly coloc: ColocResult | null;
  /** Optional GENCODE gene models in `window` on `targetBuild` for the regional gene track. */
  readonly genes?: readonly RegionGene[];
  readonly message: string | null;
  readonly sources: readonly SourceReceipt[];
}

const VALID_CHROMS = new Set<string>(CHROM_ORDER);

function parseBuildParam(raw: string | null): GenomeBuild | undefined | null {
  if (raw === null || raw.trim() === "") return undefined;
  const norm = raw.trim().toLowerCase();
  if (norm === "grch38" || norm === "hg38" || norm === "38") return "GRCh38";
  if (norm === "grch37" || norm === "hg19" || norm === "37") return "GRCh37";
  return null;
}

function parseBooleanParam(raw: string | null, fallback: boolean): boolean {
  if (raw === null || raw.trim() === "") return fallback;
  const v = raw.trim().toLowerCase();
  if (v === "1" || v === "true" || v === "yes") return true;
  if (v === "0" || v === "false" || v === "no") return false;
  return fallback;
}

export function parseColocSearchParams(
  params: URLSearchParams,
): { readonly ok: true; readonly query: ParsedColocQuery } | { readonly ok: false; readonly message: string } {
  const dataset1 = params.get("dataset1")?.trim() ?? "";
  const trait1 = params.get("trait1")?.trim() ?? "";
  const dataset2 = params.get("dataset2")?.trim() ?? "";
  const trait2 = params.get("trait2")?.trim() ?? "";
  const stratum1 = params.get("stratum1")?.trim() || undefined;
  const stratum2 = params.get("stratum2")?.trim() || undefined;

  if (!dataset1 || !trait1 || !dataset2 || !trait2) {
    return {
      ok: false,
      message: "Required query parameters: dataset1, trait1, dataset2, trait2, chrom, pos.",
    };
  }
  if (trait1.length > 160 || trait2.length > 160) {
    return { ok: false, message: "Trait phenocode exceeds maximum allowed length." };
  }

  const rawChrom = params.get("chrom")?.trim() ?? "";
  const chrom = rawChrom ? normalizeChrom(rawChrom) : "";
  if (!chrom || !VALID_CHROMS.has(chrom)) {
    return { ok: false, message: "Invalid or missing chromosome parameter (chrom)." };
  }

  const rawPos = params.get("pos")?.trim() ?? "";
  const pos = Number(rawPos);
  if (!rawPos || !Number.isSafeInteger(pos) || pos < 1) {
    return { ok: false, message: "Invalid or missing genomic position (pos must be a positive integer)." };
  }

  const build = parseBuildParam(params.get("build"));
  if (build === null) {
    return { ok: false, message: "Invalid build parameter (expected GRCh38 or GRCh37)." };
  }

  const rawWindowKb = params.get("windowKb")?.trim();
  let windowKb = DEFAULT_COLOC_WINDOW_KB;
  if (rawWindowKb) {
    const parsedKb = Number(rawWindowKb);
    if (!Number.isFinite(parsedKb) || parsedKb < 10 || parsedKb > MAX_COLOC_WINDOW_KB) {
      return {
        ok: false,
        message: `windowKb must be between 10 and ${MAX_COLOC_WINDOW_KB} kb.`,
      };
    }
    windowKb = Math.round(parsedKb);
  }

  const rawMinCsCov = params.get("minCsCoverage")?.trim();
  let minCsCoverage: number | undefined;
  if (rawMinCsCov) {
    const parsedCov = Number(rawMinCsCov);
    if (!Number.isFinite(parsedCov) || parsedCov < 0.5 || parsedCov > 0.95) {
      return {
        ok: false,
        message: "minCsCoverage must be between 0.50 and 0.95.",
      };
    }
    minCsCoverage = Number(parsedCov.toFixed(4));
  }

  const allowHla = parseBooleanParam(params.get("allowHla"), false);
  const allowOverlap = parseBooleanParam(params.get("allowOverlap"), false);
  const allowPvalTruncated = parseBooleanParam(params.get("allowPvalTruncated"), false);
  const includeLd = parseBooleanParam(params.get("includeLd"), true);

  const rawRef = params.get("ref")?.trim().toUpperCase() ?? "";
  const rawAlt = params.get("alt")?.trim().toUpperCase() ?? "";
  const validAlleles =
    /^[ACGT]{1,128}$/.test(rawRef) &&
    /^[ACGT]{1,128}$/.test(rawAlt) &&
    rawRef !== rawAlt;

  return {
    ok: true,
    query: {
      dataset1,
      trait1,
      ...(stratum1 ? { stratum1 } : {}),
      dataset2,
      trait2,
      ...(stratum2 ? { stratum2 } : {}),
      chrom,
      pos,
      ...(validAlleles ? { ref: rawRef, alt: rawAlt } : {}),
      ...(build ? { build } : {}),
      windowKb,
      ...(minCsCoverage !== undefined ? { minCsCoverage } : {}),
      allowHla,
      allowOverlap,
      ...(allowPvalTruncated ? { allowPvalTruncated: true } : {}),
      includeLd,
    },
  };
}
