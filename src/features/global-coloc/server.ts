import "server-only";

import { getDataset, type Dataset, type DatasetLdPopulation } from "@/lib/datasets";
import {
  COHORT_OVERLAP_GROUPS,
  detectCohortOverlaps,
  isKogesBbjOverlapTrait,
  type CohortOverlapWarning,
} from "@/lib/genomics/allele-alignment";
import {
  DEFAULT_COLOC_PRIORS,
  isHlaRegion,
  runColocAbf,
  selectCohortLeadSnp,
  type ColocDatasetInput,
  type ColocFlagCode,
  type ColocResult,
  type ColocSnpInput,
  type SingleCohortCredibleSetSummary,
} from "@/lib/genomics/coloc";
import { classifyColocEligibility } from "@/lib/genomics/coloc-eligibility";
import type { GenomeBuild } from "@/lib/genomics/genome-build";
import { liftoverVariant } from "@/lib/genomics/liftover";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import { scientificDigest, withProvenanceCapture } from "@/lib/pheweb/provenance";
import type { PublicAssociation, PublicRegion } from "@/lib/pheweb/public-model";
import { publicPhenotypes, publicRegion, publicStrata } from "@/lib/pheweb/public-source";
import { seriesRegion } from "@/lib/pheweb/tabix";
import { getCatalog } from "@/lib/pheweb/catalog";
import { isExternalAncestryMetaTrait } from "@/features/global-variant-compare/model";
import type { RegionGene } from "@/features/regional-page/contracts";
import { alignSignedLdColumns, toPanelVariant, type LdColumns } from "@/features/regional-page/ld";
import { portalGenes, portalLd, snapLdWindow, type PortalLd } from "@/features/regional-page/portal";
import type { Ancestry } from "@/lib/constants";
import {
  MAX_COLOC_WINDOW_KB,
  type ColocApiResponse,
  type ColocCohortMeta,
  type ColocLdFetchStatus,
  type ColocLiftoverStats,
  type ParsedColocQuery,
} from "./contracts";

export interface GlobalColocDeps {
  readonly getDataset?: (id: string) => Dataset | undefined;
  readonly getLocalDataset?: () => Dataset;
  readonly getCatalog?: typeof getCatalog;
  readonly seriesRegion?: typeof seriesRegion;
  readonly publicPhenotypes?: typeof publicPhenotypes;
  readonly publicRegion?: typeof publicRegion;
  readonly publicStrata?: typeof publicStrata;
  readonly portalLd?: typeof portalLd;
  readonly portalGenes?: typeof portalGenes;
  readonly liftoverVariant?: typeof liftoverVariant;
}

/**
 * Documented cohort-wide sample sizes for public quantitative-only portals whose
 * upstream `/api/phenotypes.json` and `/api/region/` wire payloads omit `num_samples`
 * (verified live against `nmrmeta.gi.ut.ee`, meta_EUR n = 599,249).
 */
const DOCUMENTED_QUANT_PORTAL_FALLBACK_N: Readonly<Record<string, number>> = {
  "estbb-ukb-nmr": 599_249,
  "helios-sg": 8_234,
};

function defaultLdPopForDataset(dataset: Dataset): DatasetLdPopulation {
  if (dataset.defaultLdPopulation) return dataset.defaultLdPopulation;
  if (dataset.ancestryGroup === "East Asian") return "EAS";
  if (dataset.ancestryGroup === "European") return "EUR";
  if (dataset.ancestryGroup === "African") return "AFR";
  if (dataset.ancestryGroup === "South Asian") return "SAS";
  if (dataset.ancestryGroup === "Admixed American") return "AMR";
  return "ALL";
}

function buildWindowAround(chrom: string, centerPos: number, windowKb: number): PublicRegion {
  const spanBp = Math.min(500_000, Math.max(10_000, Math.round(windowKb * 1000)));
  const half = Math.floor(spanBp / 2);
  const start = Math.max(1, centerPos - half);
  const end = start + spanBp;
  return { chrom, start, end };
}

function joinLdColumnsToSnps(
  snps: readonly ColocSnpInput[],
  columns: LdColumns,
  lead: Readonly<{ pos: number; ref: string; alt: string }>,
): { snps: ColocSnpInput[]; matched: number } {
  const { matches, matched } = alignSignedLdColumns(snps, columns, lead);
  const out = snps.map((snp, idx) => {
    const match = matches[idx];
    if (!match) return snp;
    return {
      ...snp,
      r2ToLead: match.r2,
      rToLead: match.r,
    };
  });
  return { snps: out, matched };
}

function findLeadSnp(snps: readonly ColocSnpInput[]): ColocSnpInput | null {
  return selectCohortLeadSnp(snps);
}

function firstPositive(rows: readonly PublicAssociation[], pick: (r: PublicAssociation) => number | null): number | null {
  for (const row of rows) {
    const v = pick(row);
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  }
  return null;
}

function normalizeChromCode(chrom: string): string {
  return chrom.trim().replace(/^chr/i, "").toUpperCase();
}

interface LocalOverlapMetadata {
  readonly declaredDisjointPublic: boolean;
  readonly overlapGroups: readonly string[];
}

function readLocalOverlapMetadata(dataset: Dataset): LocalOverlapMetadata {
  const raw = dataset as Dataset & {
    readonly declaredDisjointPublic?: unknown;
    readonly overlapGroups?: unknown;
  };
  const overlapGroups = Array.isArray(raw.overlapGroups)
    ? raw.overlapGroups.filter((g): g is string => typeof g === "string" && g.trim().length > 0).map((g) => g.trim())
    : [];
  return {
    declaredDisjointPublic: raw.declaredDisjointPublic === true,
    overlapGroups,
  };
}

