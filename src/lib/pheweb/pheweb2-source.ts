import "server-only";

import { datasetHref, type Dataset } from "@/lib/datasets";
import { datasetCapabilities } from "@/lib/dataset-capabilities";
import { FALLBACK_ANCESTRY_PALETTE, slugifyAncestry, type AncestryInfo } from "@/lib/ancestry";
import type { GeneLocusAnnotation } from "./gene-locus";
import { checkedPublicRegion, json, segment, PublicSourceError } from "./public-http";
import { canonicalVariantId, parseDecodedVariantId } from "@/lib/variants";
import {
  array, association, columnarRows, deduplicateVariantRows, record, manhattan, outsideWindow, parsePublicQqSummary, variantId, InvalidPublicData,
  type PublicAssociation, type PublicManhattan, type PublicQqSummary, type PublicRegion,
} from "./public-model";
import type { PublicSuggestion } from "./public-source";

const API = "/api/v1";
const token = (value: unknown): string => {
  if (typeof value !== "string" || !/^[a-z0-9_-]{1,64}$/i.test(value))
    throw new InvalidPublicData();
  return value;
};

const KNOWN_ANCESTRY_LABELS: Readonly<Record<string, string>> = {
  EUR: "European ancestry",
  EAS: "East Asian ancestry",
  CSA: "Central/South Asian ancestry",
  AFR: "African ancestry",
  AMR: "Admixed American ancestry",
  SAS: "South Asian ancestry",
};

function isCombinedSex(sex: string): boolean {
  const normalized = sex.toLowerCase();
  return normalized === "combined" || normalized === "both";
}

function defaultStratification(dataset: Dataset): string {
  return dataset.id === "ukb-imaging" ? "all.both" : "all.combined";
}

/** PheWeb 2 declares ancestry then sex; retain both dimensions in every series. */
export function stratification(value: unknown) {
  const source = record(value);
  if (Object.keys(source).some((key) => key !== "ancestry" && key !== "sex"))
    throw new InvalidPublicData();
  const ancestry = token(source.ancestry), sex = token(source.sex);
  const code = `${ancestry}.${sex}`;
  const id = slugifyAncestry(code);
  if (!id) throw new InvalidPublicData();
  const label = (part: string) => part.charAt(0).toUpperCase() + part.slice(1).replace(/[_-]/g, " ");
  const ancestryLabel =
    ancestry.toLowerCase() === "all"
      ? "All ancestries"
      : (KNOWN_ANCESTRY_LABELS[ancestry.toUpperCase()] ?? `${label(ancestry)} ancestry`);
  const sexLabel = isCombinedSex(sex) ? "All sexes" : label(sex);
  return {
    code,
    id,
    label: `${ancestryLabel} · ${sexLabel}`,
  };
}

function checkedStratification(code = "all.combined"): string {
  const parts = code.split(".");
  if (parts.length !== 2) throw new InvalidPublicData();
  return stratification({ ancestry: parts[0], sex: parts[1] }).code;
}

/** ADD-CONDTL is the main additive effect from the interaction model, not its interaction coefficient. */
function additive(row: Record<string, unknown>): boolean {
  return row.test === "ADD" || row.test === "ADD-CONDTL" ||
    ((!row.test || row.test === "") && !row.interaction);
}

export function parseAssociation(value: unknown, expected?: string, qualifiedCode = false): PublicAssociation {
  const row = record(value);
  const group = stratification(row.stratification);
  if (expected && group.code !== expected) throw new InvalidPublicData();
  if (typeof row.phenocode !== "string" || !row.phenocode.length)
    throw new InvalidPublicData();
  // Gene summaries append the full group; ordinary phenotype/variant summaries do not.
  const suffix = `.${group.code}`;
  const phenocode = qualifiedCode && row.phenocode.endsWith(suffix)
    ? row.phenocode.slice(0, -suffix.length) : row.phenocode;
  const missing = row.pval === -1;
  return {
    ...association({
      ...row,
      phenocode,
      pval: missing ? null : row.pval,
      beta: missing ? null : row.beta,
      sebeta: missing ? null : row.sebeta,
      af: missing ? null : row.af,
      maf: missing ? null : row.maf,
      num_samples: missing ? null : (row.n_samples ?? row.num_samples),
    }, true),
    stratum: group.id,
    stratification: group.code,
  };
}

