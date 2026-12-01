import "server-only";
import { sourceAf, sourceMaf } from "@/lib/association-filters/frequency";

import fs from "node:fs";
import { publicDatasetContext } from "./dataset-context";
import { getLocalDataset } from "./local-dataset";
import { localFileReceipt, recordSourceReceipt, type ReleaseKind, type SourceReceipt } from "./provenance";

import { buildAncestryRegistry, slugifyAncestry, type Ancestry, type AncestryInfo } from "@/lib/ancestry";
import { consequenceAnnotation } from "@/lib/consequences";
import { chromRank, normalizeChrom } from "@/lib/constants";
import { canonicalVariantId } from "@/lib/variants";

import { readAncestryDeclarations } from "./ancestry-declarations";
import {
  ancestriesStamp, assertSeriesReadable, getPhewebPaths, localReleaseIdentity, NoValidReleaseError, precomputedPlotFiles, releaseStamp,
} from "./paths";
import { ancestriesByTrait, buildSeriesKeys, type SeriesKey } from "./phenocode";
import { splitLabels } from "./series-columns";

/**
 * The whole catalog, held in memory.
 *
 * `phenotypes.json` + `pheno-list.json` + `top_hits.json` total well under a
 * megabyte on this cohort (13 KB + 8 KB + 417 KB), so there is no reason to
 * query them. Everything the landing page, the phenotype list, and the top-hits
 * table need is here, and none of it touches an association file.
 *
 * Per-series row counts and median λ come from the 40 `qq/*.json` summaries,
 * which cost 245 ms to read and save a 75 s scan.
 *
 * Sample sizes and case/control counts are carried when supplied by a source.
 * Missing counts stay null rather than defaulting to a measured zero.
 */

/** A locus, as PheWeb reports it on a summary row. */
export interface PhewebLocus {
  readonly variantId: string;
  readonly chrom: string;
  readonly pos: number;
  readonly ref: string;
  readonly alt: string;
  /** Comma-separated upstream; split before linking. May be empty. */
  readonly rsids: readonly string[];
  /** PheWeb's *nearest* genes, not an annotation. Comma-separated upstream. */
  readonly nearestGenes: readonly string[];
  readonly pval: number;
}

export interface PhewebSeries {
  readonly phenocode: string;
  readonly trait: string;
  readonly ancestry: Ancestry;
  readonly traitLabel: string;
  readonly category: string | null;
  /** Loci at p ≤ 5e-8, as counted by PheWeb. */
  readonly numPeaks: number;
  /** Loci at p ≤ 1e-6, as counted by PheWeb. */
  readonly secondaryNumPeaks: number;
  /** Public summaries may only supply candidate counts for the selected group. */
  readonly candidateCountSupplied?: boolean;
  /**
   * PheWeb's `gc_lambda_hundred`. This is λ at the 0.01 quantile, NOT median
   * λ_GC -- kept as provenance only. The λ the UI shows is recomputed from the
   * served variant set; see `lambdaGC` in `@/lib/constants`.
   */
  readonly gcLambdaAtHundredth: number | null;
  /**
   * Median-quantile λ_GC, read from `qq/<phenocode>.json`'s
   * `overall.gc_lambda["0.5"]`.
   *
   * This is the SAME quantity the app recomputes from the served variant set --
   * verified in `test/pheweb-series-scan.test.ts`, where a full scan of
   * B_dlab27_hba1c_percent reproduces PheWeb's 0.95413. Using PheWeb's copy is
   * therefore not a departure from the "λ_GC is recomputed" policy, it is the
   * same computation already done, and it costs 245 ms for all 40 series against
   * 75 s of scanning.
   *
   * NOT `gc_lambda_hundred`, which is the 0.01 quantile — see
   * `gcLambdaAtHundredth`.
   */
  readonly lambdaGC: number | null;
  /** Rows in the series file, from `qq/<phenocode>.json`'s `overall.count`. */
  readonly numVariantsTested: number | null;
  /** Source-reported phenotype counts; absent in older local releases. */
  readonly numSamples?: number | null;
  readonly numCases?: number | null;
  readonly numControls?: number | null;
  readonly best: PhewebLocus | null;
  /**
   * Effect size at the best locus.
   *
   * `phenotypes.json` names the top variant but carries no beta, while
   * `top_hits.json` carries beta/sebeta/af for the same variant. They are
   * joined on (phenocode, variant) rather than assumed to agree, so a top hit
   * that does not match the summary's variant contributes nothing.
   */
  readonly bestEffect: { beta: number | null; se: number | null; af: number | null } | null;
  /** Source-reported association test name (e.g. ADD or ADD-CONDTL), if supplied. */
  readonly sourceTest?: string | null;
}

