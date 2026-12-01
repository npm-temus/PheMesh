import type { DatasetAncestryGroup, DatasetModality } from "@/lib/datasets";
import type { AlleleOrientation, EffectScaleKind } from "@/lib/genomics/allele-alignment";
import type { GenomeBuild } from "@/lib/genomics/genome-build";
import type { ReleaseKind, SourceReceipt } from "@/lib/pheweb/provenance-types";
import type { ParsedVariant } from "@/lib/variants";

export type ParsedCompareQuery =
  | Readonly<{
      kind: "rsid";
      /** Normalized lowercase rsID, e.g. `rs7903146`. */
      rsid: string;
      raw: string;
    }>
  | Readonly<{
      kind: "variant_id";
      variant: ParsedVariant;
      /** Canonical `chrom:pos:ref:alt` representation. */
      canonicalId: string;
      requestedBuild: GenomeBuild;
      raw: string;
    }>;

export type CohortVariantStatus =
  | "pending"
  | "ready"
  | "not_found"
  | "build_mismatch"
  | "unavailable"
  | "slow"
  | "invalid"
  | "no_data";

export type CohortResolutionMethod =
  | "direct_id"
  | "swapped_alleles"
  | "rsid_autocomplete"
  | "same_build_fallback"
  | "bridged_via_rsid"
  | "lifted_coordinate";

export interface CohortLiftoverInfo {
  readonly fromBuild: GenomeBuild;
  readonly toBuild: GenomeBuild;
  readonly sourceVariantId: string;
  readonly liftedVariantId: string;
  readonly strand: "+" | "-";
  readonly chain: string;
}

export interface CohortStratumDescriptor {
  readonly id: string;
  readonly label: string;
  readonly pooled: boolean;
}

export interface CohortAssociationCandidate {
  /** Composite stable key `${phenocode}::${stratumId}`. */
  readonly key: string;
  readonly phenocode: string;
  readonly label: string;
  readonly category: string | null;
  readonly stratumId: string;
  readonly stratumLabel: string;
  readonly pooled: boolean;
  readonly pval: number;
  readonly atFloor: boolean;
  readonly beta: number | null;
  readonly se: number | null;
  readonly af: number | null;
  readonly caseAf: number | null;
  readonly controlAf: number | null;
  readonly maf: number | null;
  readonly samples: number | null;
  readonly cases: number | null;
  readonly controls: number | null;
  readonly consequence: string | null;
  readonly effectScale: EffectScaleKind;
  readonly effectScaleReason?: string | null;
  readonly phenoHref: string;
}

export interface CohortResolvedVariant {
  readonly variantId: string;
  readonly chrom: string;
  readonly pos: number;
  readonly ref: string;
  readonly alt: string;
  readonly rsids: readonly string[];
  readonly geneName: string | null;
  readonly consequence: string | null;
  readonly variantHref: string;
}

export interface CompareDatasetDescriptor {
  readonly datasetId: string;
  readonly datasetName: string;
  readonly shortName: string;
  readonly ancestryGroup: DatasetAncestryGroup;
  readonly modality: DatasetModality;
  readonly genomeBuild: GenomeBuild | null;
  readonly apiLabel: string;
  readonly cohortLabel: string | null;
  readonly binaryEffectScale: "log_odds" | null;
  readonly participants: string | null;
  readonly dataUsageUrl: string | null;
  readonly homeHref: string;
}

export interface CohortVariantResult extends CompareDatasetDescriptor {
  readonly status: CohortVariantStatus;
  readonly resolutionMethod?: CohortResolutionMethod;
  readonly bridgedRsid?: string | null;
  readonly liftover?: CohortLiftoverInfo | null;
  readonly releaseId?: string | null;
  readonly releaseKind?: ReleaseKind | null;
  readonly sources?: readonly SourceReceipt[];
  readonly variant?: CohortResolvedVariant;
  readonly strata: readonly CohortStratumDescriptor[];
  readonly associations: readonly CohortAssociationCandidate[];
  /** Total non-null-pval associations reported before safety truncation. */
  readonly totalAssociations: number;
  readonly retrievedAt: string | null;
  readonly elapsedMs: number;
  readonly message?: string;
}

export interface GlobalVariantCompareResponse {
  readonly schemaVersion: "pheweb-global-variant-compare-v2";
  readonly query: ParsedCompareQuery;
  readonly queriedAt: string;
  readonly completedAt: string;
  readonly snapshotId: string;
  readonly localReleaseId: string | null;
  readonly localReleaseKind: ReleaseKind | null;
  readonly sources: readonly SourceReceipt[];
  readonly bridgedRsid: string | null;
  readonly liftover: CohortLiftoverInfo | null;
  readonly defaultOrientation: AlleleOrientation | null;
  readonly cohorts: readonly CohortVariantResult[];
}

export type CompareStreamEvent =
  | Readonly<{
      type: "start";
      query: ParsedCompareQuery;
      queriedAt: string;
      datasets: readonly CompareDatasetDescriptor[];
    }>
  | Readonly<{
      type: "cohort";
      result: CohortVariantResult;
    }>
  | Readonly<{
      type: "done";
      completedAt: string;
      snapshotId: string;
      localReleaseId: string | null;
      localReleaseKind: ReleaseKind | null;
      sources: readonly SourceReceipt[];
      bridgedRsid: string | null;
      liftover: CohortLiftoverInfo | null;
      defaultOrientation: AlleleOrientation | null;
    }>;