export function parseAssociations(value: unknown, expected?: string, qualifiedCodes = false): PublicAssociation[] {
  const out: PublicAssociation[] = [];
  const byKey = new Map<string, { index: number; tests: Set<string> }>();
  for (const entry of array(value)) {
    const raw = record(entry);
    if (!additive(raw)) continue;
    const row = parseAssociation(raw, expected, qualifiedCodes);
    const key = `${row.phenocode}\0${row.stratification}`;
    const testKey = row.sourceTest ?? "";
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { index: out.length, tests: new Set([testKey]) });
      out.push(row);
      continue;
    }
    const current = out[existing.index];
    const canPreferAdd =
      !existing.tests.has(testKey) &&
      ((current.sourceTest === "ADD" && row.sourceTest === "ADD-CONDTL") ||
        (current.sourceTest === "ADD-CONDTL" && row.sourceTest === "ADD"));
    if (!canPreferAdd) throw new InvalidPublicData();
    existing.tests.add(testKey);
    if (row.sourceTest === "ADD") {
      out[existing.index] = row;
    }
  }
  return out;
}

export async function strata(dataset: Dataset, signal?: AbortSignal): Promise<(AncestryInfo & { sourceCode: string })[]> {
  return json(dataset, `${API}/variant/stratification_list`, (value) => {
    const codes = array(value).map((value) => {
      if (typeof value !== "string") throw new InvalidPublicData();
      return checkedStratification(value);
    });
    if (new Set(codes).size !== codes.length || codes.length === 0)
      throw new InvalidPublicData();
    const hasSpecificAncestry = codes.some((c) => c.split(".")[0].toLowerCase() !== "all");
    const hasSpecificSex = codes.some((c) => !isCombinedSex(c.split(".")[1].toLowerCase()));
    const rank = (code: string) => {
      const [ancestry, sex] = code.split(".");
      const lowerAncestry = ancestry.toLowerCase();
      const lowerSex = sex.toLowerCase();
      const sexRank = isCombinedSex(lowerSex)
        ? "0"
        : lowerSex === "female"
          ? "1"
          : lowerSex === "male"
            ? "2"
            : `3${lowerSex}`;
      return `${lowerAncestry === "all" ? "0" : `1${lowerAncestry}`}:${sexRank}`;
    };
    const groups = codes.sort((a, b) => rank(a).localeCompare(rank(b))).map((code, index) => {
      const [ancestry, sex] = code.split(".");
      const group = stratification({ ancestry, sex });
      const pooled =
        (ancestry.toLowerCase() === "all" && hasSpecificAncestry) ||
        (isCombinedSex(sex.toLowerCase()) && hasSpecificSex);
      return { id: group.id, label: group.label, color: FALLBACK_ANCESTRY_PALETTE[index % FALLBACK_ANCESTRY_PALETTE.length], pooled, sourceCode: code };
    });
    if (new Set(groups.map((group) => group.id)).size !== groups.length) throw new InvalidPublicData();
    return groups;
  }, undefined, signal);
}

export const phenotypes = (dataset: Dataset, signal?: AbortSignal) =>
  json(dataset, `${API}/phenotypes/`, parseAssociations, undefined, signal);

export const topHits = (dataset: Dataset, signal?: AbortSignal) =>
  json(dataset, `${API}/phenotypes/tophits`, (value) =>
    array(value).filter((row) => additive(record(row))).map((row) => parseAssociation(row)), undefined, signal);

