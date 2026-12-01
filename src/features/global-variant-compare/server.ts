import "server-only";

import { requireGenomeBuild } from "@/features/visualizations-next/contracts";
import { orderDatasets } from "@/features/global-search/format";
import {
  LOCAL_DATASET,
  datasetApiLabel,
  datasetHref,
  datasetSwitchHref,
  datasetsWithLocal,
  type Dataset,
} from "@/lib/datasets";
import {
  alignAssociationStats,
  classifyAlleleAlignment,
  resolveEffectScale,
  type AlleleOrientation,
} from "@/lib/genomics/allele-alignment";
import type { GenomeBuild } from "@/lib/genomics/genome-build";
import { liftoverVariant } from "@/lib/genomics/liftover";
import { searchAutocomplete } from "@/lib/pheweb/autocomplete";
import { getLocalDataset, type LocalDatasetMetadata } from "@/lib/pheweb/local-dataset";
import { hasLocalRelease, isNoValidRelease, localReleaseIdentity } from "@/lib/pheweb/paths";
import { variantPhewasSource } from "@/lib/pheweb/phewas";
import {
  getDatasetProvenance,
  scientificDigest,
  withProvenanceCapture,
} from "@/lib/pheweb/provenance";
import type { ReleaseKind, SourceReceipt } from "@/lib/pheweb/provenance-types";
import { publicVariantByGroup } from "@/lib/pheweb/public-adapter";
import { PublicSourceError } from "@/lib/pheweb/public-http";
import {
  InvalidPublicData,
  PUBLIC_COHORT,
  publicLabels,
  type PublicAssociation,
} from "@/lib/pheweb/public-model";
import {
  publicSearch,
  publicStrata,
  publicVariant,
} from "@/lib/pheweb/public-source";
import { isPValueUnderflow } from "@/lib/pvalues";
import {
  canonicalVariantId,
  parseDecodedVariantId,
  type ParsedVariant,
} from "@/lib/variants";
import type {
  CohortAssociationCandidate,
  CohortLiftoverInfo,
  CohortResolutionMethod,
  CohortStratumDescriptor,
  CohortVariantResult,
  CompareDatasetDescriptor,
  GlobalVariantCompareResponse,
  ParsedCompareQuery,
} from "./contracts";
import { filterCohortAssociations } from "./model";

/**
 * Per-cohort deadline so one slow upstream portal never blocks fast cohorts.
 * Matches global-search's 10-12 s envelope while allowing slower portals to
 * continue populating the server cache in the background.
 */
export const COHORT_COMPARE_DEADLINE_MS = 12_000;

/**
 * Hard safety ceiling on associations serialized per cohort (above EstBB's
 * 5,491-phenotype catalog so every real cohort keeps 100% trait coverage).
 */
export const MAX_ASSOCIATIONS_PER_COHORT = 6_000;

const CANONICAL_RSID_RE = /^rs[1-9]\d{0,11}$/i;

/**
 * Priority order for selecting the default reference allele orientation on rsID searches.
 * Canonical forward-strand reference portals (FinnGen, UKB, EstBB, TPMI, BBJ, KoGES)
 * take precedence ahead of portals whose non-reference effect-allele conventions can differ
 * from genomic REF/ALT orientation (`ckb`, `mgi-biovu`).
 */
export const ORIENTATION_PRIORITY: readonly string[] = [
  "finngen-r13",
  "ukb-topmed",
  "estbb",
  "tpmi",
  "ukb-saige",
  "bbj",
  "koges",
  "finngen-mvp-ukbb",
  "local",
  "clsa",
  "cartagene",
  "estbb-ukb-nmr",
  "helios-sg",
  "ukb-imaging",
  "pan-ukbb-afr",
  "pan-ukbb-csa",
  "pan-ukbb-amr",
  "qgp",
  "ckb",
  "mgi-biovu",
];

export type CompareDatasetDescriptorWithMeta = CompareDatasetDescriptor & {
  readonly identityStatus?: "confirmed" | "unverified";
  readonly overlapGroups?: readonly string[];
  readonly declaredDisjointPublic?: boolean;
};

export function describeCompareDatasets(): readonly CompareDatasetDescriptorWithMeta[] {
  return orderDatasets(datasetsWithLocal(getLocalDataset(), hasLocalRelease())).map((dataset) =>
    toDatasetDescriptor(dataset),
  );
}

export function toDatasetDescriptor(
  dataset: Dataset | LocalDatasetMetadata,
): CompareDatasetDescriptorWithMeta {
  const localMeta = dataset as LocalDatasetMetadata;
  return {
    datasetId: dataset.id,
    datasetName: dataset.name,
    shortName: dataset.shortName,
    ancestryGroup: dataset.ancestryGroup,
    modality: dataset.modality,
    genomeBuild: dataset.genomeBuild,
    apiLabel: datasetApiLabel(dataset),
    cohortLabel: dataset.cohortLabel ?? null,
    binaryEffectScale: dataset.binaryEffectScale ?? null,
    participants: dataset.participants,
    dataUsageUrl: dataset.dataUsage?.url ?? null,
    homeHref: datasetSwitchHref(dataset),
    ...(dataset.identityStatus !== undefined ? { identityStatus: dataset.identityStatus } : {}),
    ...(localMeta.overlapGroups !== undefined ? { overlapGroups: localMeta.overlapGroups } : {}),
    ...(localMeta.declaredDisjointPublic !== undefined
      ? { declaredDisjointPublic: localMeta.declaredDisjointPublic }
      : {}),
  };
}

function exactRsidInText(rsidLower: string, text: string | null | undefined): boolean {
  if (!text) return false;
  return text.toLowerCase().split(/[^a-z0-9]+/).includes(rsidLower);
}

function rsidListContains(rsids: readonly string[], targetLower: string): boolean {
  return rsids.some((entry) => entry.trim().toLowerCase() === targetLower);
}

function sortAssociations(
  rows: CohortAssociationCandidate[],
): CohortAssociationCandidate[] {
  return rows.sort(
    (a, b) =>
      a.pval - b.pval ||
      (a.beta === null ? 1 : 0) - (b.beta === null ? 1 : 0) ||
      a.label.localeCompare(b.label, "en") ||
      a.stratumId.localeCompare(b.stratumId, "en"),
  );
}

function buildPublicAssociationCandidates(
  dataset: Dataset,
  identity: PublicAssociation,
  rows: readonly PublicAssociation[],
  stratum: CohortStratumDescriptor,
  includeAncestryQuery: boolean,
): CohortAssociationCandidate[] {
  const out: CohortAssociationCandidate[] = [];
  for (const row of rows) {
    if (!row.phenocode || row.pval === null || !Number.isFinite(row.pval)) continue;
    const label = row.label?.trim() || row.phenocode;
    const af = row.af ?? identity.af ?? null;
    const scaleResolution = resolveEffectScale(
      dataset,
      {
        cases: row.cases,
        controls: row.controls,
        samples: row.samples,
      },
      {
        phenocode: row.phenocode,
        label,
        category: row.category,
        oddsRatio: row.oddsRatio,
      },
    );
    const basePhenoHref = datasetHref(dataset, "pheno", row.phenocode);
    const phenoHref = includeAncestryQuery
      ? `${basePhenoHref}?ancestry=${encodeURIComponent(stratum.id)}`
      : basePhenoHref;
    out.push({
      key: `${row.phenocode}::${stratum.id}`,
      phenocode: row.phenocode,
      label,
      category: row.category,
      stratumId: stratum.id,
      stratumLabel: stratum.label,
      pooled: stratum.pooled,
      pval: row.pval,
      atFloor: isPValueUnderflow(row.pval),
      beta: row.beta,
      se: row.se,
      af,
      caseAf: row.caseAf ?? null,
      controlAf: row.controlAf ?? null,
      maf: row.maf,
      samples: row.samples,
      cases: row.cases,
      controls: row.controls,
      consequence: row.consequence ?? identity.consequence ?? null,
      effectScale: scaleResolution.scale,
      effectScaleReason: scaleResolution.reason,
      phenoHref,
    });
  }
  return out;
}