export interface PhewebTopHit extends PhewebLocus {
  readonly phenocode: string;
  readonly trait: string;
  readonly ancestry: Ancestry;
  readonly traitLabel: string;
  readonly category: string | null;
  readonly beta: number | null;
  readonly se: number | null;
  readonly af: number | null;
  /** Source-reported MAF only; absent values remain null. */
  readonly maf: number | null;
  readonly numSignificantInPeak: number | null;
  readonly consequence?: string | null;
  readonly caseAf?: number | null;
  readonly controlAf?: number | null;
  readonly sourceTest?: string | null;
}

export interface PhewebTrait {
  readonly trait: string;
  readonly traitLabel: string;
  readonly category: string | null;
  readonly ancestries: readonly Ancestry[];
}

export interface PhewebCatalog {
  readonly releaseId: string;
  readonly releaseKind?: ReleaseKind;
  readonly sourceReceipts?: readonly SourceReceipt[];
  /**
   * The release's strata, in presentation order: what the data declares, as
   * `ancestries.json` (if any) describes them. The ONE place the app learns
   * which strata exist; nothing else in the code names one.
   */
  readonly ancestries: readonly AncestryInfo[];
  /** Cosmetic/group declarations have an independent catalog-invalidation token. */
  readonly ancestriesStamp: string;
  readonly series: readonly PhewebSeries[];
  readonly traits: readonly PhewebTrait[];
  readonly topHits: readonly PhewebTopHit[];
  readonly categories: ReadonlyMap<string, number>;
  readonly byPhenocode: ReadonlyMap<string, PhewebSeries>;
  readonly byTrait: ReadonlyMap<string, readonly PhewebSeries[]>;
}

function readJson(file: string, label: string): unknown {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    throw new NoValidReleaseError(`PheWeb data is not readable: cannot read ${label}.`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new NoValidReleaseError(`PheWeb data is not readable: ${label} is not valid JSON.`);
  }
}

function finiteOrNull(raw: unknown): number | null {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
}

function countOrNull(raw: unknown): number | null {
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
}

