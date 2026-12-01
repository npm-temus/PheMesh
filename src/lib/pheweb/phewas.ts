import "server-only";
import { publicDatasetContext } from "./dataset-context";
import { publicPhewas } from "./public-adapter";

import type { Ancestry, AncestryInfo } from "@/lib/ancestry";
import { canonicalVariantId, type ParsedVariant } from "@/lib/variants";

import { getCatalog } from "./catalog";
import { variantPhewas } from "./tabix";

function isNoValidReleaseError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "NO_VALID_RELEASE";
}

/**
 * PheWAS for one variant, from a single Tabix seek into `matrix.tsv.gz`.
 *
 * Each matrix row carries all series in one record so lookups complete in a
 * single indexed seek in milliseconds. The row shape stays trait-major with a
 * `stats` record holding one slot per stratum, matching `phewas/view-model.ts`
 * (which unpivots slots into `(trait, ancestry)` hypotheses and retains
 * `num_ancestries_tested`).
 */

export interface PhewasStat {
  sourceTest?: string | null;
  pval: number | null;
  beta: number | null;
  se: number | null;
  af: number | null;
  maf: number | null;
  /** Source-reported sample size; null when unavailable. */
  num_samples: number | null;
  /** Source-reported case count for binary phenotypes; null or omitted when unavailable. */
  num_cases?: number | null;
  /** Source-reported control count for binary phenotypes; null or omitted when unavailable. */
  num_controls?: number | null;
}

export interface PhewasTraitRow {
  trait: string;
  trait_label: string | null;
  category: string | null;
  gene_name: string | null;
  consequence: string | null;
  /**
   * How many strata actually TESTED this variant.
   *
   * The matrix encodes an untested stratum as an empty cell, never as a zero,
   * so this distinguishes "not tested here" from "tested, no result" -- the
   * distinction the README calls the first thing users misread when strata
   * differ several-fold in coverage, as they do here (1.34M to 3.81M variants).
   */
  num_ancestries_tested: number;
  stats: Record<Ancestry, PhewasStat>;
}

export interface PhewasVariantInfo {
  variant_id: string;
  chrom: string;
  pos: number;
  ref: string;
  alt: string;
  gene_name: string | null;
  consequence: string | null;
  /** PheWeb's rsIDs for this variant. Newly available; nothing showed them before. */
  rsids: readonly string[];
}

export type PhewasSourceResult =
  | {
      status: "ready";
      variant: PhewasVariantInfo;
      rows: PhewasTraitRow[];
      /** The release's strata in registry order: every row's `stats` has exactly these keys. */
      ancestries: readonly AncestryInfo[];
    }
  | { status: "variant_not_found" }
  | { status: "release_object_missing"; object: string }
  | { status: "query_timeout" }
  | { status: "no_valid_release" }
  | { status: "source_invalid" }
  | { status: "result_limit_exceeded"; limit: 10_000 };

const EMPTY_STAT: PhewasStat = {
  pval: null, beta: null, se: null, af: null, maf: null, num_samples: null,
};

export async function variantPhewasSource(
  chrom: string,
  pos: number,
  ref: string,
  alt: string,
  options: Readonly<{ signal?: AbortSignal }> = {},
): Promise<PhewasSourceResult> {
  if (options.signal?.aborted) return { status: "query_timeout" };

  const variant: ParsedVariant = { chrom, pos, ref, alt };
  const selected = publicDatasetContext();
  if (selected) return options.signal ? publicPhewas(selected, variant, options.signal) : publicPhewas(selected, variant);
  let hit;
  try {
    hit = await variantPhewas(variant);
  } catch (error) {
    return { status: isNoValidReleaseError(error) ? "no_valid_release" : "source_invalid" };
  }
  if (hit === null) return { status: "variant_not_found" };
  if (options.signal?.aborted) return { status: "query_timeout" };

  let catalog;
  try {
    catalog = getCatalog();
  } catch (error) {
    if (isNoValidReleaseError(error)) return { status: "no_valid_release" };
    throw error;
  }
  const ancestries = catalog.ancestries;

  /* Group the matrix's per-phenocode cells back into traits. A phenocode the
     catalog does not declare is skipped rather than shown without a stratum:
     an Ancestry column reading "unknown" is worse than an absent row. */
  const byTrait = new Map<string, PhewasTraitRow>();
  const blank = (): Record<Ancestry, PhewasStat> =>
    Object.fromEntries(ancestries.map((a) => [a.id, { ...EMPTY_STAT }])) as Record<Ancestry, PhewasStat>;

  for (const cell of hit.cells) {
    const series = catalog.byPhenocode.get(cell.phenocode);
    if (!series) continue;
    let row = byTrait.get(series.trait);
    if (!row) {
      row = {
        trait: series.trait,
        trait_label: series.traitLabel,
        category: series.category,
        gene_name: hit.geneName ?? hit.nearestGenes[0] ?? null,
        consequence: hit.consequence,
        num_ancestries_tested: 0,
        stats: blank(),
      };
      byTrait.set(series.trait, row);
    }
    const perVariantSamples = cell.nSamples !== undefined ? cell.nSamples : cell.numSamples;
    const seriesMatchesSamples =
      perVariantSamples == null ||
      (series.numSamples != null && perVariantSamples === series.numSamples) ||
      (series.numCases != null && series.numControls != null && perVariantSamples === series.numCases + series.numControls);
    row.stats[series.ancestry] = {
      pval: cell.pval,
      beta: cell.beta,
      se: cell.se,
      af: cell.af,
      maf: cell.maf,
      num_samples: cell.nSamples !== undefined ? cell.nSamples : cell.numSamples ?? series.numSamples ?? null,
      ...(seriesMatchesSamples && series.numCases != null ? { num_cases: series.numCases } : {}),
      ...(seriesMatchesSamples && series.numControls != null ? { num_controls: series.numControls } : {}),
      ...(cell.sourceTest !== undefined ? { sourceTest: cell.sourceTest } : {}),
    };
    row.num_ancestries_tested += 1;
  }

  // Strongest trait first, by its best stratum, computed once per row rather than per comparison.
  const bestP = (row: PhewasTraitRow) => Math.min(
    ...ancestries.map((x) => row.stats[x.id].pval ?? Number.POSITIVE_INFINITY),
  );
  const rows = [...byTrait.values()]
    .map((row) => ({ row, best: bestP(row) }))
    .sort((a, b) => a.best - b.best || a.row.trait.localeCompare(b.row.trait))
    .map(({ row }) => row);

  if (rows.length === 0) return { status: "variant_not_found" };

  return {
    status: "ready",
    variant: {
      variant_id: canonicalVariantId(variant),
      chrom: hit.chrom,
      pos: hit.pos,
      ref: hit.ref,
      alt: hit.alt,
      gene_name: hit.geneName ?? hit.nearestGenes[0] ?? null,
      consequence: hit.consequence,
      rsids: hit.rsids,
    },
    rows,
    ancestries,
  };
}