/** These three upstream routes concatenate the suffix, so the leading dot is required. */
function phenotypePath(dataset: Dataset, phenocode: string, code: string | undefined, resource: string) {
  return `${API}/phenotypes/${segment(phenocode)}/.${segment(checkedStratification(code ?? defaultStratification(dataset)))}/${resource}`;
}

export async function manhattanPlot(dataset: Dataset, phenocode: string, code?: string, signal?: AbortSignal) {
  const sourceCode = checkedStratification(code ?? defaultStratification(dataset));
  return json(dataset, phenotypePath(dataset, phenocode, sourceCode, "manhattan"), (value) => {
    const source = record(value);
    const plot = manhattan({
      ...source,
      unbinned_variants: array(source.unbinned_variants).flatMap((value) => {
        const row = record(value);
        // PheWeb2's explicit missing marker (-1) is not a zero p-value or a plotted result.
        if (!additive(row) || row.pval === -1) return [];
        return [{ ...row, num_samples: row.n_samples ?? row.num_samples }];
      }),
    });
    const stratum = slugifyAncestry(sourceCode);
    if (!stratum) throw new InvalidPublicData();
    return { ...plot, variants: plot.variants.map((row) => ({ ...row, stratification: sourceCode, stratum })) };
  }, undefined, signal);
}

export type InteractionDefinition = PublicAssociation & {
  phenocode: string;
  effectKind: "interaction";
  interaction: string;
  stratification: string;
  stratum: string;
  groupLabel: string;
};

export type InteractionManhattan = {
  effectKind: "interaction";
  definition: InteractionDefinition;
  /** Exact source value, never derived from a test-name prefix. */
  sourceTest: string | null;
  plot: PublicManhattan;
};

/** A supplied interaction test name: absent, or bounded printable text that is not an additive model. */
function interactionTest(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 128 || /[\u0000-\u001f\u007f]/u.test(value) || value === "ADD" || value === "ADD-CONDTL")
    throw new InvalidPublicData();
  return value;
}

function requireInteractionSource(dataset: Dataset): void {
  if (!datasetCapabilities(dataset).interactions.phenotypeSummary) {
    throw new PublicSourceError("not_found", "This study does not supply a verified interaction analysis API.");
  }
}

/** Interaction discovery is independent of the ordinary additive phenotype list. */
export async function interactionAnalyses(dataset: Dataset, phenocode?: string, signal?: AbortSignal): Promise<InteractionDefinition[]> {
  requireInteractionSource(dataset);
  const resource = phenocode === undefined ? "interaction_list" : `${segment(phenocode)}/interaction_list`;
  return json(dataset, `${API}/phenotypes/${resource}`, (value) => {
    const rows = array(value);
    if (rows.length > 20_000) throw new InvalidPublicData();
    // One analysis per phenotype, term and group: a repeated group, or two source codes naming one group, is invalid.
    const seen = new Set<string>();
    return rows.map((value) => {
      const raw = record(value);
      const interaction = token(raw.interaction);
      interactionTest(raw.test);
      const association = parseAssociation(raw);
      if (!association.phenocode || (phenocode !== undefined && association.phenocode !== phenocode)) throw new InvalidPublicData();
      const group = stratification(raw.stratification);
      const key = `${association.phenocode}\0${interaction}\0${group.id}`;
      if (seen.has(key)) throw new InvalidPublicData();
      seen.add(key);
      return { ...association, phenocode: association.phenocode, effectKind: "interaction", interaction,
        stratification: group.code, stratum: group.id, groupLabel: group.label };
    });
  }, undefined, signal);
}