function nonEmptyStringOrNull(raw: unknown): string | null {
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

function locusFrom(row: Record<string, unknown>): PhewebLocus | null {
  const rawChrom = nonEmptyStringOrNull(row.chrom);
  const pos = finiteOrNull(row.pos);
  const ref = nonEmptyStringOrNull(row.ref)?.toUpperCase() ?? null;
  const alt = nonEmptyStringOrNull(row.alt)?.toUpperCase() ?? null;
  const pval = finiteOrNull(row.pval);
  if (
    rawChrom === null ||
    pos === null ||
    !Number.isSafeInteger(pos) ||
    pos < 1 ||
    ref === null ||
    alt === null ||
    pval === null ||
    pval < 0 ||
    pval > 1
  ) return null;
  const chrom = normalizeChrom(rawChrom);
  return {
    variantId: canonicalVariantId({ chrom, pos, ref, alt }),
    chrom,
    pos,
    ref,
    alt,
    rsids: splitLabels(row.rsids),
    nearestGenes: splitLabels(row.nearest_genes),
    pval,
  };
}

function buildCatalog(): PhewebCatalog {
  const paths = getPhewebPaths();
  const sourceFiles = [paths.phenoList, paths.phenotypes, paths.topHits, paths.ancestries];

  const phenoList = readJson(paths.phenoList, "pheno-list.json");
  const phenotypes = readJson(paths.phenotypes, "phenotypes.json");
  const topHitsRaw = readJson(paths.topHits, "top_hits.json");
  if (!Array.isArray(phenotypes) || phenotypes.length === 0) {
    throw new NoValidReleaseError("PheWeb data is not readable: phenotypes.json is not a non-empty array.");
  }
  if (!Array.isArray(phenoList)) {
    throw new NoValidReleaseError("PheWeb data is not readable: pheno-list.json is not an array.");
  }

  /**
   * `pheno-list.json` is the declaration and `phenotypes.json` the summary.
   * Both carry `ancestry`, `category` and `phenostring`; we take identity from
   * the list (it is the input `pheweb` was told to build) and summaries from
   * `phenotypes.json`, and require the two to agree on ancestry.
   */
  const declared = new Map<string, {
    ancestry: Ancestry; category: string | null; label: string | null;
    numSamples: number | null; numCases: number | null; numControls: number | null;
  }>();
  const spellings: string[] = [];
  for (const entry of phenoList as Array<Record<string, unknown>>) {
    const phenocode = nonEmptyStringOrNull(entry.phenocode);
    const ancestry = slugifyAncestry(entry.ancestry);
    if (phenocode === null) continue;
    if (ancestry === null) {
      throw new NoValidReleaseError(
        `pheno-list.json declares an ancestry that is not a usable name (${JSON.stringify(entry.ancestry)}) ` +
          `for phenotype ${phenocode}. It needs at least one letter or digit.`,
      );
    }
    spellings.push(entry.ancestry as string);
    declared.set(phenocode, {
      ancestry,
      category: nonEmptyStringOrNull(entry.category),
      label: nonEmptyStringOrNull(entry.phenostring),
      numSamples: countOrNull(entry.num_samples),
      numCases: countOrNull(entry.num_cases),
      numControls: countOrNull(entry.num_controls),
    });
  }

  /**
   * The strata are whatever `pheno-list.json` declares; `ancestries.json`, when
   * the release has one, only describes how to present them. A mismatch between
   * the two is worth saying once, not worth refusing the release for: the file
   * is presentation, and the data is right whatever it says.
   */
  const declarations = readAncestryDeclarations(paths.ancestries);
  let registry: ReturnType<typeof buildAncestryRegistry>;
  try {
    registry = buildAncestryRegistry(spellings, declarations);
  } catch (error) {
    throw new NoValidReleaseError(
      `PheWeb data is not readable: ancestries.json ${error instanceof Error ? error.message : "is not usable"}.`,
    );
  }
  if (declarations === null) {
    /* Zero-config is a legitimate way to run, but it cannot know that a stratum pools the others, and
       counting a pooled stratum as an independent population misreads every result beside it. So say so. */
    console.warn(
      `[pheweb] no ancestries.json beside pheno-list.json: ${registry.ancestries.map((a) => a.id).join(", ")} are shown with ` +
        "the spelling in pheno-list.json, palette colours, and as independent (not pooled) populations. " +
        "Add one to declare a pooled stratum, labels, colours or an order.",
    );
  }
  if (registry.undeclared.length > 0) {
    console.warn(
      `[pheweb] ancestries.json does not describe ${registry.undeclared.join(", ")}; ` +
        "showing them with the spelling in pheno-list.json, a palette colour, and as independent (not pooled) strata.",
    );
  }
  if (registry.unused.length > 0) {
    console.warn(
      `[pheweb] ancestries.json describes ${registry.unused.join(", ")}, which pheno-list.json does not declare; ignored.`,
    );
  }
  const rank = new Map(registry.ancestries.map((info, index) => [info.id, index]));

  const summaries = new Map<string, Record<string, unknown>>();
  for (const row of phenotypes as Array<Record<string, unknown>>) {
    const phenocode = nonEmptyStringOrNull(row.phenocode);
    if (phenocode !== null) summaries.set(phenocode, row);
  }

  const pairs: Array<{ phenocode: string; ancestry: Ancestry }> = [];
  for (const [phenocode, meta] of declared) pairs.push({ phenocode, ancestry: meta.ancestry });
  const keys: readonly SeriesKey[] = buildSeriesKeys(pairs);
  const keyByPhenocode = new Map(keys.map((k) => [k.phenocode, k]));

  /**
   * Per-series row count and median λ, without touching an association file.
   *
   * `qq/<phenocode>.json` already carries both, and reading all 40 costs 245 ms
   * against the 75 s a full scan of every series would take. A missing or
   * unparseable file degrades to nulls rather than failing the catalog: the
   * summary is a convenience, and the plot routes scan for themselves anyway.
   */
  const summaryOf = (phenocode: string): { count: number | null; lambda: number | null } => {
    try {
      const file = precomputedPlotFiles(phenocode).qq;
      const raw = fs.readFileSync(file, "utf8");
      sourceFiles.push(file);
      const parsed = JSON.parse(raw) as unknown;
      const overall =
        parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as { overall?: unknown }).overall
          : undefined;
      const overallObj =
        overall && typeof overall === "object" && !Array.isArray(overall)
          ? (overall as { count?: unknown; gc_lambda?: unknown })
          : undefined;
      const gcLambda =
        overallObj?.gc_lambda && typeof overallObj.gc_lambda === "object" && !Array.isArray(overallObj.gc_lambda)
          ? (overallObj.gc_lambda as Record<string, unknown>)
          : undefined;
      const rawLambda = finiteOrNull(gcLambda?.["0.5"]);
      return {
        count: countOrNull(overallObj?.count),
        lambda: rawLambda !== null && rawLambda >= 0 ? rawLambda : null,
      };
    } catch {
      return { count: null, lambda: null };
    }
  };

  const series: PhewebSeries[] = keys.map((key) => {
    const meta = declared.get(key.phenocode)!;
    const summary = summaries.get(key.phenocode) ?? {};
    const qq = summaryOf(key.phenocode);
    const summaryAncestry = slugifyAncestry(summary.ancestry);
    if (summaryAncestry !== null && summaryAncestry !== key.ancestry) {
      throw new NoValidReleaseError(
        `Ancestry disagrees between pheno-list.json (${key.ancestry}) and phenotypes.json ` +
          `(${summaryAncestry}) for ${key.phenocode}.`,
      );
    }
    return {
      phenocode: key.phenocode,
      trait: key.trait,
      ancestry: key.ancestry,
      traitLabel: meta.label ?? nonEmptyStringOrNull(summary.phenostring) ?? key.trait,
      category: meta.category ?? nonEmptyStringOrNull(summary.category),
      numPeaks: finiteOrNull(summary.num_peaks) ?? 0,
      secondaryNumPeaks: finiteOrNull(summary.secondary_num_peaks) ?? 0,
      gcLambdaAtHundredth: finiteOrNull(summary.gc_lambda_hundred),
      lambdaGC: qq.lambda,
      numVariantsTested: qq.count,
      numSamples: meta.numSamples ?? countOrNull(summary.num_samples),
      numCases: meta.numCases ?? countOrNull(summary.num_cases),
      numControls: meta.numControls ?? countOrNull(summary.num_controls),
      best: locusFrom(summary),
      bestEffect: null,
      ...(nonEmptyStringOrNull(summary.test) !== null ? { sourceTest: nonEmptyStringOrNull(summary.test) } : {}),
    };
  });

  const byPhenocode = new Map(series.map((s) => [s.phenocode, s]));
  const byTrait = new Map<string, PhewebSeries[]>();
  for (const s of series) {
    const list = byTrait.get(s.trait);
    if (list) list.push(s);
    else byTrait.set(s.trait, [s]);
  }

  const strata = ancestriesByTrait(keys, registry.ancestries.map((info) => info.id));
  const traits: PhewebTrait[] = [...byTrait.entries()]
    .map(([trait, rows]) => ({
      trait,
      traitLabel: rows[0].traitLabel,
      category: rows[0].category,
      ancestries: strata.get(trait) ?? [],
    }))
    .sort((a, b) => a.traitLabel.localeCompare(b.traitLabel));

  const categories = new Map<string, number>();
  for (const s of series) {
    if (s.category === null) continue;
    categories.set(s.category, (categories.get(s.category) ?? 0) + 1);
  }

  const topHits: PhewebTopHit[] = [];
  if (Array.isArray(topHitsRaw)) {
    for (const row of topHitsRaw as Array<Record<string, unknown>>) {
      const phenocode = nonEmptyStringOrNull(row.phenocode);
      const locus = locusFrom(row);
      if (phenocode === null || locus === null) continue;
      const key = keyByPhenocode.get(phenocode);
      // A hit for a phenocode the catalog does not declare is dropped rather
      // than shown without a stratum: an ancestry column that says "unknown" is
      // worse than a row that is not there.
      if (!key) continue;
      const declaredMeta = byPhenocode.get(phenocode);
      let af: number | null;
      let caseAf: number | null;
      let controlAf: number | null;
      let maf: number | null;
      try {
        af = sourceAf(row.af);
        caseAf = row.case_af !== undefined ? sourceAf(row.case_af) : null;
        controlAf = row.control_af !== undefined ? sourceAf(row.control_af) : null;
        maf = sourceMaf(row.maf);
      } catch (error) {
        throw new NoValidReleaseError(
          `PheWeb data is not readable: top_hits.json contains an invalid frequency for ${phenocode}` +
            `${error instanceof Error ? ` (${error.message})` : ""}.`,
        );
      }
      const consequence = typeof row.consequence === "string" ? consequenceAnnotation(row.consequence) : null;
      const sourceTest = nonEmptyStringOrNull(row.test);
      topHits.push({
        ...locus,
        phenocode,
        trait: key.trait,
        ancestry: key.ancestry,
        traitLabel: declaredMeta?.traitLabel ?? nonEmptyStringOrNull(row.phenostring) ?? key.trait,
        category: declaredMeta?.category ?? nonEmptyStringOrNull(row.category),
        beta: finiteOrNull(row.beta),
        se: finiteOrNull(row.sebeta),
        af,
        maf,
        numSignificantInPeak: finiteOrNull(row.num_significant_in_peak),
        ...(consequence !== null ? { consequence } : {}),
        ...(caseAf !== null ? { caseAf } : {}),
        ...(controlAf !== null ? { controlAf } : {}),
        ...(sourceTest !== null ? { sourceTest } : {}),
      });
    }
    topHits.sort(
      (a, b) =>
        a.pval - b.pval ||
        chromRank(normalizeChrom(a.chrom)) - chromRank(normalizeChrom(b.chrom)) ||
        a.pos - b.pos ||
        (a.trait < b.trait ? -1 : a.trait > b.trait ? 1 : 0) ||
        (a.ancestry < b.ancestry ? -1 : a.ancestry > b.ancestry ? 1 : 0) ||
        (a.variantId < b.variantId ? -1 : a.variantId > b.variantId ? 1 : 0),
    );
  }

  /* Join the effect size onto each series' best locus. `top_hits` is already
     p-value sorted, so the first match per phenocode is the strongest, and the
     variant identity is compared rather than trusted. One pass over the hits
     (a series' phenocode is unique), not a scan of them per series. */
  const bestVariantOf = new Map<string, string>();
  for (const row of series) if (row.best !== null) bestVariantOf.set(row.phenocode, row.best.variantId);
  const effectHitOf = new Map<string, PhewebTopHit>();
  for (const hit of topHits) {
    if (!effectHitOf.has(hit.phenocode) && bestVariantOf.get(hit.phenocode) === hit.variantId) {
      effectHitOf.set(hit.phenocode, hit);
    }
  }
  const withEffect: PhewebSeries[] = series.map((row) => {
    const hit = effectHitOf.get(row.phenocode);
    if (!hit) return row;
    return { ...row, bestEffect: { beta: hit.beta, se: hit.se, af: hit.af } };
  });
  const byPhenocodeWithEffect = new Map(withEffect.map((s) => [s.phenocode, s]));
  const byTraitWithEffect = new Map<string, PhewebSeries[]>();
  for (const s of withEffect) {
    const list = byTraitWithEffect.get(s.trait);
    if (list) list.push(s);
    else byTraitWithEffect.set(s.trait, [s]);
  }
  // A trait's strata in the registry's order, not the data file's, so the stratum a
  // page opens on does not depend on how `pheno-list.json` happened to be sorted.
  for (const list of byTraitWithEffect.values()) {
    list.sort((a, b) => (rank.get(a.ancestry) ?? 0) - (rank.get(b.ancestry) ?? 0));
  }

  const sourceReceipts = sourceFiles.map(localFileReceipt);
  for (const receipt of sourceReceipts) recordSourceReceipt(receipt);
  const release = localReleaseIdentity();
  return {
    ...release,
    sourceReceipts,
    ancestries: registry.ancestries,
    ancestriesStamp: ancestriesStamp(),
    series: withEffect,
    traits,
    topHits,
    categories,
    byPhenocode: byPhenocodeWithEffect,
    byTrait: byTraitWithEffect,
  };
}