function dashId(variant: ParsedVariant): string {
  return `${variant.chrom}-${variant.pos}-${variant.ref}-${variant.alt}`;
}

interface PublicVariantBundle {
  readonly variant: ParsedVariant;
  readonly identity: PublicAssociation;
  readonly rsids: readonly string[];
  readonly strata: readonly CohortStratumDescriptor[];
  readonly associations: readonly CohortAssociationCandidate[];
  readonly totalAssociations: number;
}

async function fetchPublicVariantBundle(
  dataset: Dataset,
  variant: ParsedVariant,
  signal?: AbortSignal,
): Promise<PublicVariantBundle | null> {
  const id = dashId(variant);
  if (dataset.publicApi === "pheweb2") {
    const allStrata = await publicStrata(dataset);
    const present = (await publicVariantByGroup(dataset, id, allStrata, (group) => group.sourceCode, signal))
      .map(({ group, found }) => ({ stratum: { id: group.id, label: group.label, pooled: group.pooled }, found }));
    if (present.length === 0) return null;
    const identity = present[0].found.identity;
    const rsids = [
      ...new Set(present.flatMap((entry) => publicLabels(entry.found.identity.rsids))),
    ];
    const strata = present.map((entry) => entry.stratum);
    const allRows = present.flatMap((entry) =>
      buildPublicAssociationCandidates(
        dataset,
        entry.found.identity,
        entry.found.rows,
        entry.stratum,
        true,
      ),
    );
    sortAssociations(allRows);
    const resolvedVariant: ParsedVariant = {
      chrom: identity.chrom ?? variant.chrom,
      pos: identity.pos ?? variant.pos,
      ref: (identity.ref ?? variant.ref).toUpperCase(),
      alt: (identity.alt ?? variant.alt).toUpperCase(),
    };
    return {
      variant: resolvedVariant,
      identity,
      rsids,
      strata,
      associations: allRows.slice(0, MAX_ASSOCIATIONS_PER_COHORT),
      totalAssociations: allRows.length,
    };
  }

  let found: Awaited<ReturnType<typeof publicVariant>>;
  try {
    found = await publicVariant(dataset, id, undefined, signal);
  } catch (error) {
    if (error instanceof PublicSourceError && error.reason === "not_found") {
      return null;
    }
    throw error;
  }
  const stratum: CohortStratumDescriptor = {
    id: PUBLIC_COHORT,
    label: dataset.cohortLabel ?? "Study cohort",
    pooled: false,
  };
  const allRows = buildPublicAssociationCandidates(
    dataset,
    found.identity,
    found.rows,
    stratum,
    false,
  );
  sortAssociations(allRows);
  const resolvedVariant: ParsedVariant = {
    chrom: found.identity.chrom ?? variant.chrom,
    pos: found.identity.pos ?? variant.pos,
    ref: (found.identity.ref ?? variant.ref).toUpperCase(),
    alt: (found.identity.alt ?? variant.alt).toUpperCase(),
  };
  return {
    variant: resolvedVariant,
    identity: found.identity,
    rsids: publicLabels(found.identity.rsids),
    strata: [stratum],
    associations: allRows.slice(0, MAX_ASSOCIATIONS_PER_COHORT),
    totalAssociations: allRows.length,
  };
}

async function fetchPublicVariantWithAlleleSwap(
  dataset: Dataset,
  variant: ParsedVariant,
  signal?: AbortSignal,
): Promise<{ bundle: PublicVariantBundle; swapped: boolean } | null> {
  const direct = await fetchPublicVariantBundle(dataset, variant, signal);
  if (direct) return { bundle: direct, swapped: false };
  // Remote Cloud Tabix already matches both (ref, alt) and (alt, ref) in a single pass.
  if (dataset.publicApi === "remote_tabix" || variant.ref === variant.alt) return null;
  const swappedVariant: ParsedVariant = {
    chrom: variant.chrom,
    pos: variant.pos,
    ref: variant.alt,
    alt: variant.ref,
  };
  const flipped = await fetchPublicVariantBundle(dataset, swappedVariant, signal);
  return flipped ? { bundle: flipped, swapped: true } : null;
}

function tryLocalReleaseIdentity(): { releaseId: string; releaseKind: ReleaseKind } | null {
  try {
    return localReleaseIdentity();
  } catch (error) {
    if (isNoValidRelease(error)) return null;
    throw error;
  }
}

function deduplicateReceipts(receipts: readonly SourceReceipt[]): readonly SourceReceipt[] {
  const byKey = new Map<string, SourceReceipt>();
  for (const receipt of receipts) {
    const key = `${receipt.sourceId}\0${receipt.contentDigest}\0${receipt.identityKind}`;
    if (!byKey.has(key)) byKey.set(key, receipt);
  }
  return [...byKey.values()].sort((a, b) =>
    a.sourceId < b.sourceId
      ? -1
      : a.sourceId > b.sourceId
        ? 1
        : a.contentDigest.localeCompare(b.contentDigest),
  );
}

function earliestRetrievedAt(receipts: readonly SourceReceipt[]): string | null {
  if (receipts.length === 0) return null;
  let earliest = receipts[0].retrievedAt;
  for (let i = 1; i < receipts.length; i += 1) {
    if (receipts[i].retrievedAt < earliest) earliest = receipts[i].retrievedAt;
  }
  return earliest;
}

function buildReadyCohortResult(
  descriptor: CompareDatasetDescriptor,
  dataset: Dataset,
  bundle: {
    variant: ParsedVariant;
    rsids: readonly string[];
    geneName: string | null;
    consequence: string | null;
    strata: readonly CohortStratumDescriptor[];
    associations: readonly CohortAssociationCandidate[];
    totalAssociations: number;
  },
  resolutionMethod: CohortResolutionMethod,
  retrievedAt: string | null,
  elapsedMs: number,
  options?: {
    readonly bridgedRsid?: string | null;
    readonly liftover?: CohortLiftoverInfo | null;
    readonly releaseId?: string | null;
    readonly releaseKind?: ReleaseKind | null;
    readonly sources?: readonly SourceReceipt[];
  },
): CohortVariantResult {
  const variantId = canonicalVariantId(bundle.variant);
  return {
    ...descriptor,
    status: "ready",
    resolutionMethod,
    ...(options?.bridgedRsid !== undefined ? { bridgedRsid: options.bridgedRsid } : {}),
    ...(options?.liftover !== undefined ? { liftover: options.liftover } : {}),
    ...(options?.releaseId !== undefined ? { releaseId: options.releaseId } : {}),
    ...(options?.releaseKind !== undefined ? { releaseKind: options.releaseKind } : {}),
    ...(options?.sources !== undefined ? { sources: options.sources } : {}),
    variant: {
      variantId,
      chrom: bundle.variant.chrom,
      pos: bundle.variant.pos,
      ref: bundle.variant.ref,
      alt: bundle.variant.alt,
      rsids: bundle.rsids,
      geneName: bundle.geneName,
      consequence: bundle.consequence,
      variantHref: datasetHref(dataset, "variant", variantId),
    },
    strata: bundle.strata,
    associations: bundle.associations,
    totalAssociations: bundle.totalAssociations,
    retrievedAt,
    elapsedMs,
  };
}

