import "server-only";

import { datasetHref, type Dataset } from "@/lib/datasets";
import { canonicalVariantId, parseDecodedVariantId } from "@/lib/variants";
import type { GeneLocusAnnotation } from "./gene-locus";
import { checkedPublicRegion, json, MAX_LARGE_RESPONSE_BYTES, PublicSourceError, segment } from "./public-http";
import {
  array,
  association,
  columnarRows,
  deduplicateVariantRows,
  InvalidPublicData,
  isRequestedVariant,
  manhattan,
  outsideWindow,
  parsePublicQqSummary,
  record,
  type PublicAssociation,
  type PublicManhattan,
  type PublicQqSummary,
  type PublicRegion,
} from "./public-model";
import type { PublicSuggestion } from "./public-source";

const FINNGEN_TIMEOUT_MS = 25_000;
const NUMERIC_STRING = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function cleanOptionalText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new InvalidPublicData();
  const trimmed = value.trim();
  if (!trimmed || trimmed.toUpperCase() === "NA") return null;
  return trimmed;
}

function cleanListText(value: unknown): string | null {
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const item of value) {
      const cleaned = cleanOptionalText(item);
      if (cleaned !== null && cleaned !== ".") parts.push(cleaned);
    }
    return parts.length > 0 ? parts.join(",") : null;
  }
  const cleaned = cleanOptionalText(value);
  return cleaned === "." ? null : cleaned;
}

function cleanNumber(value: unknown, min = -Infinity, max = Infinity): number | null {
  if (value === undefined || value === null) return null;
  let parsed: number;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed || trimmed.toUpperCase() === "NA") return null;
    if (!NUMERIC_STRING.test(trimmed)) throw new InvalidPublicData();
    parsed = Number(trimmed);
  } else if (typeof value === "number") {
    parsed = value;
  } else {
    throw new InvalidPublicData();
  }
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new InvalidPublicData();
  }
  return parsed;
}

function resolvePval(rawPval: unknown, rawMlogp: unknown): number | null {
  const pval = cleanNumber(rawPval, 0, 1);
  if (pval !== null && pval > 0) return pval;
  const mlogp = cleanNumber(rawMlogp, 0);
  if (mlogp !== null && (pval === null || mlogp > 0)) {
    return mlogp >= 323 ? 0 : Math.pow(10, -mlogp);
  }
  return pval;
}

/** The estimate and frequency fields that every FinnGen association row names the same way. */
function finngenEstimates(row: Record<string, unknown>) {
  // Live FinnGen R13 regional payloads sometimes populate `maf` with alternate allele frequencies > 0.5;
  // accept `[0, 1]` and fold into minor allele frequency `[0, 0.5]`.
  const rawMaf = cleanNumber(row.maf, 0, 1);
  return {
    beta: cleanNumber(row.beta),
    sebeta: cleanNumber(row.sebeta, 0),
    case_af: cleanNumber(row.af_alt_cases ?? row.case_af ?? row.maf_cases, 0, 1),
    control_af: cleanNumber(row.af_alt_controls ?? row.control_af ?? row.maf_controls, 0, 1),
    maf: rawMaf === null ? null : Math.min(rawMaf, 1 - rawMaf),
    consequence: cleanOptionalText(row.most_severe ?? row.consequence),
  };
}

function stripVariantIdTokens(text: string): string {
  return text
    .split(/\s+/)
    .filter((token) => token.length > 0 && parseDecodedVariantId(token) === null)
    .join(" ");
}

function formatFinngenVariantLabel(display: string, canonical: string): string {
  const trimmed = display.trim();
  if (!trimmed) return canonical;
  const paren = /\(([^)]*)\)\s*$/.exec(trimmed);
  const prefix = paren ? trimmed.slice(0, paren.index).trim() : trimmed;
  const cleanedPrefix = prefix ? stripVariantIdTokens(prefix) : "";
  if (cleanedPrefix) {
    return `${cleanedPrefix} · ${canonical}`;
  }
  const inner = paren?.[1]?.trim() ?? "";
  const cleanedInner = inner ? stripVariantIdTokens(inner) : "";
  if (cleanedInner) {
    return `${cleanedInner} · ${canonical}`;
  }
  return canonical;
}