function resolveOverlapState(
  c1: Pick<ColocCohortMeta, "datasetId" | "ancestryGroup" | "phenocode" | "label" | "category">,
  c2: Pick<ColocCohortMeta, "datasetId" | "ancestryGroup" | "phenocode" | "label" | "category">,
  ds1: Dataset,
  ds2: Dataset,
  phase: "pre" | "post",
): { readonly overlaps: CohortOverlapWarning[]; readonly localOverlapUnverified: boolean } {
  const warnings: CohortOverlapWarning[] = [];

  if (ds1.id === ds2.id) {
    warnings.push({
      id: "same-dataset",
      label: "Same biobank sample overlap",
      datasetIds: [ds1.id],
      explanation: `Both cohorts originate from ${ds1.shortName} (${ds1.id}); standard coloc.abf assumes independent samples across the two traits.`,
    });
  }

  const pair = [c1, c2];
  const bbjRow = pair.find((c) => c.datasetId === "bbj");
  const bbjExternalMeta = bbjRow
    ? isExternalAncestryMetaTrait(
        { datasetId: bbjRow.datasetId, ancestryGroup: bbjRow.ancestryGroup },
        { phenocode: bbjRow.phenocode, label: bbjRow.label ?? bbjRow.phenocode, category: bbjRow.category },
      )
    : false;
  const kogesRow = pair.find((c) => c.datasetId === "koges");
  let kogesBbjMeta: boolean | undefined;
  if (kogesRow) {
    const code = kogesRow.phenocode.trim();
    const cat = kogesRow.category?.trim() ?? "";
    const isMeta = /^META_/i.test(code) || /meta-analysis with bbj/i.test(cat);
    // Before upstream phenotype metadata is fetched, block only explicit META_* codes fast;
    // post-fetch, apply the canonical fail-closed isKogesBbjOverlapTrait check.
    kogesBbjMeta =
      phase === "pre"
        ? isMeta
        : isKogesBbjOverlapTrait(kogesRow.phenocode, kogesRow.label, kogesRow.category);
  }
  warnings.push(
    ...detectCohortOverlaps([c1.datasetId, c2.datasetId], { bbjExternalMeta, kogesBbjMeta }),
  );

  // Defensive local-dataset overlap metadata check (declaredDisjointPublic / overlapGroups).
  let localOverlapUnverified = false;
  if (ds1.id !== ds2.id && (ds1.id === "local" || ds2.id === "local")) {
    const localDs = ds1.id === "local" ? ds1 : ds2;
    const publicDs = ds1.id === "local" ? ds2 : ds1;
    const localMeta = readLocalOverlapMetadata(localDs);

    let matchedDeclaredOverlap = false;
    const peerLower = publicDs.id.toLowerCase();
    for (const group of localMeta.overlapGroups) {
      const groupLower = group.toLowerCase();
      if (groupLower === peerLower) {
        matchedDeclaredOverlap = true;
        warnings.push({
          id: `local-overlap:${group}`,
          label: "Local dataset declared sample overlap",
          datasetIds: [localDs.id, publicDs.id],
          explanation: `Local dataset (${localDs.shortName}) declares sample overlap with ${publicDs.shortName} (${publicDs.id}).`,
        });
        continue;
      }
      const registered = COHORT_OVERLAP_GROUPS.find((entry) => entry.id.toLowerCase() === groupLower);
      if (registered && registered.members.some((m) => m.toLowerCase() === peerLower)) {
        matchedDeclaredOverlap = true;
        warnings.push({
          id: `local-overlap:${registered.id}`,
          label: `Local dataset declared ${registered.label}`,
          datasetIds: [localDs.id, publicDs.id],
          explanation: `Local dataset (${localDs.shortName}) declares overlap group "${registered.id}" (${registered.label}), which includes ${publicDs.shortName}.`,
        });
      }
    }

    if (!matchedDeclaredOverlap && !localMeta.declaredDisjointPublic && localMeta.overlapGroups.length === 0) {
      localOverlapUnverified = true;
      warnings.push({
        id: "local-overlap:unverified",
        label: "Local dataset overlap provenance unverified",
        datasetIds: [localDs.id, publicDs.id],
        explanation: `Local dataset (${localDs.shortName}) has neither overlapGroups nor declaredDisjointPublic: true in dataset.json; pairwise coloc.abf fails closed against ${publicDs.shortName} until overlap provenance is declared.`,
      });
    }
  }

  return { overlaps: warnings, localOverlapUnverified };
}

function buildBlockedOverlapColoc(overlaps: readonly CohortOverlapWarning[]): ColocResult {
  const summary = overlaps.map((o) => `${o.label}: ${o.explanation}`).join(" ");
  return {
    status: "blocked_overlap",
    verdict: "blocked_overlap",
    blockCode: "OVERLAP_FORBIDDEN",
    blockReason: `Colocalization blocked fail-closed due to documented sample overlap (${summary}) Standard coloc.abf requires zero participant overlap; pass allowOverlap=true only for exploratory diagnostic inspection.`,
    flags: ["OVERLAP_FORBIDDEN"],
    priors: DEFAULT_COLOC_PRIORS,
    cohort1SdY: null,
    cohort2SdY: null,
    cohort1PriorVar: null,
    cohort2PriorVar: null,
    harmonization: {
      cohort1ValidSnps: 0,
      cohort2ValidSnps: 0,
      intersectionSnps: 0,
      alignedSnps: 0,
      flippedSnps: 0,
      strandFlippedSnps: 0,
      excludedPalindromicAmbiguous: 0,
      excludedStrandFlipSuspected: 0,
      excludedIncompatible: 0,
      excludedMultiallelicAmbiguous: 0,
      palindromicNearHalfCount: 0,
    },
    posteriors: null,
    priorSensitivity: [],
    priorRobustH4: false,
    cohort1Cs: null,
    cohort2Cs: null,
    jointCs: [],
    jointCsSize: 0,
    csNarrowingFactor: { vsMinSingleCs: null, vsCohort1Cs: null, vsCohort2Cs: null },
    spaDiscordance: {
      flagged: false,
      maxAbsMlogpDiff: 0,
      worstRatio: null,
      discordantSnps: [],
      sensitivityPosteriors: null,
      verdictChanged: false,
    },
    multiSignalWarnings: [],
    intersectionSeries: [],
  };
}