/** A distinct route/model contract: never route an interaction through additive readers. */
export async function interactionManhattanPlot(dataset: Dataset, definition: InteractionDefinition, signal?: AbortSignal): Promise<InteractionManhattan> {
  requireInteractionSource(dataset);
  const term = token(definition.interaction);
  const group = checkedStratification(definition.stratification);
  const resource = `${API}/phenotypes/${segment(definition.phenocode)}/.interaction-${segment(term)}.${segment(group)}/manhattan`;
  const parsed = await json(dataset, resource, (value) => {
    const source = record(value);
    const rows = array(source.unbinned_variants);
    if (rows.length > 10_000 || array(source.variant_bins).length > 10_000) throw new InvalidPublicData();
    const tests = new Set<string>();
    const retained = rows.flatMap((value) => {
      const row = record(value);
      const test = interactionTest(row.test);
      if (test === null) throw new InvalidPublicData();
      if (row.interaction !== undefined && row.interaction !== term) throw new InvalidPublicData();
      if (row.phenocode !== undefined && row.phenocode !== definition.phenocode) throw new InvalidPublicData();
      if (row.stratification !== undefined && stratification(row.stratification).code !== group) throw new InvalidPublicData();
      tests.add(test);
      // PheWeb2's explicit missing marker is not a zero p-value or a plotted result.
      return row.pval === -1 ? [] : [{ ...row, num_samples: row.n_samples ?? row.num_samples }];
    });
    // The source ranges have no per-test identity; mixing tests would mislabel them.
    if (tests.size > 1) throw new InvalidPublicData();
    const plot = manhattan({ ...source, unbinned_variants: retained });
    const markCount = plot.bins.reduce((sum, bin) => sum + bin.values.length + bin.extents.length, plot.variants.length);
    if (markCount > 50_000) throw new InvalidPublicData();
    // `manhattan` has already merged or rejected duplicate variants.
    const variants = plot.variants.map((row) => ({ ...row, phenocode: definition.phenocode, stratum: definition.stratum, stratification: group }));
    return { sourceTest: [...tests][0] ?? null, plot: { ...plot, variants } };
  }, undefined, signal);
  // Revalidate against the current definition even when the plot came from cache.
  if (definition.sourceTest && parsed.sourceTest && definition.sourceTest !== parsed.sourceTest) throw new InvalidPublicData();
  return { effectKind: "interaction", definition, ...parsed, sourceTest: parsed.sourceTest ?? definition.sourceTest ?? null };
}

export async function qqSummary(dataset: Dataset, phenocode: string, code?: string, signal?: AbortSignal): Promise<PublicQqSummary> {
  return json(dataset, phenotypePath(dataset, phenocode, code, "qq"), parsePublicQqSummary, undefined, signal);
}

export async function variant(dataset: Dataset, id: string, code?: string, signal?: AbortSignal) {
  const group = checkedStratification(code ?? defaultStratification(dataset));
  return json(dataset, `${API}/variant/${segment(id)}/${segment(group)}`, (value) => {
    if (value === null) throw new PublicSourceError("not_found", "This variant was not found in this analysis group.");
    const source = record(value), identity = association(source);
    const expected = parseDecodedVariantId(id);
    const expectedId = expected ? `${expected.chrom}-${expected.pos}-${expected.ref}-${expected.alt}` : id;
    if (!variantId(identity) || variantId(identity) !== expectedId) throw new InvalidPublicData();
    return { identity, rows: parseAssociations(source.phenos, group) };
  }, undefined, signal);
}

export async function region(dataset: Dataset, phenocode: string, window: PublicRegion, code?: string, signal?: AbortSignal) {
  const checked = checkedPublicRegion(window);
  return json(dataset, phenotypePath(dataset, phenocode, code, `region/${segment(`${checked.chrom}:${checked.start}-${checked.end}`)}`), (value) => {
    // PheWeb 2 adds this scalar alongside otherwise columnar results.
    const rows = columnarRows(value, ["max_log10p"]).flatMap((row) => {
      if (!additive(row) || row.pvalue === -1) return [];
      const result = association({ ...row, chrom: row.chr, pos: row.position, pval: row.pvalue, rsids: row.rsid, num_samples: row.n_samples });
      if (outsideWindow(result, checked)) throw new InvalidPublicData();
      return [result];
    });
    return deduplicateVariantRows(rows);
  }, undefined, signal);
}