export async function phenotypes(
  dataset: Dataset,
  signal?: AbortSignal,
): Promise<PublicAssociation[]> {
  return json(
    dataset,
    "/api/phenos",
    (value) =>
      array(value).map((entry) => {
        const row = record(entry);
        const gcLambda =
          row.gc_lambda !== undefined && row.gc_lambda !== null
            ? record(row.gc_lambda)
            : null;
        const rawCode = typeof row.phenocode === "string" ? row.phenocode.trim() : row.phenocode;
        return association(
          {
            phenocode: rawCode,
            phenostring: cleanOptionalText(row.phenostring),
            category: cleanOptionalText(row.category),
            num_cases: cleanNumber(row.num_cases, 0),
            num_controls: cleanNumber(row.num_controls, 0),
            num_samples: cleanNumber(row.num_samples ?? row.n_sample, 0),
            num_peaks: cleanNumber(row.num_gw_significant ?? row.num_peaks, 0),
            gc_lambda_hundred: gcLambda ? cleanNumber(gcLambda["0.01"], 0) : null,
          },
          true,
        );
      }),
    undefined,
    signal,
  );
}

export async function topHits(): Promise<PublicAssociation[]> {
  throw new PublicSourceError(
    "not_found",
    "This study does not supply a top-hits summary endpoint.",
  );
}

export async function manhattanPlot(
  dataset: Dataset,
  phenocode: string,
  signal?: AbortSignal,
): Promise<PublicManhattan> {
  return json(
    dataset,
    `/api/manhattan/pheno/${segment(phenocode)}`,
    (value) => {
      const source = record(value);
      const normalizedVariants = array(source.unbinned_variants).map((entry) => {
        const row = record(entry);
        const nearestGenes =
          cleanListText(row.nearest_genes) ?? cleanListText(row.gene_most_severe);
        return {
          chrom: row.chrom ?? row.chr,
          pos: cleanNumber(row.pos ?? row.position, 1),
          ref: cleanOptionalText(row.ref),
          alt: cleanOptionalText(row.alt),
          rsids: cleanListText(row.rsids ?? row.rsid),
          nearest_genes: nearestGenes,
          pval: resolvePval(row.pval ?? row.pvalue, row.mlogp),
          mlogp: cleanNumber(row.mlogp, 0),
          ...finngenEstimates(row),
          af: cleanNumber(row.af_alt ?? row.af, 0, 1),
          num_significant_in_peak: cleanNumber(row.num_significant_in_peak, 0),
          num_samples: cleanNumber(row.num_samples ?? row.n_sample, 0),
          num_cases: cleanNumber(row.num_cases ?? row.n_case, 0),
          num_controls: cleanNumber(row.num_controls ?? row.n_control, 0),
          peak: row.peak === true,
        };
      });
      return manhattan({
        variant_bins: source.variant_bins,
        unbinned_variants: normalizedVariants,
      });
    },
    FINNGEN_TIMEOUT_MS,
    signal,
    MAX_LARGE_RESPONSE_BYTES,
  );
}

export async function qqSummary(
  dataset: Dataset,
  phenocode: string,
  signal?: AbortSignal,
): Promise<PublicQqSummary> {
  return json(
    dataset,
    `/api/qq/pheno/${segment(phenocode)}`,
    parsePublicQqSummary,
    undefined,
    signal,
  );
}