function compactSingleCohortCs(
  cs: SingleCohortCredibleSetSummary | null,
): SingleCohortCredibleSetSummary | null {
  if (!cs || cs.snps.length === 0) return cs;
  // Single-cohort CS membership & PIPs are already carried per-SNP in `intersectionSeries`;
  // omitting the redundant full SNP list prevents 2-3x JSON payload bloat on flat/null cohorts.
  return { ...cs, snps: [] };
}

interface LoadedCohortRegionalData {
  readonly meta: ColocCohortMeta;
  readonly colocInput: ColocDatasetInput | null;
}

async function loadCohortForColoc(input: {
  readonly dataset: Dataset;
  readonly trait: string;
  readonly stratum?: string;
  readonly targetBuild: GenomeBuild;
  readonly centerChrom: string;
  readonly centerPosOnTarget: number;
  readonly queryRef?: string;
  readonly queryAlt?: string;
  readonly windowKb: number;
  readonly includeLd: boolean;
  readonly signal?: AbortSignal;
  readonly deps: Required<
    Pick<
      GlobalColocDeps,
      "getCatalog" | "seriesRegion" | "publicPhenotypes" | "publicRegion" | "publicStrata" | "portalLd" | "liftoverVariant"
    >
  >;
}): Promise<LoadedCohortRegionalData> {
  const started = performance.now();
  const {
    dataset,
    trait,
    stratum,
    targetBuild,
    centerChrom,
    centerPosOnTarget,
    queryRef,
    queryAlt,
    windowKb,
    includeLd,
    signal,
    deps,
  } = input;
  const ldPopulation = defaultLdPopForDataset(dataset);
  const cohortBuild = dataset.genomeBuild;

  if (!cohortBuild) {
    return {
      meta: {
        datasetId: dataset.id,
        datasetName: dataset.name,
        shortName: dataset.shortName,
        ancestryGroup: dataset.ancestryGroup,
        genomeBuild: null,
        phenocode: trait,
        label: null,
        category: null,
        stratum: stratum ?? null,
        eligibility: {
          eligible: false,
          code: "UNSPECIFIED_SCALE",
          reason: `Dataset ${dataset.shortName} does not declare a genome build.`,
        },
        ldPopulation,
        ldStatus: "skipped",
        ldMatchedSnps: 0,
        fetchedWindow: null,
        liftover: null,
        elapsedMs: Math.round(performance.now() - started),
        error: "Genome build unavailable.",
      },
      colocInput: null,
    };
  }

  // Determine the cohort's native requested window and canonical 500 kb fetch window
  // (lifting the center coordinate when build differs from targetBuild).
  let requestedWindow: PublicRegion;
  let canonicalFetchWindow: PublicRegion;
  let centerLiftedPos = centerPosOnTarget;
  let speculativeAnchor: { readonly chrom: string; readonly pos: number; readonly ref: string; readonly alt: string } | null = null;
  const needsLiftover = cohortBuild !== targetBuild;
  if (needsLiftover) {
    let liftedCenter = deps.liftoverVariant(
      { chrom: centerChrom, pos: centerPosOnTarget, ref: queryRef ?? "A", alt: queryAlt ?? "C" },
      targetBuild,
      cohortBuild,
    );
    let liftedWithRealAlleles = Boolean(queryRef && queryAlt && liftedCenter.ok);
    if (!liftedCenter.ok && queryRef && queryAlt) {
      // Retry with a 1-bp SNV placeholder so e.g. minus-strand indels still resolve the window center.
      liftedCenter = deps.liftoverVariant(
        { chrom: centerChrom, pos: centerPosOnTarget, ref: "A", alt: "C" },
        targetBuild,
        cohortBuild,
      );
      liftedWithRealAlleles = false;
    }
    if (!liftedCenter.ok) {
      return {
        meta: {
          datasetId: dataset.id,
          datasetName: dataset.name,
          shortName: dataset.shortName,
          ancestryGroup: dataset.ancestryGroup,
          genomeBuild: cohortBuild,
          phenocode: trait,
          label: null,
          category: null,
          stratum: stratum ?? null,
          eligibility: {
            eligible: false,
            code: "UNSPECIFIED_SCALE",
            reason: `Could not lift window center ${centerChrom}:${centerPosOnTarget} from ${targetBuild} to ${cohortBuild} (${liftedCenter.reason}).`,
          },
          ldPopulation,
          ldStatus: "skipped",
          ldMatchedSnps: 0,
          fetchedWindow: null,
          liftover: null,
          elapsedMs: Math.round(performance.now() - started),
          error: `Center coordinate liftover failed (${liftedCenter.reason}).`,
        },
        colocInput: null,
      };
    }
    centerLiftedPos = liftedCenter.liftedVariant.pos;
    requestedWindow = buildWindowAround(liftedCenter.liftedVariant.chrom, centerLiftedPos, windowKb);
    canonicalFetchWindow =
      windowKb === MAX_COLOC_WINDOW_KB
        ? requestedWindow
        : buildWindowAround(liftedCenter.liftedVariant.chrom, centerLiftedPos, MAX_COLOC_WINDOW_KB);
    if (liftedWithRealAlleles) {
      speculativeAnchor = {
        chrom: normalizeChromCode(liftedCenter.liftedVariant.chrom),
        pos: liftedCenter.liftedVariant.pos,
        ref: liftedCenter.liftedVariant.ref.trim().toUpperCase(),
        alt: liftedCenter.liftedVariant.alt.trim().toUpperCase(),
      };
    }
  } else {
    requestedWindow = buildWindowAround(centerChrom, centerPosOnTarget, windowKb);
    canonicalFetchWindow =
      windowKb === MAX_COLOC_WINDOW_KB
        ? requestedWindow
        : buildWindowAround(centerChrom, centerPosOnTarget, MAX_COLOC_WINDOW_KB);
    if (queryRef && queryAlt) {
      speculativeAnchor = {
        chrom: normalizeChromCode(centerChrom),
        pos: centerPosOnTarget,
        ref: queryRef,
        alt: queryAlt,
      };
    }
  }

  // Speculatively start ancestry-matched 1000G LD in parallel with the biobank regional fetch
  // whenever the queried variant alleles are known; eliminates the second network RTT when the
  // queried variant is also the cohort's regional lead SNP.
  let speculativeLdPromise: Promise<PortalLd | null> | null = null;
  if (includeLd && speculativeAnchor) {
    const specPanelVar = toPanelVariant(
      `${speculativeAnchor.chrom}:${speculativeAnchor.pos}:${speculativeAnchor.ref}:${speculativeAnchor.alt}`,
    );
    if (specPanelVar) {
      const specPanelVariants =
        specPanelVar.ref.length === specPanelVar.alt.length
          ? [specPanelVar.panel, specPanelVar.swapped]
          : [specPanelVar.panel];
      speculativeLdPromise = deps
        .portalLd({
          window: canonicalFetchWindow,
          pop: ldPopulation,
          panelVariants: specPanelVariants,
          build: cohortBuild,
        })
        .catch(() => null);
    }
  }

  let catalogMatch: {
    label: string | null;
    category: string | null;
    cases: number | null;
    controls: number | null;
    samples: number | null;
    oddsRatio: number | null;
  } = { label: null, category: null, cases: null, controls: null, samples: null, oddsRatio: null };
  let resolvedStratum: string | undefined = stratum;
  let rawSnps: ColocSnpInput[] = [];
  const shouldSliceWindow = windowKb < MAX_COLOC_WINDOW_KB;

  try {
    if (dataset.source === "public") {
      // PheWeb 2 portals (CLSA, UKB Imaging) expose hyphen-slugified stratum IDs (e.g. `all-combined`,
      // `eur-both`) in UI rows, while `publicRegion()` requires dot-separated `sourceCode` (`all.combined`, `EUR.both`).
      // Resolve via tiny `publicStrata()` first so `publicRegion()` can overlap with full `publicPhenotypes()`.
      let catalog: PublicAssociation[];
      let regionalRows: PublicAssociation[];
      if (dataset.publicApi === "pheweb2" && stratum && !stratum.includes(".")) {
        const catalogPromise = deps.publicPhenotypes(dataset, signal).catch(() => [] as PublicAssociation[]);
        const stratumLower = stratum.toLowerCase();
        const strataList = await deps.publicStrata(dataset, signal).catch(() => []);
        const matchedStratum = strataList.find(
          (s) => s.id === stratum || s.id.toLowerCase() === stratumLower || s.sourceCode === stratum,
        );
        if (matchedStratum?.sourceCode) {
          resolvedStratum = matchedStratum.sourceCode;
          [catalog, regionalRows] = await Promise.all([
            catalogPromise,
            deps.publicRegion(dataset, trait, canonicalFetchWindow, resolvedStratum, signal),
          ]);
        } else {
          catalog = await catalogPromise;
          const fromCatalog =
            catalog.find(
              (row) =>
                row.phenocode === trait &&
                row.stratification &&
                (row.stratum === stratum || row.stratum?.toLowerCase() === stratumLower),
            )?.stratification ??
            catalog.find(
              (row) =>
                row.stratification &&
                (row.stratum === stratum || row.stratum?.toLowerCase() === stratumLower),
            )?.stratification;
          if (fromCatalog) {
            resolvedStratum = fromCatalog;
          }
          regionalRows = await deps.publicRegion(dataset, trait, canonicalFetchWindow, resolvedStratum, signal);
        }
      } else if (
        dataset.publicApi === "remote_tabix" &&
        dataset.remoteTabixFormat === "gwas_ssf" &&
        /^GCST\d{6,10}$/i.test(trait.trim())
      ) {
        // Harmonised GWAS-SSF archives carry self-describing `-meta.yaml` sidecars (trait_description,
        // sample_size, genome_assembly) alongside the Tabix slice, avoiding a slow REST catalog fetch.
        catalog = [];
        regionalRows = await deps.publicRegion(dataset, trait, canonicalFetchWindow, resolvedStratum, signal);
      } else {
        // Directly consume raw `PublicAssociation[]` from `publicRegion()` joined with `publicPhenotypes()` counts.
        [catalog, regionalRows] = await Promise.all([
          deps.publicPhenotypes(dataset, signal).catch(() => [] as PublicAssociation[]),
          deps.publicRegion(dataset, trait, canonicalFetchWindow, resolvedStratum, signal),
        ]);
      }

      const phenoEntry =
        catalog.find(
          (row) =>
            row.phenocode === trait &&
            (!resolvedStratum ||
              !row.stratification ||
              row.stratification === resolvedStratum ||
              row.stratum === stratum ||
              row.stratum === resolvedStratum),
        ) ?? catalog.find((row) => row.phenocode === trait);

      const resolvedSamples =
        phenoEntry?.samples ??
        firstPositive(regionalRows, (r) => r.samples) ??
        DOCUMENTED_QUANT_PORTAL_FALLBACK_N[dataset.id] ??
        null;

      catalogMatch = {
        label: phenoEntry?.label ?? regionalRows[0]?.label ?? trait,
        category: phenoEntry?.category ?? regionalRows[0]?.category ?? null,
        cases: phenoEntry?.cases ?? firstPositive(regionalRows, (r) => r.cases),
        controls: phenoEntry?.controls ?? firstPositive(regionalRows, (r) => r.controls),
        samples: resolvedSamples,
        oddsRatio: phenoEntry?.oddsRatio ?? firstPositive(regionalRows, (r) => r.oddsRatio),
      };

      rawSnps = [];
      for (const row of regionalRows) {
        if (!row.chrom || row.pos === null || !row.ref || !row.alt) continue;
        if (shouldSliceWindow && (row.pos < requestedWindow.start || row.pos > requestedWindow.end)) continue;
        rawSnps.push({
          chrom: row.chrom,
          pos: row.pos,
          ref: row.ref,
          alt: row.alt,
          beta: row.beta,
          se: row.se,
          pval: row.pval,
          mlogp: row.mlogp ?? null,
          af: row.af,
          maf: row.maf,
          n: row.samples ?? (row.cases !== null && row.controls !== null ? row.cases + row.controls : null),
          rsid: row.rsids?.split(/[,;]/)[0]?.trim() || null,
        });
      }
    } else {
      const catalog = deps.getCatalog();
      const seriesEntry =
        catalog.series.find(
          (s) =>
            (s.phenocode === trait || s.trait === trait) &&
            (!stratum || s.ancestry === stratum),
        ) ?? catalog.series.find((s) => s.phenocode === trait || s.trait === trait);
      const localTrait = seriesEntry?.trait ?? trait;
      const localAncestry = (seriesEntry?.ancestry ?? stratum ?? "all") as Ancestry;
      const localRows = await deps.seriesRegion(
        localTrait,
        localAncestry,
        canonicalFetchWindow.chrom,
        canonicalFetchWindow.start,
        canonicalFetchWindow.end,
        { signal },
      );
      if (!localRows) {
        throw new Error(`Local regional series unavailable for trait ${trait}.`);
      }
      catalogMatch = {
        label: seriesEntry?.traitLabel ?? trait,
        category: seriesEntry?.category ?? null,
        cases: seriesEntry?.numCases ?? null,
        controls: seriesEntry?.numControls ?? null,
        samples: seriesEntry?.numSamples ?? null,
        oddsRatio: null,
      };
      rawSnps = [];
      for (const row of localRows) {
        if (shouldSliceWindow && (row.pos < requestedWindow.start || row.pos > requestedWindow.end)) continue;
        rawSnps.push({
          chrom: row.chrom,
          pos: row.pos,
          ref: row.ref,
          alt: row.alt,
          beta: row.beta,
          se: row.se,
          pval: row.pval,
          mlogp: null,
          af: row.af,
          maf: row.af !== null ? Math.min(row.af, 1 - row.af) : null,
          n: catalogMatch.samples,
          rsid: row.rsids[0] ?? null,
        });
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load regional summary statistics.";
    return {
      meta: {
        datasetId: dataset.id,
        datasetName: dataset.name,
        shortName: dataset.shortName,
        ancestryGroup: dataset.ancestryGroup,
        genomeBuild: cohortBuild,
        phenocode: trait,
        label: catalogMatch.label,
        category: catalogMatch.category,
        stratum: resolvedStratum ?? stratum ?? null,
        eligibility: {
          eligible: false,
          code: "UNSPECIFIED_SCALE",
          reason: message,
        },
        ldPopulation,
        ldStatus: "skipped",
        ldMatchedSnps: 0,
        fetchedWindow: requestedWindow,
        liftover: null,
        elapsedMs: Math.round(performance.now() - started),
        error: message,
      },
      colocInput: null,
    };
  }

  const eligibility = classifyColocEligibility({
    datasetId: dataset.id,
    binaryEffectScale: dataset.binaryEffectScale,
    traitScalePolicy: dataset.traitScalePolicy,
    phenocode: trait,
    label: catalogMatch.label,
    category: catalogMatch.category,
    cases: catalogMatch.cases,
    controls: catalogMatch.controls,
    samples: catalogMatch.samples,
    oddsRatio: catalogMatch.oddsRatio,
  });

  if (!eligibility.eligible) {
    return {
      meta: {
        datasetId: dataset.id,
        datasetName: dataset.name,
        shortName: dataset.shortName,
        ancestryGroup: dataset.ancestryGroup,
        genomeBuild: cohortBuild,
        phenocode: trait,
        label: catalogMatch.label,
        category: catalogMatch.category,
        stratum: resolvedStratum ?? stratum ?? null,
        eligibility,
        ldPopulation,
        ldStatus: "skipped",
        ldMatchedSnps: 0,
        fetchedWindow: requestedWindow,
        liftover: null,
        elapsedMs: Math.round(performance.now() - started),
      },
      colocInput: null,
    };
  }

  // Fetch ancestry-matched 1000G LD in the cohort's NATIVE build BEFORE lifting coordinates.
  let snpsWithLd = rawSnps;
  let ldStatus: ColocLdFetchStatus = "skipped";
  let ldMatchedSnps = 0;
  let nativeLeadKey: string | null = null;
  let nativeLeadPos: number | null = null;
  let ldRefVariantId: string | null = null;

  if (includeLd && rawSnps.length >= 2) {
    const lead = findLeadSnp(rawSnps);
    const leadNormRef = lead ? lead.ref.trim().toUpperCase() : "";
    const leadNormAlt = lead ? lead.alt.trim().toUpperCase() : "";
    const panelVar = lead
      ? toPanelVariant(`${normalizeChromCode(lead.chrom)}:${lead.pos}:${leadNormRef}:${leadNormAlt}`)
      : null;
    if (lead && panelVar) {
      nativeLeadKey = `${normalizeChromCode(lead.chrom)}:${lead.pos}:${leadNormRef}:${leadNormAlt}`;
      nativeLeadPos = lead.pos;
      const panelVariants =
        panelVar.ref.length === panelVar.alt.length
          ? [panelVar.panel, panelVar.swapped]
          : [panelVar.panel];
      let ldOutcome: PortalLd | null = null;
      if (speculativeLdPromise && speculativeAnchor) {
        const matchesSpeculative =
          lead.pos === speculativeAnchor.pos &&
          ((leadNormRef === speculativeAnchor.ref && leadNormAlt === speculativeAnchor.alt) ||
            (leadNormRef.length === leadNormAlt.length &&
              leadNormRef === speculativeAnchor.alt &&
              leadNormAlt === speculativeAnchor.ref));
        if (matchesSpeculative) {
          ldOutcome = await speculativeLdPromise;
        }
      }
      if (!ldOutcome) {
        ldOutcome = await deps.portalLd({
          window: canonicalFetchWindow,
          pop: ldPopulation,
          panelVariants,
          build: cohortBuild,
        });
      }
      if (ldOutcome.status === "ok") {
        const joined = joinLdColumnsToSnps(rawSnps, ldOutcome.value.columns, {
          pos: lead.pos,
          ref: lead.ref,
          alt: lead.alt,
        });
        snpsWithLd = joined.snps;
        ldMatchedSnps = joined.matched;
        ldStatus = "ok";
        ldRefVariantId = nativeLeadKey;
      } else if (ldOutcome.status === "empty") {
        ldStatus = "empty";
      } else {
        ldStatus = ldOutcome.reason === "disabled" ? "disabled" : "unavailable";
      }
    }
  }

  // Lift every SNP in the requested window from cohortBuild -> targetBuild when cross-build.
  // Preserve unmapped or cross-chromosome SNPs with `unmappedLiftover: true` so they remain in
  // the cohort's pre-intersection 95% credible set and honestly penalize the >=80% CS coverage gate.
  let finalSnps: ColocSnpInput[] = snpsWithLd;
  let liftoverStats: ColocLiftoverStats | null = null;

  if (needsLiftover) {
    let liftedSnps = 0;
    let unmappedSnps = 0;
    let minusStrandComplementedSnps = 0;
    const liftedList: ColocSnpInput[] = [];
    const expectedChrom = normalizeChromCode(centerChrom);
    let liftedLdRefVariantId: string | null = null;

    for (const snp of snpsWithLd) {
      const res = deps.liftoverVariant(
        { chrom: snp.chrom, pos: snp.pos, ref: snp.ref, alt: snp.alt },
        cohortBuild,
        targetBuild,
      );
      if (!res.ok || normalizeChromCode(res.liftedVariant.chrom) !== expectedChrom) {
        unmappedSnps += 1;
        liftedList.push({
          ...snp,
          unmappedLiftover: true,
        });
        continue;
      }
      liftedSnps += 1;
      if (res.strand === "-") minusStrandComplementedSnps += 1;
      if (ldRefVariantId !== null && nativeLeadKey !== null && snp.pos === nativeLeadPos) {
        const snpNativeKey = `${normalizeChromCode(snp.chrom)}:${snp.pos}:${snp.ref.trim().toUpperCase()}:${snp.alt.trim().toUpperCase()}`;
        if (snpNativeKey === nativeLeadKey) {
          liftedLdRefVariantId = `${normalizeChromCode(res.liftedVariant.chrom)}:${res.liftedVariant.pos}:${res.liftedVariant.ref.trim().toUpperCase()}:${res.liftedVariant.alt.trim().toUpperCase()}`;
        }
      }
      liftedList.push({
        ...snp,
        chrom: res.liftedVariant.chrom,
        pos: res.liftedVariant.pos,
        ref: res.liftedVariant.ref,
        alt: res.liftedVariant.alt,
      });
    }

    if (ldRefVariantId !== null) {
      ldRefVariantId = liftedLdRefVariantId;
    }
    finalSnps = liftedList;
    liftoverStats = {
      fromBuild: cohortBuild,
      toBuild: targetBuild,
      centerLiftedPos,
      attemptedSnps: snpsWithLd.length,
      liftedSnps,
      unmappedSnps,
      minusStrandComplementedSnps,
    };
  }

  return {
    meta: {
      datasetId: dataset.id,
      datasetName: dataset.name,
      shortName: dataset.shortName,
      ancestryGroup: dataset.ancestryGroup,
      genomeBuild: cohortBuild,
      phenocode: trait,
      label: catalogMatch.label,
      category: catalogMatch.category,
      stratum: resolvedStratum ?? stratum ?? null,
      eligibility,
      ldPopulation,
      ldStatus,
      ldMatchedSnps,
      ldRefVariantId,
      fetchedWindow: requestedWindow,
      liftover: liftoverStats,
      elapsedMs: Math.round(performance.now() - started),
    },
    colocInput: {
      datasetId: dataset.id,
      shortName: dataset.shortName,
      phenocode: trait,
      label: catalogMatch.label ?? trait,
      ancestryGroup: dataset.ancestryGroup,
      genomeBuild: targetBuild,
      colocType: eligibility.colocType,
      n: eligibility.n,
      s: eligibility.s,
      snps: finalSnps,
    },
  };
}

/**
 * Execute live 500 kb cross-build, cross-ancestry `coloc.abf` across any two
 * registered biobanks, capturing full cryptographic provenance (`snapshotId`
 * and `SourceReceipt[]`).
 */
export async function runGlobalColoc(
  query: ParsedColocQuery,
  options?: { readonly signal?: AbortSignal; readonly deps?: GlobalColocDeps },
): Promise<ColocApiResponse> {
  const queriedAt = new Date().toISOString();
  const resolveDataset = options?.deps?.getDataset ?? getDataset;
  const resolveLocal = options?.deps?.getLocalDataset ?? getLocalDataset;
  const deps = {
    getCatalog: options?.deps?.getCatalog ?? getCatalog,
    seriesRegion: options?.deps?.seriesRegion ?? seriesRegion,
    publicPhenotypes: options?.deps?.publicPhenotypes ?? publicPhenotypes,
    publicRegion: options?.deps?.publicRegion ?? publicRegion,
    publicStrata: options?.deps?.publicStrata ?? publicStrata,
    portalLd: options?.deps?.portalLd ?? portalLd,
    liftoverVariant: options?.deps?.liftoverVariant ?? liftoverVariant,
  };

  const ds1 = query.dataset1 === "local" ? resolveLocal() : resolveDataset(query.dataset1);
  const ds2 = query.dataset2 === "local" ? resolveLocal() : resolveDataset(query.dataset2);
  if (!ds1 || !ds2) {
    throw new Error(`Unknown dataset requested: ${!ds1 ? query.dataset1 : query.dataset2}`);
  }

  const allowOverlap = query.allowOverlap === true;
  const targetBuild: GenomeBuild = query.build ?? ds1.genomeBuild ?? "GRCh38";
  const targetWindow = buildWindowAround(query.chrom, query.pos, query.windowKb);
  // Exclude optional LD-prefetch hint (`ref`/`alt`) from `snapshotId` digests so identical
  // scientific analyses always produce identical cryptographic snapshot identities.
  const scientificQuery: Omit<ParsedColocQuery, "ref" | "alt"> = {
    dataset1: query.dataset1,
    trait1: query.trait1,
    ...(query.stratum1 ? { stratum1: query.stratum1 } : {}),
    dataset2: query.dataset2,
    trait2: query.trait2,
    ...(query.stratum2 ? { stratum2: query.stratum2 } : {}),
    chrom: query.chrom,
    pos: query.pos,
    ...(query.build ? { build: query.build } : {}),
    windowKb: query.windowKb,
    ...(query.minCsCoverage !== undefined && Math.abs(query.minCsCoverage - 0.8) > 1e-9
      ? { minCsCoverage: query.minCsCoverage }
      : {}),
    allowHla: query.allowHla,
    ...(query.allowOverlap !== undefined ? { allowOverlap: query.allowOverlap } : {}),
    ...(query.allowPvalTruncated === true ? { allowPvalTruncated: true } : {}),
    includeLd: query.includeLd,
  };
  const preFetchOverlapState = resolveOverlapState(
    {
      datasetId: ds1.id,
      ancestryGroup: ds1.ancestryGroup,
      phenocode: query.trait1,
      label: query.trait1,
      category: null,
    },
    {
      datasetId: ds2.id,
      ancestryGroup: ds2.ancestryGroup,
      phenocode: query.trait2,
      label: query.trait2,
      category: null,
    },
    ds1,
    ds2,
    "pre",
  );

  const makeSkippedMeta = (ds: Dataset, trait: string, reason: string, stratum?: string): ColocCohortMeta => ({
    datasetId: ds.id,
    datasetName: ds.name,
    shortName: ds.shortName,
    ancestryGroup: ds.ancestryGroup,
    genomeBuild: ds.genomeBuild,
    phenocode: trait,
    label: trait,
    category: null,
    stratum: stratum ?? null,
    eligibility: {
      eligible: false,
      code: "UNSPECIFIED_SCALE",
      reason,
    },
    ldPopulation: defaultLdPopForDataset(ds),
    ldStatus: "skipped",
    ldMatchedSnps: 0,
    fetchedWindow: null,
    liftover: null,
    elapsedMs: 0,
  });

  // Fast fail-closed sample-overlap check before hitting upstream regional portals.
  if (!allowOverlap && preFetchOverlapState.overlaps.length > 0) {
    const completedAt = new Date().toISOString();
    const blockedColoc = buildBlockedOverlapColoc(preFetchOverlapState.overlaps);
    const skipReason = "Skipped upstream fetch: cohorts have documented sample overlap (OVERLAP_FORBIDDEN).";
    const digest = scientificDigest({
      schema: "phemesh-global-coloc-v1",
      query: scientificQuery,
      targetBuild,
      status: "blocked_overlap",
      blockCode: blockedColoc.blockCode,
      overlaps: preFetchOverlapState.overlaps.map((o) => o.id),
    });

    return {
      schemaVersion: "phemesh-global-coloc-v1",
      status: "blocked_overlap",
      snapshotId: `coloc-v1-${digest.slice(0, 16)}`,
      queriedAt,
      completedAt,
      targetBuild,
      window: { ...targetWindow, centerPos: query.pos, windowKb: query.windowKb },
      cohort1: makeSkippedMeta(ds1, query.trait1, skipReason, query.stratum1),
      cohort2: makeSkippedMeta(ds2, query.trait2, skipReason, query.stratum2),
      overlaps: preFetchOverlapState.overlaps,
      coloc: blockedColoc,
      message: blockedColoc.blockReason,
      sources: [],
    };
  }

  // Fast fail-closed HLA check before hitting upstream regional portals.
  if (!query.allowHla && isHlaRegion(targetWindow.chrom, targetWindow.start, targetWindow.end, targetBuild)) {
    const completedAt = new Date().toISOString();
    const blockedColoc = runColocAbf(
      {
        datasetId: ds1.id,
        ancestryGroup: ds1.ancestryGroup,
        genomeBuild: targetBuild,
        colocType: "cc",
        n: 1,
        snps: [],
      },
      {
        datasetId: ds2.id,
        ancestryGroup: ds2.ancestryGroup,
        genomeBuild: targetBuild,
        colocType: "cc",
        n: 1,
        snps: [],
      },
      {
        targetBuild,
        windowChrom: targetWindow.chrom,
        windowStart: targetWindow.start,
        windowEnd: targetWindow.end,
        allowHla: false,
      },
    );

    const hlaSkipReason = "Skipped upstream fetch: window overlaps extended HLA region (blocked by default).";
    const digest = scientificDigest({
      schema: "phemesh-global-coloc-v1",
      query: scientificQuery,
      targetBuild,
      status: "blocked",
      blockCode: blockedColoc.blockCode,
    });

    return {
      schemaVersion: "phemesh-global-coloc-v1",
      status: "blocked",
      snapshotId: `coloc-v1-${digest.slice(0, 16)}`,
      queriedAt,
      completedAt,
      targetBuild,
      window: { ...targetWindow, centerPos: query.pos, windowKb: query.windowKb },
      cohort1: makeSkippedMeta(ds1, query.trait1, hlaSkipReason, query.stratum1),
      cohort2: makeSkippedMeta(ds2, query.trait2, hlaSkipReason, query.stratum2),
      overlaps: preFetchOverlapState.overlaps,
      coloc: blockedColoc,
      message: blockedColoc.blockReason,
      sources: [],
    };
  }

  const resolvePortalGenes: typeof portalGenes = options?.deps
    ? (options.deps.portalGenes ?? (async () => ({ status: "unavailable" as const, reason: "disabled" as const })))
    : portalGenes;

  const canonicalTargetWindow =
    query.windowKb === MAX_COLOC_WINDOW_KB
      ? targetWindow
      : buildWindowAround(query.chrom, query.pos, MAX_COLOC_WINDOW_KB);
  const geneFetchWindow = snapLdWindow(canonicalTargetWindow, targetBuild);
  const { value: loaded, receipts } = await withProvenanceCapture(async () => {
    const [c1, c2, genesOutcome] = await Promise.all([
      loadCohortForColoc({
        dataset: ds1,
        trait: query.trait1,
        stratum: query.stratum1,
        targetBuild,
        centerChrom: query.chrom,
        centerPosOnTarget: query.pos,
        queryRef: query.ref,
        queryAlt: query.alt,
        windowKb: query.windowKb,
        includeLd: query.includeLd,
        signal: options?.signal,
        deps,
      }),
      loadCohortForColoc({
        dataset: ds2,
        trait: query.trait2,
        stratum: query.stratum2,
        targetBuild,
        centerChrom: query.chrom,
        centerPosOnTarget: query.pos,
        queryRef: query.ref,
        queryAlt: query.alt,
        windowKb: query.windowKb,
        includeLd: query.includeLd,
        signal: options?.signal,
        deps,
      }),
      resolvePortalGenes(geneFetchWindow, { build: targetBuild }).catch(() => ({
        status: "unavailable" as const,
        reason: "network" as const,
      })),
    ]);
    const genes: readonly RegionGene[] =
      genesOutcome.status === "ok"
        ? genesOutcome.value.filter((g) => g.end >= targetWindow.start && g.start <= targetWindow.end)
        : [];
    return { c1, c2, genes };
  });

  const completedAt = new Date().toISOString();
  const { c1, c2, genes } = loaded;
  const postOverlapState = resolveOverlapState(c1.meta, c2.meta, ds1, ds2, "post");
  const { overlaps, localOverlapUnverified } = postOverlapState;

  // Post-fetch fail-closed overlap check (catches trait-specific overlaps such as BBJ cross-biobank
  // meta-analyses or KoGES "Meta-analysis with BBJ" categories revealed by upstream phenotype catalogs).
  if (!allowOverlap && overlaps.length > 0) {
    const blockedColoc = buildBlockedOverlapColoc(overlaps);
    const digest = scientificDigest({
      schema: "phemesh-global-coloc-v1",
      query: scientificQuery,
      targetBuild,
      status: "blocked_overlap",
      blockCode: blockedColoc.blockCode,
      overlaps: overlaps.map((o) => o.id),
    });

    return {
      schemaVersion: "phemesh-global-coloc-v1",
      status: "blocked_overlap",
      snapshotId: `coloc-v1-${digest.slice(0, 16)}`,
      queriedAt,
      completedAt,
      targetBuild,
      window: { ...targetWindow, centerPos: query.pos, windowKb: query.windowKb },
      cohort1: c1.meta,
      cohort2: c2.meta,
      overlaps,
      coloc: blockedColoc,
      message: blockedColoc.blockReason,
      sources: receipts,
    };
  }

  if (!c1.colocInput || !c2.colocInput) {
    const hasError = Boolean(c1.meta.error || c2.meta.error);
    const status = hasError ? "error" : "ineligible";
    const reasons = [
      c1.meta.error ?? (!c1.meta.eligibility.eligible ? `${ds1.shortName}: ${c1.meta.eligibility.reason}` : null),
      c2.meta.error ?? (!c2.meta.eligibility.eligible ? `${ds2.shortName}: ${c2.meta.eligibility.reason}` : null),
    ].filter(Boolean);
    const digest = scientificDigest({
      schema: "phemesh-global-coloc-v1",
      query: scientificQuery,
      targetBuild,
      status,
      eligibility1: c1.meta.eligibility,
      eligibility2: c2.meta.eligibility,
    });
    return {
      schemaVersion: "phemesh-global-coloc-v1",
      status,
      snapshotId: `coloc-v1-${digest.slice(0, 16)}`,
      queriedAt,
      completedAt,
      targetBuild,
      window: { ...targetWindow, centerPos: query.pos, windowKb: query.windowKb },
      cohort1: c1.meta,
      cohort2: c2.meta,
      overlaps,
      coloc: null,
      message: reasons.join(" "),
      sources: receipts,
    };
  }

  const rawColoc = runColocAbf(c1.colocInput, c2.colocInput, {
    targetBuild,
    windowChrom: targetWindow.chrom,
    windowStart: targetWindow.start,
    windowEnd: targetWindow.end,
    ...(query.minCsCoverage !== undefined ? { minCsCoverage: query.minCsCoverage } : {}),
    allowHla: query.allowHla,
    ...(query.allowPvalTruncated === true ? { allowPvalTruncated: true } : {}),
  });

  const extraFlags: ColocFlagCode[] = [];
  if (allowOverlap && overlaps.length > 0 && !rawColoc.flags.includes("OVERLAP_OVERRIDE_ACTIVE")) {
    extraFlags.push("OVERLAP_OVERRIDE_ACTIVE");
  }
  if (localOverlapUnverified && !rawColoc.flags.includes("LOCAL_OVERLAP_UNVERIFIED")) {
    extraFlags.push("LOCAL_OVERLAP_UNVERIFIED");
  }
  const coloc: ColocResult = {
    ...rawColoc,
    cohort1Cs: compactSingleCohortCs(rawColoc.cohort1Cs),
    cohort2Cs: compactSingleCohortCs(rawColoc.cohort2Cs),
    ...(extraFlags.length > 0 ? { flags: [...rawColoc.flags, ...extraFlags] } : {}),
  };

  const digest = scientificDigest({
    schema: "phemesh-global-coloc-v1",
    query: scientificQuery,
    targetBuild,
    window: targetWindow,
    posteriors: coloc.posteriors,
    jointCs: coloc.jointCs.map((s) => ({ variantId: s.variantId, pip: Number(s.pip.toFixed(8)) })),
    status: coloc.status,
    flags: coloc.flags,
  });

  return {
    schemaVersion: "phemesh-global-coloc-v1",
    status: coloc.status,
    snapshotId: `coloc-v1-${digest.slice(0, 16)}`,
    queriedAt,
    completedAt,
    targetBuild,
    window: { ...targetWindow, centerPos: query.pos, windowKb: query.windowKb },
    cohort1: c1.meta,
    cohort2: c2.meta,
    overlaps,
    coloc,
    ...(genes.length > 0 ? { genes } : {}),
    message: coloc.blockReason,
    sources: receipts,
  };
}