function emptyCohortResult(
  descriptor: CompareDatasetDescriptor,
  status: CohortVariantResult["status"],
  elapsedMs: number,
  message?: string,
  provenance?: {
    readonly releaseId?: string | null;
    readonly releaseKind?: ReleaseKind | null;
    readonly sources?: readonly SourceReceipt[];
    readonly retrievedAt?: string | null;
    readonly resolutionMethod?: CohortResolutionMethod;
    readonly liftover?: CohortLiftoverInfo | null;
  },
): CohortVariantResult {
  return {
    ...descriptor,
    status,
    ...(provenance?.releaseId !== undefined ? { releaseId: provenance.releaseId } : {}),
    ...(provenance?.releaseKind !== undefined ? { releaseKind: provenance.releaseKind } : {}),
    ...(provenance?.sources !== undefined ? { sources: provenance.sources } : {}),
    ...(provenance?.resolutionMethod !== undefined ? { resolutionMethod: provenance.resolutionMethod } : {}),
    ...(provenance?.liftover !== undefined ? { liftover: provenance.liftover } : {}),
    strata: [],
    associations: [],
    totalAssociations: 0,
    retrievedAt: provenance?.retrievedAt ?? null,
    elapsedMs,
    ...(message ? { message } : {}),
  };
}

async function queryLocalVariantBundle(
  dataset: Dataset,
  variant: ParsedVariant,
  signal?: AbortSignal,
): Promise<{
  status: "ready";
  variant: ParsedVariant;
  rsids: readonly string[];
  geneName: string | null;
  consequence: string | null;
  strata: readonly CohortStratumDescriptor[];
  associations: readonly CohortAssociationCandidate[];
  totalAssociations: number;
} | { status: "not_found" | "no_data" | "invalid" | "unavailable" }> {
  const result = await variantPhewasSource(
    variant.chrom,
    variant.pos,
    variant.ref,
    variant.alt,
    { signal },
  );
  if (result.status === "variant_not_found") return { status: "not_found" };
  if (result.status === "no_valid_release" || result.status === "release_object_missing") {
    return { status: "no_data" };
  }
  if (result.status === "source_invalid") return { status: "invalid" };
  if (result.status !== "ready") return { status: "unavailable" };

  const strata: CohortStratumDescriptor[] = result.ancestries.map((entry) => ({
    id: entry.id,
    label: entry.label,
    pooled: entry.pooled,
  }));
  const byId = new Map(strata.map((s) => [s.id, s]));
  const allRows: CohortAssociationCandidate[] = [];
  for (const traitRow of result.rows) {
    for (const ancestry of result.ancestries) {
      const stat = traitRow.stats[ancestry.id];
      if (!stat || stat.pval === null || !Number.isFinite(stat.pval)) continue;
      const stratum = byId.get(ancestry.id)!;
      const cases = stat.num_cases ?? null;
      const controls = stat.num_controls ?? null;
      const samples = stat.num_samples ?? null;
      const scaleResolution = resolveEffectScale(
        dataset,
        { cases, controls, samples },
        {
          phenocode: traitRow.trait,
          label: traitRow.trait_label,
          category: traitRow.category,
        },
      );
      allRows.push({
        key: `${traitRow.trait}::${ancestry.id}`,
        phenocode: traitRow.trait,
        label: traitRow.trait_label?.trim() || traitRow.trait,
        category: traitRow.category,
        stratumId: stratum.id,
        stratumLabel: stratum.label,
        pooled: stratum.pooled,
        pval: stat.pval,
        atFloor: isPValueUnderflow(stat.pval),
        beta: stat.beta,
        se: stat.se,
        af: stat.af,
        caseAf: null,
        controlAf: null,
        maf: stat.maf,
        samples,
        cases,
        controls,
        consequence: traitRow.consequence ?? result.variant.consequence ?? null,
        effectScale: scaleResolution.scale,
        effectScaleReason: scaleResolution.reason,
        phenoHref: `${datasetHref(dataset, "pheno", traitRow.trait)}?ancestry=${encodeURIComponent(ancestry.id)}`,
      });
    }
  }
  sortAssociations(allRows);
  return {
    status: "ready",
    variant: {
      chrom: result.variant.chrom,
      pos: result.variant.pos,
      ref: result.variant.ref.toUpperCase(),
      alt: result.variant.alt.toUpperCase(),
    },
    rsids: result.variant.rsids,
    geneName: result.variant.gene_name,
    consequence: result.variant.consequence,
    strata,
    associations: allRows.slice(0, MAX_ASSOCIATIONS_PER_COHORT),
    totalAssociations: allRows.length,
  };
}

function deduplicateParsedVariants(variants: readonly ParsedVariant[]): ParsedVariant[] {
  const seen = new Set<string>();
  const out: ParsedVariant[] = [];
  for (const variant of variants) {
    const id = canonicalVariantId(variant);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(variant);
  }
  return out;
}

function alignmentRank(preferred: AlleleOrientation, candidate: ParsedVariant): number {
  const status = classifyAlleleAlignment(preferred, { ref: candidate.ref, alt: candidate.alt }).status;
  switch (status) {
    case "aligned":
      return 0;
    case "flipped":
      return 1;
    case "strand_flipped":
      return 2;
    case "strand_and_allele_flipped":
      return 3;
    case "palindromic_ambiguous":
      return 4;
    default:
      return 5;
  }
}

function rankCandidatesForAlleles(
  candidates: readonly ParsedVariant[],
  preferred?: AlleleOrientation | null,
): ParsedVariant[] {
  if (!preferred || candidates.length <= 1) return [...candidates];
  return candidates
    .map((candidate, index) => ({ candidate, index, score: alignmentRank(preferred, candidate) }))
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map((entry) => entry.candidate);
}

interface RsidCandidateOptions {
  readonly preferredAlleles?: AlleleOrientation | null;
  readonly onCandidates?: (candidates: readonly ParsedVariant[]) => void;
}