export async function variant(
  dataset: Dataset,
  id: string,
  signal?: AbortSignal,
): Promise<{ identity: PublicAssociation; rows: PublicAssociation[] }> {
  return json(
    dataset,
    `/api/variant/${segment(id)}`,
    (source) => {
      if (source === null || source === undefined) {
        throw new PublicSourceError("not_found", "This variant was not found in this dataset.");
      }
      const root = record(source);
      if (root.variant === null || root.variant === undefined) {
        throw new PublicSourceError("not_found", "This variant was not found in this dataset.");
      }
      const rawVariant = record(root.variant);
      if (Object.keys(rawVariant).length === 0) {
        throw new PublicSourceError("not_found", "This variant was not found in this dataset.");
      }
      const annotation =
        rawVariant.annotation !== undefined && rawVariant.annotation !== null
          ? record(rawVariant.annotation)
          : null;
      const annot =
        annotation?.annot !== undefined && annotation.annot !== null
          ? record(annotation.annot)
          : null;
      const identity = association({
        chrom: rawVariant.chr ?? rawVariant.chrom,
        pos: cleanNumber(rawVariant.pos, 1),
        ref: cleanOptionalText(rawVariant.ref),
        alt: cleanOptionalText(rawVariant.alt),
        rsids: cleanListText(annotation?.rsids ?? rawVariant.rsids),
        nearest_genes: cleanListText(
          annot?.gene_most_severe ?? annotation?.gene_most_severe ?? rawVariant.nearest_genes,
        ),
        consequence: cleanOptionalText(
          annot?.most_severe ?? annotation?.most_severe ?? rawVariant.most_severe,
        ),
        af: cleanNumber(annot?.AF ?? annot?.af_alt ?? rawVariant.af_alt, 0, 1),
      });
      if (!isRequestedVariant(identity, id)) {
        throw new InvalidPublicData();
      }
      const rows = array(root.results).map((entry) => {
        const row = record(entry);
        const rawCode = row.phenocode ?? row["#pheno"];
        const phenocode = typeof rawCode === "string" ? rawCode.trim() : rawCode;
        return association(
          {
            phenocode,
            phenostring: cleanOptionalText(row.phenostring),
            category: cleanOptionalText(row.category),
            pval: resolvePval(row.pval ?? row.pvalue, row.mlogp),
            mlogp: cleanNumber(row.mlogp, 0),
            ...finngenEstimates(row),
            af: cleanNumber(row.af_alt ?? row.af, 0, 1),
            num_cases: cleanNumber(row.n_case ?? row.num_cases, 0),
            num_controls: cleanNumber(row.n_control ?? row.num_controls, 0),
            num_samples: cleanNumber(row.n_sample ?? row.num_samples, 0),
          },
          true,
        );
      });
      return { identity, rows };
    },
    undefined,
    signal,
  );
}

export async function region(
  dataset: Dataset,
  phenocode: string,
  window: PublicRegion,
  signal?: AbortSignal,
): Promise<PublicAssociation[]> {
  const checked = checkedPublicRegion(window);
  const filter = `analysis in 3 and chromosome in '${checked.chrom}' and position ge ${checked.start} and position le ${checked.end}`;
  return json(
    dataset,
    `/api/region/${segment(phenocode)}/lz-results/?${new URLSearchParams({ filter })}`,
    (value) => {
      const rows = columnarRows(value).map((row) => {
        const result = association({
          chrom: row.chr ?? row.chromosome,
          pos: cleanNumber(row.position, 1),
          ref: cleanOptionalText(row.ref),
          alt: cleanOptionalText(row.alt),
          pval: resolvePval(row.pvalue ?? row.pval, row.mlogp),
          mlogp: cleanNumber(row.mlogp, 0),
          ...finngenEstimates(row),
          af: cleanNumber(row.AF ?? row.af_alt ?? row.af, 0, 1),
          rsids: cleanListText(row.rsid ?? row.rsids),
          nearest_genes:
            cleanListText(row.nearest_genes) ?? cleanListText(row.gene_most_severe),
          num_samples: cleanNumber(row.n_sample ?? row.num_samples, 0),
          num_cases: cleanNumber(row.n_case ?? row.num_cases, 0),
          num_controls: cleanNumber(row.n_control ?? row.num_controls, 0),
        });
        if (outsideWindow(result, checked)) throw new InvalidPublicData();
        return result;
      });
      return deduplicateVariantRows(rows);
    },
    undefined,
    signal,
  );
}

type FinngenGenePayload = Readonly<{
  annotation: GeneLocusAnnotation | null;
  rows: PublicAssociation[];
}>;