/**
 * The one slow resource: every phenotype in every group, 1.95 MB whatever the gene, and 8-25 s
 * from a cold source (3 s once it is warm; measured 2026-11-11). The usual 15 s gave up on the
 * first visit to a gene, so this request alone may wait longer.
 */
const GENE_TIMEOUT_MS = 30_000;

export async function gene(dataset: Dataset, symbol: string, signal?: AbortSignal) {
  return json(dataset, `${API}/gene/${segment(symbol)}`, (value) => {
    const source = record(value);
    if (typeof source.gene !== "string" || source.gene.toLowerCase() !== symbol.toLowerCase()) throw new InvalidPublicData();
    return parseAssociations(source.data, undefined, true);
  }, GENE_TIMEOUT_MS, signal);
}

async function autocomplete(dataset: Dataset, query: string, signal?: AbortSignal): Promise<Record<string, unknown>[]> {
  // Keep the trailing slash: the upstream redirect can incorrectly switch to HTTP.
  // PheWeb 2 returns HTTP 404 ("Could not find any results") for some zero-match
  // queries (such as "HLA-D") instead of 200 {"suggestions": []}.
  try {
    return await json(dataset, `${API}/autocomplete/?${new URLSearchParams({ query })}`, (value) => array(record(value).suggestions).map(record), undefined, signal);
  } catch (error) {
    if (error instanceof PublicSourceError && error.reason === "not_found") return [];
    throw error;
  }
}

export async function geneAnnotation(dataset: Dataset, symbol: string, signal?: AbortSignal): Promise<GeneLocusAnnotation | null> {
  const rows = await autocomplete(dataset, symbol, signal);
  const gene = rows.find((row) => typeof row.gene === "string" && row.gene.toLowerCase() === symbol.toLowerCase());
  if (!gene) return null;
  if (typeof gene.start !== "number" || !Number.isSafeInteger(gene.start) || gene.start < 0)
    throw new InvalidPublicData();
  const startPos = gene.start + 1;
  const coords = association({ chrom: gene.chrom, pos: startPos });
  if (!coords.chrom || coords.pos === null || typeof gene.stop !== "number" || !Number.isSafeInteger(gene.stop) || gene.stop < coords.pos)
    throw new InvalidPublicData();
  return { gene_name: gene.gene as string, gene_id: null, chrom: coords.chrom, start_pos: coords.pos, end_pos: gene.stop };
}

export async function search(dataset: Dataset, query: string, signal?: AbortSignal): Promise<PublicSuggestion[]> {
  const rows = await autocomplete(dataset, query, signal);
  const seen = new Set<string>();
  return rows.flatMap((row) => {
    let kind: "pheno" | "gene" | "variant", id: string, label: string;
    if (typeof row.phenocode === "string") {
      kind = "pheno"; id = row.phenocode; label = typeof row.phenostring === "string" && row.phenostring.length > 0 ? row.phenostring : id;
    } else if (typeof row.gene === "string") {
      kind = "gene"; id = row.gene; label = id;
    } else if (typeof row.variant_id === "string") {
      kind = "variant";
      const parsed = parseDecodedVariantId(row.variant_id);
      if (!parsed || !parsed.ref || !parsed.alt) throw new InvalidPublicData();
      id = canonicalVariantId(parsed);
      const rsid = typeof row.rsid === "string" ? row.rsid.trim() : "";
      label = rsid ? `${rsid} · ${id}` : id;
    } else return [];
    try {
      segment(id);
    } catch {
      return [];
    }
    const href = datasetHref(dataset, kind, id);
    if (seen.has(href)) return [];
    seen.add(href);
    return [{ type: kind === "pheno" ? "trait" as const : kind, value: id, label, href }];
  });
}