async function queryLocalCohort(
  dataset: Dataset,
  descriptor: CompareDatasetDescriptor,
  query: ParsedCompareQuery,
  signal?: AbortSignal,
  options?: RsidCandidateOptions,
): Promise<CohortVariantResult> {
  const startedAt = Date.now();
  if (dataset.genomeBuild !== "GRCh38") {
    return emptyCohortResult(descriptor, "no_data", Date.now() - startedAt, "Local dataset build is not GRCh38.");
  }
  // Yield once so public HTTP requests start before synchronous SQLite reads run.
  await Promise.resolve();
  if (signal?.aborted) {
    return emptyCohortResult(descriptor, "unavailable", Date.now() - startedAt);
  }
  try {
    const localProv = tryLocalReleaseIdentity();
    const { value, receipts } = await withProvenanceCapture(async () => {
      if (query.kind === "rsid") {
        const hits = searchAutocomplete(
          query.rsid,
          25,
          undefined,
          requireGenomeBuild(dataset.genomeBuild!),
        );
        const rawCandidates = deduplicateParsedVariants(
          hits
            .filter(
              (row) =>
                row.kind === "variant" &&
                (exactRsidInText(query.rsid, row.label) || exactRsidInText(query.rsid, row.extra)),
            )
            .map((row) => parseDecodedVariantId(row.value))
            .filter((v): v is ParsedVariant => v !== null),
        );
        if (rawCandidates.length === 0) {
          return { kind: "empty" as const, status: "not_found" as const };
        }
        if (rawCandidates.length > 1) {
          options?.onCandidates?.(rawCandidates);
        }
        const candidates = rankCandidatesForAlleles(rawCandidates, options?.preferredAlleles);
        for (const candidate of candidates) {
          if (signal?.aborted) {
            return { kind: "empty" as const, status: "unavailable" as const };
          }
          const bundle = await queryLocalVariantBundle(dataset, candidate, signal);
          if (bundle.status === "ready") {
            return { kind: "ready" as const, bundle, resolutionMethod: "rsid_autocomplete" as const };
          }
          if (bundle.status !== "not_found") {
            return { kind: "empty" as const, status: bundle.status };
          }
        }
        return { kind: "empty" as const, status: "not_found" as const };
      }

      if (query.requestedBuild !== "GRCh38") {
        return {
          kind: "empty" as const,
          status: "build_mismatch" as const,
          message: `GRCh38 cohort — not queried with ${query.requestedBuild} coordinates.`,
        };
      }

      const direct = await queryLocalVariantBundle(dataset, query.variant, signal);
      if (direct.status === "ready") {
        return { kind: "ready" as const, bundle: direct, resolutionMethod: "direct_id" as const };
      }
      if (direct.status !== "not_found") {
        return { kind: "empty" as const, status: direct.status };
      }
      if (query.variant.ref !== query.variant.alt) {
        const swapped = await queryLocalVariantBundle(
          dataset,
          {
            chrom: query.variant.chrom,
            pos: query.variant.pos,
            ref: query.variant.alt,
            alt: query.variant.ref,
          },
          signal,
        );
        if (swapped.status === "ready") {
          return { kind: "ready" as const, bundle: swapped, resolutionMethod: "swapped_alleles" as const };
        }
      }
      return { kind: "empty" as const, status: "not_found" as const };
    });

    const retrievedAt = earliestRetrievedAt(receipts);
    const provMeta = {
      releaseId: localProv?.releaseId ?? null,
      releaseKind: localProv?.releaseKind ?? null,
      sources: receipts,
      retrievedAt,
    };

    if (value.kind !== "ready") {
      return emptyCohortResult(descriptor, value.status, Date.now() - startedAt, value.message, provMeta);
    }
    return buildReadyCohortResult(
      descriptor,
      dataset,
      value.bundle,
      value.resolutionMethod,
      retrievedAt,
      Date.now() - startedAt,
      provMeta,
    );
  } catch (error) {
    if (isNoValidRelease(error)) {
      return emptyCohortResult(descriptor, "no_data", Date.now() - startedAt);
    }
    console.error("[global-variant-compare] local cohort query failed:", error);
    return emptyCohortResult(descriptor, "unavailable", Date.now() - startedAt);
  }
}

async function queryLocalByCoordinateFallback(
  dataset: Dataset,
  descriptor: CompareDatasetDescriptor,
  peerCoord: ParsedVariant,
  options: {
    readonly resolutionMethod?: CohortResolutionMethod;
    readonly expectedRsid?: string | null;
    readonly bridgedRsid?: string | null;
    readonly liftover?: CohortLiftoverInfo | null;
    readonly signal?: AbortSignal;
  },
): Promise<CohortVariantResult> {
  const startedAt = Date.now();
  if (options.signal?.aborted) {
    return emptyCohortResult(descriptor, "unavailable", Date.now() - startedAt);
  }
  try {
    const localProv = tryLocalReleaseIdentity();
    const { value, receipts } = await withProvenanceCapture(async () => {
      const attempt = async (candidate: ParsedVariant) => {
        const bundle = await queryLocalVariantBundle(dataset, candidate, options.signal);
        if (bundle.status !== "ready") return bundle;
        if (
          options.expectedRsid &&
          bundle.rsids.length > 0 &&
          !rsidListContains(bundle.rsids, options.expectedRsid)
        ) {
          return { status: "not_found" as const };
        }
        if (
          options.resolutionMethod === "lifted_coordinate" &&
          classifyAlleleAlignment(
            { ref: peerCoord.ref, alt: peerCoord.alt },
            { ref: bundle.variant.ref, alt: bundle.variant.alt },
          ).status === "incompatible"
        ) {
          return { status: "not_found" as const };
        }
        return bundle;
      };

      const direct = await attempt(peerCoord);
      if (direct.status === "ready") return direct;
      if (direct.status !== "not_found") return direct;
      if (peerCoord.ref !== peerCoord.alt && !options.signal?.aborted) {
        return attempt({
          chrom: peerCoord.chrom,
          pos: peerCoord.pos,
          ref: peerCoord.alt,
          alt: peerCoord.ref,
        });
      }
      return { status: "not_found" as const };
    });

    const retrievedAt = earliestRetrievedAt(receipts);
    const provMeta = {
      releaseId: localProv?.releaseId ?? null,
      releaseKind: localProv?.releaseKind ?? null,
      sources: receipts,
      retrievedAt,
      ...(options.liftover
        ? { resolutionMethod: options.resolutionMethod, liftover: options.liftover }
        : {}),
    };

    if (value.status !== "ready") {
      return emptyCohortResult(descriptor, value.status, Date.now() - startedAt, undefined, provMeta);
    }
    return buildReadyCohortResult(
      descriptor,
      dataset,
      value,
      options.resolutionMethod ?? "same_build_fallback",
      retrievedAt,
      Date.now() - startedAt,
      {
        bridgedRsid: options.bridgedRsid,
        liftover: options.liftover,
        ...provMeta,
      },
    );
  } catch (error) {
    if (isNoValidRelease(error)) {
      return emptyCohortResult(descriptor, "no_data", Date.now() - startedAt);
    }
    console.error("[global-variant-compare] local fallback lookup failed:", error);
    return emptyCohortResult(descriptor, "unavailable", Date.now() - startedAt);
  }
}

async function queryPublicCohortByRsid(
  dataset: Dataset,
  descriptor: CompareDatasetDescriptor,
  rsid: string,
  resolutionMethod: "rsid_autocomplete" | "bridged_via_rsid",
  bridgedRsid: string | null,
  signal?: AbortSignal,
  options?: RsidCandidateOptions,
): Promise<CohortVariantResult> {
  const startedAt = Date.now();
  const provenance = getDatasetProvenance(dataset);
  try {
    const { value, receipts } = await withProvenanceCapture(async () => {
      const suggestions = await publicSearch(dataset, rsid, signal);
      const exactMatches = suggestions.filter(
        (row) =>
          row.type === "variant" &&
          (exactRsidInText(rsid, row.label) || exactRsidInText(rsid, row.value)),
      );
      const rawVariants = deduplicateParsedVariants(
        exactMatches
          .map((row) => parseDecodedVariantId(row.value))
          .filter((v): v is ParsedVariant => v !== null),
      );
      if (rawVariants.length === 0) return null;
      if (rawVariants.length > 1) {
        options?.onCandidates?.(rawVariants);
      }
      const variants = rankCandidatesForAlleles(rawVariants, options?.preferredAlleles);
      for (const candidate of variants) {
        if (signal?.aborted) return null;
        const bundle = await fetchPublicVariantBundle(dataset, candidate, signal);
        if (bundle) return bundle;
      }
      return null;
    });
    const retrieved = earliestRetrievedAt(receipts);
    const provMeta = {
      releaseId: provenance.releaseId,
      releaseKind: provenance.releaseKind,
      sources: receipts,
      retrievedAt: retrieved,
    };
    if (!value) {
      return emptyCohortResult(descriptor, "not_found", Date.now() - startedAt, undefined, provMeta);
    }
    return buildReadyCohortResult(
      descriptor,
      dataset,
      {
        variant: value.variant,
        rsids: value.rsids,
        geneName: publicLabels(value.identity.genes)[0] ?? null,
        consequence: value.identity.consequence,
        strata: value.strata,
        associations: value.associations,
        totalAssociations: value.totalAssociations,
      },
      resolutionMethod,
      retrieved,
      Date.now() - startedAt,
      {
        bridgedRsid,
        ...provMeta,
      },
    );
  } catch (error) {
    if (error instanceof InvalidPublicData) {
      return emptyCohortResult(descriptor, "invalid", Date.now() - startedAt);
    }
    if (error instanceof PublicSourceError) {
      return error.reason === "not_found"
        ? emptyCohortResult(descriptor, "not_found", Date.now() - startedAt, undefined, {
            releaseId: provenance.releaseId,
            releaseKind: provenance.releaseKind,
            sources: [],
          })
        : emptyCohortResult(descriptor, "unavailable", Date.now() - startedAt, error.message);
    }
    console.error(`[global-variant-compare] ${dataset.id} rsID lookup failed:`, error);
    return emptyCohortResult(descriptor, "unavailable", Date.now() - startedAt);
  }
}