async function loadGenePhenos(
  dataset: Dataset,
  symbol: string,
  signal?: AbortSignal,
): Promise<FinngenGenePayload> {
  return json(
    dataset,
    `/api/gene_phenos/${segment(symbol)}`,
    (value): FinngenGenePayload => {
      const root = record(value);
      let annotation: GeneLocusAnnotation | null = null;
      if (root.region !== undefined && root.region !== null) {
        const reg = record(root.region);
        const start = cleanNumber(reg.start, 1);
        const end = cleanNumber(reg.end, 1);
        const coords = association({ chrom: reg.chrom ?? reg.chr, pos: start });
        if (
          !coords.chrom ||
          coords.pos === null ||
          end === null ||
          !Number.isSafeInteger(end) ||
          end < coords.pos
        ) {
          throw new InvalidPublicData();
        }
        annotation = {
          gene_name: cleanOptionalText(reg.gene_name ?? reg.gene ?? reg.name) ?? symbol,
          gene_id: cleanOptionalText(reg.gene_id ?? reg.ensembl_id),
          chrom: coords.chrom,
          start_pos: coords.pos,
          end_pos: end,
        };
      }
      const rows = array(root.phenotypes).map((item) => {
        const entry = record(item);
        const assoc =
          entry.assoc !== undefined && entry.assoc !== null ? record(entry.assoc) : entry;
        const pheno =
          entry.pheno !== undefined && entry.pheno !== null ? record(entry.pheno) : null;
        const rawCode =
          assoc.phenocode ?? assoc["#pheno"] ?? pheno?.phenocode ?? entry.phenocode;
        const phenocode = typeof rawCode === "string" ? rawCode.trim() : rawCode;
        return association(
          {
            phenocode,
            phenostring: cleanOptionalText(
              assoc.phenostring ?? pheno?.phenostring ?? entry.phenostring,
            ),
            category: cleanOptionalText(assoc.category ?? pheno?.category ?? entry.category),
            chrom: assoc.chrom ?? assoc.chr,
            pos: cleanNumber(assoc.pos ?? assoc.position, 1),
            ref: cleanOptionalText(assoc.ref),
            alt: cleanOptionalText(assoc.alt),
            rsids: cleanListText(assoc.rsids ?? assoc.rsid),
            nearest_genes:
              cleanListText(assoc.nearest_genes) ?? cleanListText(assoc.gene_most_severe),
            pval: resolvePval(assoc.pval ?? assoc.pvalue, assoc.mlogp),
            mlogp: cleanNumber(assoc.mlogp, 0),
            ...finngenEstimates(assoc),
            af: cleanNumber(assoc.af_alt ?? assoc.af ?? assoc.AF, 0, 1),
            num_cases: cleanNumber(assoc.n_case ?? assoc.num_cases ?? pheno?.num_cases, 0),
            num_controls: cleanNumber(
              assoc.n_control ?? assoc.num_controls ?? pheno?.num_controls,
              0,
            ),
            num_samples: cleanNumber(
              assoc.n_sample ?? assoc.num_samples ?? pheno?.num_samples,
              0,
            ),
          },
          true,
        );
      });
      return { annotation, rows };
    },
    FINNGEN_TIMEOUT_MS,
    signal,
  );
}

export async function gene(
  dataset: Dataset,
  symbol: string,
  signal?: AbortSignal,
): Promise<PublicAssociation[]> {
  return (await loadGenePhenos(dataset, symbol, signal)).rows;
}

export async function geneAnnotation(
  dataset: Dataset,
  symbol: string,
  signal?: AbortSignal,
): Promise<GeneLocusAnnotation | null> {
  try {
    return (await loadGenePhenos(dataset, symbol, signal)).annotation;
  } catch (error) {
    if (error instanceof PublicSourceError && error.reason === "not_found") return null;
    throw error;
  }
}

/** FinnGen's `/api/autocomplete` rows for a query `publicSearchRoute` has already routed; a 404 is no suggestions. */
export async function autocompleteSuggestions(
  dataset: Dataset,
  routedQuery: string,
  signal?: AbortSignal,
): Promise<PublicSuggestion[]> {
  let rawRows: Record<string, unknown>[];
  try {
    rawRows = await json(
      dataset,
      `/api/autocomplete?${new URLSearchParams({ query: routedQuery })}`,
      (source) => array(source).map(record),
      undefined,
      signal,
    );
  } catch (error) {
    if (error instanceof PublicSourceError && error.reason === "not_found") return [];
    throw error;
  }

  const seen = new Set<string>();
  return rawRows.flatMap((row): PublicSuggestion[] => {
    const display = typeof row.display === "string" ? row.display.trim() : "";
    let kind: "gene" | "pheno" | "variant";
    let id: string;
    let label: string;
    if (typeof row.gene === "string" && row.gene.trim().length > 0) {
      kind = "gene";
      id = row.gene.trim();
      label = display || id;
    } else if (typeof row.pheno === "string" && row.pheno.trim().length > 0) {
      kind = "pheno";
      id = row.pheno.trim();
      label = display || id;
    } else if (typeof row.variant === "string" && row.variant.trim().length > 0) {
      const parsed = parseDecodedVariantId(row.variant);
      if (!parsed || !parsed.ref || !parsed.alt) return [];
      kind = "variant";
      id = canonicalVariantId(parsed);
      label = formatFinngenVariantLabel(display, id);
    } else {
      return [];
    }
    try {
      segment(id);
    } catch {
      return [];
    }
    const href = datasetHref(dataset, kind, id);
    if (seen.has(href)) return [];
    seen.add(href);
    return [{ type: kind === "pheno" ? "trait" : kind, value: id, label, href }];
  });
}