// Do not retain catalogs without source-reported sample counts across hot reloads.
const PINNED = Symbol.for("pheweb.catalog.v4");
type PinnedGlobal = typeof globalThis & { [PINNED]?: PhewebCatalog };

/**
 * Memoised for the life of the process, keyed implicitly by the release stamp:
 * if the tree is replaced under a running server the stamp moves, and
 * `catalogIsStale` lets the health probe drop readiness rather than serving a
 * catalog that no longer describes the files on disk.
 */
export function getCatalog(): PhewebCatalog {
  const selected = publicDatasetContext();
  if (selected) return selected.catalog;
  if (getLocalDataset().genomeBuild !== "GRCh38") {
    throw new NoValidReleaseError("Local dataset metadata is invalid or incompatible. The local reader requires a GRCh38 dataset.");
  }
  const scope = globalThis as PinnedGlobal;
  const pinned = scope[PINNED];
  if (pinned) {
    for (const receipt of pinned.sourceReceipts ?? []) recordSourceReceipt(receipt);
    return pinned;
  }
  const built = buildCatalog();
  scope[PINNED] = built;
  return built;
}

/** True when the tree on disk has moved since the catalog was built. */
export function catalogIsStale(): boolean {
  const scope = globalThis as PinnedGlobal;
  const pinned = scope[PINNED];
  if (!pinned) return false;
  try {
    return releaseStamp() !== pinned.releaseId || ancestriesStamp() !== pinned.ancestriesStamp;
  } catch {
    return true;
  }
}

/**
 * O(1) readiness probe for `/api/health`.
 *
 * Verifies the three prerequisites for serving requests: the catalog parses,
 * it declares at least one series, and that series' association file and
 * Tabix index are both readable on disk. It intentionally avoids scanning
 * association rows so healthchecks stay faster than the pages they guard.
 */
export function assertServable(): void {
  const catalog = getCatalog();
  const first = catalog.series[0];
  if (!first) {
    throw new NoValidReleaseError("PheWeb data declares no phenotype series.");
  }
  assertSeriesReadable(first.phenocode);
}

/** Resolve a (trait, ancestry) pair back to the phenocode that names its files. */
export function phenocodeFor(trait: string, ancestry: Ancestry): string | null {
  const rows = getCatalog().byTrait.get(trait);
  return rows?.find((r) => r.ancestry === ancestry)?.phenocode ?? null;
}