async function queryPublicCohortByCoordinate(
  dataset: Dataset,
  descriptor: CompareDatasetDescriptor,
  variant: ParsedVariant,
  options: {
    resolutionMethod: "direct_id" | "same_build_fallback" | "lifted_coordinate";
    expectedRsid?: string | null;
    bridgedRsid?: string | null;
    liftover?: CohortLiftoverInfo | null;
    signal?: AbortSignal;
  },
): Promise<CohortVariantResult> {
  const startedAt = Date.now();
  const provenance = getDatasetProvenance(dataset);
  try {
    const { value, receipts } = await withProvenanceCapture(() =>
      fetchPublicVariantWithAlleleSwap(dataset, variant, options.signal),
    );
    const retrieved = earliestRetrievedAt(receipts);
    const provMeta = {
      releaseId: provenance.releaseId,
      releaseKind: provenance.releaseKind,
      sources: receipts,
      retrievedAt: retrieved,
      ...(options.liftover
        ? { resolutionMethod: options.resolutionMethod, liftover: options.liftover }
        : {}),
    };
    if (!value) {
      return emptyCohortResult(descriptor, "not_found", Date.now() - startedAt, undefined, provMeta);
    }
    // Fail closed on same-build/lifted fallback when the target cohort explicitly names a DIFFERENT rsID.
    if (
      options.expectedRsid &&
      value.bundle.rsids.length > 0 &&
      !rsidListContains(value.bundle.rsids, options.expectedRsid)
    ) {
      return emptyCohortResult(descriptor, "not_found", Date.now() - startedAt, undefined, provMeta);
    }
    // Fail closed on lifted coordinates if the returned alleles are incompatible with the lifted variant.
    if (
      options.resolutionMethod === "lifted_coordinate" &&
      classifyAlleleAlignment(
        { ref: variant.ref, alt: variant.alt },
        { ref: value.bundle.variant.ref, alt: value.bundle.variant.alt },
      ).status === "incompatible"
    ) {
      return emptyCohortResult(descriptor, "not_found", Date.now() - startedAt, undefined, provMeta);
    }
    const method: CohortResolutionMethod =
      options.resolutionMethod === "same_build_fallback" ||
      options.resolutionMethod === "lifted_coordinate"
        ? options.resolutionMethod
        : value.swapped
          ? "swapped_alleles"
          : "direct_id";
    return buildReadyCohortResult(
      descriptor,
      dataset,
      {
        variant: value.bundle.variant,
        rsids: value.bundle.rsids,
        geneName: publicLabels(value.bundle.identity.genes)[0] ?? null,
        consequence: value.bundle.identity.consequence,
        strata: value.bundle.strata,
        associations: value.bundle.associations,
        totalAssociations: value.bundle.totalAssociations,
      },
      method,
      retrieved,
      Date.now() - startedAt,
      {
        bridgedRsid: options.bridgedRsid,
        liftover: options.liftover,
        ...provMeta,
      },
    );
  } catch (error) {
    if (error instanceof InvalidPublicData) {
      return emptyCohortResult(descriptor, "invalid", Date.now() - startedAt);
    }
    if (error instanceof PublicSourceError) {
      return error.reason === "not_found"
        ? emptyCohortResult(descriptor, "not_found", Date.now() - startedAt, undefined, {
            releaseId: provenance.releaseId,
            releaseKind: provenance.releaseKind,
            sources: [],
            ...(options.liftover
              ? { resolutionMethod: options.resolutionMethod, liftover: options.liftover }
              : {}),
          })
        : emptyCohortResult(descriptor, "unavailable", Date.now() - startedAt, error.message);
    }
    console.error(`[global-variant-compare] ${dataset.id} coordinate lookup failed:`, error);
    return emptyCohortResult(descriptor, "unavailable", Date.now() - startedAt);
  }
}

async function withCohortDeadline(
  descriptor: CompareDatasetDescriptor,
  run: () => Promise<CohortVariantResult>,
  deadlineMs: number,
  signal?: AbortSignal,
): Promise<CohortVariantResult> {
  const startedAt = Date.now();
  if (signal?.aborted) {
    return emptyCohortResult(descriptor, "unavailable", 0);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const timeout = new Promise<CohortVariantResult>((resolve) => {
    timer = setTimeout(() => {
      resolve(
        emptyCohortResult(
          descriptor,
          "slow",
          Date.now() - startedAt,
          "Still waiting for this study’s server. Retry this cohort in a moment.",
        ),
      );
    }, deadlineMs);
    if (signal) {
      onAbort = () => resolve(emptyCohortResult(descriptor, "unavailable", Date.now() - startedAt));
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
  try {
    return await Promise.race([run(), timeout]);
  } finally {
    clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  }
}

function pickByOrientationPriority(
  candidates: readonly CohortVariantResult[],
): AlleleOrientation | null {
  if (candidates.length === 0) return null;
  const byId = new Map<string, CohortVariantResult>();
  for (const c of candidates) {
    if (c.status === "ready" && c.variant && !byId.has(c.datasetId)) {
      byId.set(c.datasetId, c);
    }
  }
  for (const id of ORIENTATION_PRIORITY) {
    const hit = byId.get(id)?.variant;
    if (hit) return { ref: hit.ref, alt: hit.alt };
  }
  const first = candidates.find((c) => c.status === "ready" && c.variant)?.variant;
  return first ? { ref: first.ref, alt: first.alt } : null;
}

/**
 * Choose a deterministic, sensible initial target orientation across resolved cohorts.
 *
 * For rsID queries:
 * 1. When `traitFilter` is active, prioritize ready cohorts with visible trait-matched
 *    associations so an unmatched background portal (e.g., `ckb` with 0 matching traits)
 *    cannot force visible discovery rows (e.g., `bbj`) into swapped rare-variant alleles.
 * 2. Otherwise (or when `traitFilter` matches no cohorts), prioritize ready cohorts that
 *    have at least one visible association (`associations.length > 0`) over empty portals.
 * 3. Within each tier, rank canonical reference portals (`finngen-r13`, `ukb-topmed`,
 *    `estbb`, `tpmi`, `ukb-saige`, `bbj`, ...) ahead of `ckb` and `mgi-biovu`.
 */
export function selectDefaultOrientation(
  query: ParsedCompareQuery,
  cohorts: readonly CohortVariantResult[],
  options?: { readonly traitFilter?: string | null },
): AlleleOrientation | null {
  if (query.kind === "variant_id") {
    return { ref: query.variant.ref, alt: query.variant.alt };
  }
  const ready = cohorts.filter((c) => c.status === "ready" && c.variant);
  if (ready.length === 0) return null;

  const trimmedFilter = options?.traitFilter?.trim() ?? "";
  if (trimmedFilter) {
    const matchedVisible = ready.filter(
      (c) =>
        c.associations.length > 0 &&
        filterCohortAssociations(c.associations, trimmedFilter, c).length > 0,
    );
    const matchedOrientation = pickByOrientationPriority(matchedVisible);
    if (matchedOrientation) return matchedOrientation;
  }

  const withAssociations = ready.filter((c) => c.associations.length > 0);
  const visibleOrientation = pickByOrientationPriority(withAssociations);
  if (visibleOrientation) return visibleOrientation;

  return pickByOrientationPriority(ready);
}

/** Extract the strongest consensus canonical rsID discovered across ready cohorts. */
function discoverConsensusRsid(cohorts: readonly CohortVariantResult[]): string | null {
  const counts = new Map<string, number>();
  for (const cohort of cohorts) {
    if (cohort.status !== "ready" || !cohort.variant) continue;
    for (const raw of cohort.variant.rsids) {
      const cleaned = raw.trim().toLowerCase();
      if (!CANONICAL_RSID_RE.test(cleaned)) continue;
      counts.set(cleaned, (counts.get(cleaned) ?? 0) + 1);
    }
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const [rsid, count] of counts) {
    if (count > bestCount || (count === bestCount && best !== null && rsid < best)) {
      best = rsid;
      bestCount = count;
    }
  }
  return best;
}

/** Collect a verified coordinate per genome build from already-resolved cohorts. */
function coordinatesByBuild(
  cohorts: readonly CohortVariantResult[],
): Map<GenomeBuild, ParsedVariant> {
  const map = new Map<GenomeBuild, ParsedVariant>();
  for (const id of ORIENTATION_PRIORITY) {
    const cohort = cohorts.find((c) => c.datasetId === id && c.status === "ready" && c.variant);
    if (!cohort || !cohort.genomeBuild || !cohort.variant || map.has(cohort.genomeBuild)) continue;
    map.set(cohort.genomeBuild, {
      chrom: cohort.variant.chrom,
      pos: cohort.variant.pos,
      ref: cohort.variant.ref,
      alt: cohort.variant.alt,
    });
  }
  for (const cohort of cohorts) {
    if (cohort.status !== "ready" || !cohort.genomeBuild || !cohort.variant || map.has(cohort.genomeBuild)) {
      continue;
    }
    map.set(cohort.genomeBuild, {
      chrom: cohort.variant.chrom,
      pos: cohort.variant.pos,
      ref: cohort.variant.ref,
      alt: cohort.variant.alt,
    });
  }
  return map;
}

export interface RunGlobalCompareOptions {
  readonly query: ParsedCompareQuery;
  /** Optional trait filter used to prioritize visible trait-matched anchor cohorts on rsID lookups. */
  readonly traitFilter?: string | null;
  /** Optional single dataset ID to retry/query in isolation. */
  readonly datasetId?: string;
  /** Optional dataset IDs to omit from fan-out (e.g. strict-offline replay against an earlier frozen bundle). */
  readonly excludeDatasetIds?: readonly string[];
  readonly signal?: AbortSignal;
  /** Called immediately as each cohort settles (used by NDJSON streaming route). */
  readonly onCohort?: (result: CohortVariantResult) => void;
}

/**
 * Query all 20 biobanks (19 public + any mounted local release) in parallel
 * for one variant, with automatic same-build coordinate fallback and cross-build
 * rsID bridging.
 */
export async function runGlobalVariantCompare(
  options: RunGlobalCompareOptions,
): Promise<GlobalVariantCompareResponse> {
  const queriedAt = new Date().toISOString();
  const deadlineMs = COHORT_COMPARE_DEADLINE_MS;
  const localAvailable = hasLocalRelease();
  const excluded = options.excludeDatasetIds ? new Set(options.excludeDatasetIds) : null;
  const allDatasets = orderDatasets(datasetsWithLocal(getLocalDataset(), localAvailable)).filter(
    (d) => !excluded?.has(d.id),
  );
  const targetDatasets = options.datasetId
    ? options.datasetId === LOCAL_DATASET.id && !localAvailable
      ? [getLocalDataset()]
      : allDatasets.filter((d) => d.id === options.datasetId)
    : allDatasets;

  const results = new Map<string, CohortVariantResult>();
  const record = (result: CohortVariantResult, emit = true) => {
    if (options.signal?.aborted) return;
    results.set(result.datasetId, result);
    if (emit) options.onCohort?.(result);
  };

  // Wave 1: query every eligible cohort in parallel.
  const deferredForCrossBuild: { dataset: Dataset; descriptor: CompareDatasetDescriptor }[] = [];
  const wave1NotFoundForFallback: { dataset: Dataset; descriptor: CompareDatasetDescriptor }[] = [];
  const multiallelicCandidates = new Map<
    string,
    { dataset: Dataset; descriptor: CompareDatasetDescriptor; candidates: readonly ParsedVariant[] }
  >();

  await Promise.all(
    targetDatasets.map(async (dataset) => {
      if (options.signal?.aborted) return;
      const descriptor = toDatasetDescriptor(dataset);

      if (
        options.query.kind === "variant_id" &&
        dataset.genomeBuild &&
        dataset.genomeBuild !== options.query.requestedBuild
      ) {
        deferredForCrossBuild.push({ dataset, descriptor });
        return;
      }

      let foundMultiallelic: readonly ParsedVariant[] | null = null;
      const onCandidates = (candidates: readonly ParsedVariant[]) => {
        if (candidates.length > 1) foundMultiallelic = candidates;
      };

      const settled = await withCohortDeadline(
        descriptor,
        async () => {
          if (dataset.source === "local") {
            return queryLocalCohort(dataset, descriptor, options.query, options.signal, { onCandidates });
          }
          if (options.query.kind === "rsid") {
            return queryPublicCohortByRsid(
              dataset,
              descriptor,
              options.query.rsid,
              "rsid_autocomplete",
              null,
              options.signal,
              { onCandidates },
            );
          }
          return queryPublicCohortByCoordinate(dataset, descriptor, options.query.variant, {
            resolutionMethod: "direct_id",
            signal: options.signal,
          });
        },
        deadlineMs,
        options.signal,
      );

      if (options.signal?.aborted) return;

      if (
        options.query.kind === "rsid" &&
        settled.status === "not_found" &&
        dataset.genomeBuild !== null &&
        !options.datasetId
      ) {
        // Hold emitting not_found until Wave 2 checks same-build coordinate fallback.
        wave1NotFoundForFallback.push({ dataset, descriptor });
        results.set(dataset.id, settled);
        return;
      }

      if (
        options.query.kind === "rsid" &&
        !options.datasetId &&
        foundMultiallelic !== null &&
        settled.status === "ready"
      ) {
        // Defer emitting multiallelic cohorts briefly so allele compatibility can be reconciled against peer cohorts.
        multiallelicCandidates.set(dataset.id, { dataset, descriptor, candidates: foundMultiallelic });
        results.set(dataset.id, settled);
        return;
      }

      record(settled);
    }),
  );

  // Reconcile multiallelic rsID candidates against the consensus anchor orientation before Wave 2a.
  if (
    options.query.kind === "rsid" &&
    multiallelicCandidates.size > 0 &&
    !options.signal?.aborted
  ) {
    const anchorOrientation = selectDefaultOrientation(options.query, [...results.values()], {
      traitFilter: options.traitFilter,
    });
    const expectedRsid = options.query.rsid;
    await Promise.all(
      [...multiallelicCandidates.values()].map(async ({ dataset, descriptor, candidates }) => {
        if (options.signal?.aborted) return;
        const current = results.get(dataset.id);
        if (!current) return;
        if (
          !anchorOrientation ||
          current.status !== "ready" ||
          !current.variant ||
          classifyAlleleAlignment(anchorOrientation, {
            ref: current.variant.ref,
            alt: current.variant.alt,
          }).status !== "incompatible"
        ) {
          record(current);
          return;
        }
        const compatible = rankCandidatesForAlleles(candidates, anchorOrientation).filter(
          (candidate) =>
            classifyAlleleAlignment(anchorOrientation, {
              ref: candidate.ref,
              alt: candidate.alt,
            }).sign !== null,
        );
        if (compatible.length === 0) {
          record(current);
          return;
        }
        const reconciled = await withCohortDeadline(
          descriptor,
          async () => {
            for (const candidate of compatible) {
              if (options.signal?.aborted) return current;
              const matched =
                dataset.source === "local"
                  ? await queryLocalByCoordinateFallback(dataset, descriptor, candidate, {
                      resolutionMethod: "rsid_autocomplete",
                      expectedRsid,
                      signal: options.signal,
                    })
                  : await queryPublicCohortByCoordinate(dataset, descriptor, candidate, {
                      resolutionMethod: "direct_id",
                      expectedRsid,
                      signal: options.signal,
                    });
              if (matched.status === "ready") {
                return { ...matched, resolutionMethod: "rsid_autocomplete" as const };
              }
            }
            return current;
          },
          deadlineMs,
          options.signal,
        );
        record(reconciled);
      }),
    );
  }

  let bridgedRsid: string | null = null;
  let primaryLiftover: CohortLiftoverInfo | null = null;

  /**
   * Retry cohorts that answered not_found with a same-build peer cohort's verified coordinate. A local
   * miss keeps the result it already has; `bridged` is stamped on the result only for bridged cohorts.
   */
  const retryWithPeerCoordinate = async (
    pending: readonly { dataset: Dataset; descriptor: CompareDatasetDescriptor }[],
    expectedRsid: string,
    bridged?: string,
    deferMisses = false,
  ): Promise<{ dataset: Dataset; descriptor: CompareDatasetDescriptor }[]> => {
    const byBuild = coordinatesByBuild([...results.values()]);
    const stillMissing: { dataset: Dataset; descriptor: CompareDatasetDescriptor }[] = [];
    await Promise.all(
      pending.map(async ({ dataset, descriptor }) => {
        if (options.signal?.aborted) return;
        const peerCoord = dataset.genomeBuild ? byBuild.get(dataset.genomeBuild) : undefined;
        if (!peerCoord) {
          const current = results.get(dataset.id) ?? emptyCohortResult(descriptor, "not_found", 0);
          if (deferMisses && current.status === "not_found") {
            results.set(dataset.id, current);
            stillMissing.push({ dataset, descriptor });
          } else {
            record(current);
          }
          return;
        }
        const fallback = await withCohortDeadline(
          descriptor,
          async () => {
            if (dataset.source === "local") {
              const localFallback = await queryLocalByCoordinateFallback(dataset, descriptor, peerCoord, {
                expectedRsid,
                bridgedRsid: bridged,
                signal: options.signal,
              });
              return localFallback.status === "not_found"
                ? (results.get(dataset.id) ?? localFallback)
                : localFallback;
            }
            return queryPublicCohortByCoordinate(dataset, descriptor, peerCoord, {
              resolutionMethod: "same_build_fallback",
              expectedRsid,
              bridgedRsid: bridged,
              signal: options.signal,
            });
          },
          deadlineMs,
          options.signal,
        );
        if (deferMisses && fallback.status === "not_found") {
          results.set(dataset.id, fallback);
          stillMissing.push({ dataset, descriptor });
        } else {
          record(fallback);
        }
      }),
    );
    return stillMissing;
  };

  const queryViaLiftover = async (
    pending: readonly { dataset: Dataset; descriptor: CompareDatasetDescriptor }[],
    sourceVariant: ParsedVariant,
    fromBuild: GenomeBuild,
    opts?: {
      readonly expectedRsid?: string | null;
      readonly bridgedRsid?: string | null;
      readonly markUnmappedAsBuildMismatch?: boolean;
    },
  ): Promise<void> => {
    const byTargetBuild = new Map<GenomeBuild, { dataset: Dataset; descriptor: CompareDatasetDescriptor }[]>();
    for (const item of pending) {
      const targetBuild = item.dataset.genomeBuild;
      if (!targetBuild || targetBuild === fromBuild) {
        record(results.get(item.dataset.id) ?? emptyCohortResult(item.descriptor, "not_found", 0));
        continue;
      }
      let bucket = byTargetBuild.get(targetBuild);
      if (!bucket) {
        bucket = [];
        byTargetBuild.set(targetBuild, bucket);
      }
      bucket.push(item);
    }

    await Promise.all(
      [...byTargetBuild.entries()].map(async ([targetBuild, group]) => {
        const lifted = liftoverVariant(sourceVariant, fromBuild, targetBuild);
        if (!lifted.ok) {
          for (const { dataset, descriptor } of group) {
            if (options.signal?.aborted) break;
            if (opts?.markUnmappedAsBuildMismatch) {
              record(
                emptyCohortResult(
                  descriptor,
                  "build_mismatch",
                  0,
                  `${dataset.genomeBuild} cohort — ${fromBuild}→${targetBuild} coordinate liftover could not map this site unambiguously (${lifted.reason.replaceAll("_", " ")}).`,
                ),
              );
            } else {
              record(results.get(dataset.id) ?? emptyCohortResult(descriptor, "not_found", 0));
            }
          }
          return;
        }

        const liftoverInfo: CohortLiftoverInfo = {
          fromBuild,
          toBuild: targetBuild,
          sourceVariantId: canonicalVariantId(lifted.sourceVariant),
          liftedVariantId: canonicalVariantId(lifted.liftedVariant),
          strand: lifted.strand,
          chain: lifted.chain,
        };
        primaryLiftover ??= liftoverInfo;

        await Promise.all(
          group.map(async ({ dataset, descriptor }) => {
            if (options.signal?.aborted) return;
            const settled = await withCohortDeadline(
              descriptor,
              async () => {
                if (dataset.source === "local") {
                  const localHit = await queryLocalByCoordinateFallback(
                    dataset,
                    descriptor,
                    lifted.liftedVariant,
                    {
                      resolutionMethod: "lifted_coordinate",
                      expectedRsid: opts?.expectedRsid,
                      bridgedRsid: opts?.bridgedRsid,
                      liftover: liftoverInfo,
                      signal: options.signal,
                    },
                  );
                  return localHit.status === "not_found"
                    ? (results.get(dataset.id) ?? localHit)
                    : localHit;
                }
                return queryPublicCohortByCoordinate(dataset, descriptor, lifted.liftedVariant, {
                  resolutionMethod: "lifted_coordinate",
                  expectedRsid: opts?.expectedRsid,
                  bridgedRsid: opts?.bridgedRsid,
                  liftover: liftoverInfo,
                  signal: options.signal,
                });
              },
              deadlineMs,
              options.signal,
            );
            record(settled);
          }),
        );
      }),
    );
  };

  // Wave 2a: for rsID queries, retry Wave-1 not_found cohorts on the same genome build
  // using a peer cohort's verified coordinate (some PheWeb 1 autocomplete indices omit rsIDs),
  // and fall back to reciprocal UCSC liftover if no same-build peer coordinate was resolved.
  if (
    options.query.kind === "rsid" &&
    wave1NotFoundForFallback.length > 0 &&
    !options.signal?.aborted
  ) {
    const stillMissing = await retryWithPeerCoordinate(
      wave1NotFoundForFallback,
      options.query.rsid,
      undefined,
      true,
    );
    if (stillMissing.length > 0 && !options.signal?.aborted) {
      const byBuild = coordinatesByBuild([...results.values()]);
      const grch38Peer = byBuild.get("GRCh38");
      const grch37Peer = byBuild.get("GRCh37");
      const liftFrom38 = stillMissing.filter(
        ({ dataset }) => dataset.genomeBuild === "GRCh37" && !byBuild.has("GRCh37") && grch38Peer,
      );
      const liftFrom37 = stillMissing.filter(
        ({ dataset }) => dataset.genomeBuild === "GRCh38" && !byBuild.has("GRCh38") && grch37Peer,
      );
      const handledIds = new Set([...liftFrom38, ...liftFrom37].map((entry) => entry.dataset.id));
      for (const { dataset, descriptor } of stillMissing) {
        if (!handledIds.has(dataset.id)) {
          record(results.get(dataset.id) ?? emptyCohortResult(descriptor, "not_found", 0));
        }
      }
      if (liftFrom38.length > 0 && grch38Peer) {
        await queryViaLiftover(liftFrom38, grch38Peer, "GRCh38", {
          expectedRsid: options.query.rsid,
        });
      }
      if (liftFrom37.length > 0 && grch37Peer) {
        await queryViaLiftover(liftFrom37, grch37Peer, "GRCh37", {
          expectedRsid: options.query.rsid,
        });
      }
    }
  }

  // Wave 2b: for variant_id queries, bridge opposite-build cohorts via a verified consensus rsID
  // discovered in Wave 1, and fall back to reciprocal GRCh38 <-> GRCh37 UCSC liftover for
  // novel non-rsID WGS variants (or when rsID bridging did not resolve the target cohort).
  if (
    options.query.kind === "variant_id" &&
    deferredForCrossBuild.length > 0 &&
    !options.signal?.aborted
  ) {
    bridgedRsid = discoverConsensusRsid([...results.values()]);
    let pendingForLiftover: { dataset: Dataset; descriptor: CompareDatasetDescriptor }[] = [];
    if (!bridgedRsid) {
      pendingForLiftover = [...deferredForCrossBuild];
    } else {
      const rsidToBridge = bridgedRsid;
      const preferredAlleles: AlleleOrientation = {
        ref: options.query.variant.ref,
        alt: options.query.variant.alt,
      };
      const deferredNotFound: { dataset: Dataset; descriptor: CompareDatasetDescriptor }[] = [];
      await Promise.all(
        deferredForCrossBuild.map(async ({ dataset, descriptor }) => {
          if (options.signal?.aborted) return;
          const settled = await withCohortDeadline(
            descriptor,
            async () => {
              if (dataset.source === "local") {
                const localHit = await queryLocalCohort(
                  dataset,
                  descriptor,
                  { kind: "rsid", rsid: rsidToBridge, raw: rsidToBridge },
                  options.signal,
                  { preferredAlleles },
                );
                return localHit.status === "ready"
                  ? { ...localHit, resolutionMethod: "bridged_via_rsid", bridgedRsid: rsidToBridge }
                  : localHit;
              }
              return queryPublicCohortByRsid(
                dataset,
                descriptor,
                rsidToBridge,
                "bridged_via_rsid",
                rsidToBridge,
                options.signal,
                { preferredAlleles },
              );
            },
            deadlineMs,
            options.signal,
          );
          if (options.signal?.aborted) return;
          if (settled.status === "not_found" && dataset.genomeBuild) {
            deferredNotFound.push({ dataset, descriptor });
            results.set(dataset.id, settled);
            return;
          }
          record(settled);
        }),
      );

      // Same-build fallback for bridged cohorts whose autocomplete didn't index the bridged rsID.
      if (deferredNotFound.length > 0 && !options.signal?.aborted) {
        pendingForLiftover = await retryWithPeerCoordinate(
          deferredNotFound,
          rsidToBridge,
          rsidToBridge,
          true,
        );
      }
    }

    if (pendingForLiftover.length > 0 && !options.signal?.aborted) {
      await queryViaLiftover(
        pendingForLiftover,
        options.query.variant,
        options.query.requestedBuild,
        {
          expectedRsid: bridgedRsid,
          bridgedRsid: bridgedRsid ?? undefined,
          markUnmappedAsBuildMismatch: !bridgedRsid,
        },
      );
    }
  }

  const orderedCohorts = targetDatasets.map(
    (dataset) =>
      results.get(dataset.id) ??
      emptyCohortResult(toDatasetDescriptor(dataset), "unavailable", 0),
  );
  const defaultOrientation = selectDefaultOrientation(options.query, orderedCohorts, {
    traitFilter: options.traitFilter,
  });
  const completedAt = new Date().toISOString();

  const localCohortResult = orderedCohorts.find((c) => c.datasetId === "local");
  const localReleaseId = localCohortResult?.releaseId ?? null;
  const localReleaseKind = localCohortResult?.releaseKind ?? null;
  const allSources = deduplicateReceipts(
    orderedCohorts.flatMap((c) => c.sources ?? []),
  );

  // Cryptographic snapshot fingerprint over full aligned statistics, local releaseId,
  // and deterministic source receipts (excluding volatile retrievedAt / elapsedMs).
  const snapshotDigest = scientificDigest({
    schema: "pheweb-global-variant-compare-v2",
    query: options.query,
    localReleaseId,
    localReleaseKind,
    bridgedRsid,
    liftover: primaryLiftover,
    defaultOrientation,
    cohorts: orderedCohorts.map((c) => {
      const targetOrientation: AlleleOrientation | null =
        defaultOrientation ??
        (c.variant ? { ref: c.variant.ref, alt: c.variant.alt } : null);
      return {
        datasetId: c.datasetId,
        releaseId: c.releaseId ?? null,
        releaseKind: c.releaseKind ?? null,
        status: c.status,
        resolutionMethod: c.resolutionMethod ?? null,
        bridgedRsid: c.bridgedRsid ?? null,
        liftover: c.liftover ?? null,
        variant: c.variant
          ? {
              variantId: c.variant.variantId,
              chrom: c.variant.chrom,
              pos: c.variant.pos,
              ref: c.variant.ref,
              alt: c.variant.alt,
              rsids: c.variant.rsids,
            }
          : null,
        totalAssociations: c.totalAssociations,
        associations: c.associations.map((assoc) => {
          const aligned =
            targetOrientation && c.variant
              ? alignAssociationStats(
                  targetOrientation,
                  { ref: c.variant.ref, alt: c.variant.alt },
                  {
                    pval: assoc.pval,
                    beta: assoc.beta,
                    se: assoc.se,
                    af: assoc.af,
                    caseAf: assoc.caseAf,
                    controlAf: assoc.controlAf,
                    maf: assoc.maf,
                    effectScale: assoc.effectScale,
                  },
                )
              : null;
          return {
            key: assoc.key,
            phenocode: assoc.phenocode,
            stratumId: assoc.stratumId,
            effectScale: assoc.effectScale,
            alignmentStatus: aligned?.classification.status ?? null,
            sign: aligned?.classification.sign ?? null,
            pval: assoc.pval,
            atFloor: assoc.atFloor,
            rawBeta: assoc.beta,
            alignedBeta: aligned?.alignedBeta ?? null,
            se: aligned?.alignedSe ?? assoc.se,
            alignedOr: aligned?.alignedOr ?? null,
            rawAf: assoc.af,
            alignedAf: aligned?.alignedAf ?? null,
            alignedCaseAf: aligned?.alignedCaseAf ?? null,
            alignedControlAf: aligned?.alignedControlAf ?? null,
            maf: assoc.maf,
            samples: assoc.samples,
            cases: assoc.cases,
            controls: assoc.controls,
          };
        }),
        sourceReceipts: (c.sources ?? []).map((receipt) => ({
          sourceId: receipt.sourceId,
          contentDigest: receipt.contentDigest,
          identityKind: receipt.identityKind,
          etag: receipt.etag ?? null,
          lastModified: receipt.lastModified ?? null,
        })),
      };
    }),
  });

  return {
    schemaVersion: "pheweb-global-variant-compare-v2",
    query: options.query,
    queriedAt,
    completedAt,
    snapshotId: `global-v2-${snapshotDigest}`,
    localReleaseId,
    localReleaseKind,
    sources: allSources,
    bridgedRsid,
    liftover: primaryLiftover,
    defaultOrientation,
    cohorts: orderedCohorts,
  };
}
