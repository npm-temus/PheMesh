import "server-only";

import { CHROM_ORDER } from "@/lib/constants";
import type { AncestryInfo } from "@/lib/ancestry";
import { datasetHref, type Dataset } from "@/lib/datasets";
import { wordMatcher } from "@/lib/search-text";
import { canonicalVariantId, parseDecodedVariantId } from "@/lib/variants";
import {
  array,
  association,
  associations,
  InvalidPublicData,
  isRequestedVariant,
  manhattan,
  parsePublicQqSummary,
  PUBLIC_COHORT,
  record,
  outsideWindow,
  regionalAssociations,
  type PublicAssociation,
  type PublicQqSummary,
  type PublicRegion,
} from "./public-model";

import { checkedPublicRegion, json, read, segment, PublicSourceError } from "./public-http";
import * as finngen from "./finngen-source";
import * as gwasSsfTabix from "./gwas-ssf-tabix-source";
import * as pheweb2 from "./pheweb2-source";
import * as remoteTabix from "./remote-tabix-source";

export async function publicPhenotypes(dataset: Dataset, signal?: AbortSignal) {
  switch (dataset.publicApi) {
    case "pheweb2":
      return pheweb2.phenotypes(dataset, signal);
    case "finngen":
      return finngen.phenotypes(dataset, signal);
    case "remote_tabix":
      return dataset.remoteTabixFormat === "gwas_ssf"
        ? gwasSsfTabix.phenotypes(dataset, signal)
        : remoteTabix.phenotypes(dataset, signal);
    default:
      return json(dataset, "/api/phenotypes.json", associations, undefined, signal);
  }
}

export async function publicTopHits(dataset: Dataset, signal?: AbortSignal) {
  switch (dataset.publicApi) {
    case "pheweb2":
      return pheweb2.topHits(dataset, signal);
    case "finngen":
      return finngen.topHits();
    case "remote_tabix":
      return dataset.remoteTabixFormat === "gwas_ssf"
        ? gwasSsfTabix.topHits()
        : remoteTabix.topHits();
    default:
      return json(dataset, "/api/top_hits.json", associations, undefined, signal);
  }
}

export async function publicManhattan(dataset: Dataset, phenocode: string, stratification?: string, signal?: AbortSignal) {
  switch (dataset.publicApi) {
    case "pheweb2":
      return pheweb2.manhattanPlot(dataset, phenocode, stratification, signal);
    case "finngen":
      return finngen.manhattanPlot(dataset, phenocode, signal);
    case "remote_tabix":
      throw new PublicSourceError("not_found", "Remote Cloud Tabix datasets serve targeted variant and regional windows rather than full-genome Manhattan payloads.");
    default:
      return json(
        dataset,
        `/api/manhattan/pheno/${segment(phenocode)}.json`,
        manhattan,
        undefined,
        signal,
      );
  }
}

export async function publicQqSummary(dataset: Dataset, phenocode: string, stratification?: string, signal?: AbortSignal): Promise<PublicQqSummary> {
  switch (dataset.publicApi) {
    case "pheweb2":
      return pheweb2.qqSummary(dataset, phenocode, stratification, signal);
    case "finngen":
      return finngen.qqSummary(dataset, phenocode, signal);
    case "remote_tabix":
      throw new PublicSourceError("not_found", "Remote Cloud Tabix datasets do not expose precomputed QQ summaries.");
    default:
      return json(dataset, `/api/qq/pheno/${segment(phenocode)}.json`, parsePublicQqSummary, undefined, signal);
  }
}

export async function publicVariant(dataset: Dataset, id: string, stratification?: string, signal?: AbortSignal) {
  switch (dataset.publicApi) {
    case "pheweb2":
      return pheweb2.variant(dataset, id, stratification, signal);
    case "finngen":
      return finngen.variant(dataset, id, signal);
    case "remote_tabix":
      return dataset.remoteTabixFormat === "gwas_ssf"
        ? gwasSsfTabix.variant(dataset, id, signal)
        : remoteTabix.variant(dataset, id, signal);
    default:
      return json(dataset, `/api/variant/${segment(id)}`, (source) => {
        if (source === null)
          throw new PublicSourceError(
            "not_found",
            "This variant was not found in this dataset.",
          );
        const identity = association(source);
        if (!isRequestedVariant(identity, id)) throw new InvalidPublicData();
        return { identity, rows: associations(record(source).phenos) };
      }, undefined, signal);
  }
}

export async function publicRegion(
  dataset: Dataset,
  phenocode: string,
  region: PublicRegion,
  stratification?: string,
  signal?: AbortSignal,
) {
  switch (dataset.publicApi) {
    case "pheweb2":
      return pheweb2.region(dataset, phenocode, region, stratification, signal);
    case "finngen":
      return finngen.region(dataset, phenocode, region, signal);
    case "remote_tabix":
      return dataset.remoteTabixFormat === "gwas_ssf"
        ? gwasSsfTabix.region(dataset, phenocode, region, signal)
        : remoteTabix.region(dataset, phenocode, region, signal);
    default: {
      const checked = checkedPublicRegion(region);
      const filter = `chromosome in '${checked.chrom}' and position ge ${checked.start} and position le ${checked.end}`;
      return json(
        dataset,
        `/api/region/${segment(phenocode)}/lz-results/?${new URLSearchParams({ filter })}`,
        (value) => {
          const data = regionalAssociations(value);
          if (data.some((row) => outsideWindow(row, checked))) throw new InvalidPublicData();
          return data;
        },
        undefined,
        signal,
      );
    }
  }
}

/** The PheWeb 1 gene endpoint has no JSON API; read only its JSON assignment, never execute HTML. */
export async function publicGene(dataset: Dataset, symbol: string, signal?: AbortSignal) {
  switch (dataset.publicApi) {
    case "pheweb2":
      return pheweb2.gene(dataset, symbol, signal);
    case "finngen":
      return finngen.gene(dataset, symbol, signal);
    case "remote_tabix":
      throw new PublicSourceError("not_found", "Remote Cloud Tabix datasets do not expose precomputed gene summaries.");
    default:
      return read(
        dataset,
        `/gene/${segment(symbol)}`,
        (html) => {
          const match =
            /^[ \t]*window\.significant_phenos\s*=\s*([^\r\n]+);[ \t]*$/m.exec(
              html,
            );
          if (!match)
            throw new PublicSourceError(
              "not_found",
              "No gene associations were found in this dataset.",
            );
          let data: unknown;
          try {
            data = JSON.parse(match[1]);
          } catch {
            throw new InvalidPublicData();
          }
          return array(data).map((value) => {
            const row = record(value),
              pheno = record(row.pheno);
            return association(
              { ...pheno, ...record(row.assoc), phenocode: pheno.phenocode },
              true,
            );
          });
        },
        true,
        undefined,
        signal,
      );
  }
}

export interface PublicSuggestion {
  type: "trait" | "gene" | "variant";
  /** The decoded identity the destination names. */
  value: string;
  label: string;
  href: string;
}

/** Translate only supported, same-dataset destinations to internal routes. */
export function publicSuggestionHref(
  dataset: Dataset,
  value: unknown,
): string | null {
  return publicSuggestionTarget(dataset, value)?.href ?? null;
}

function publicSuggestionTarget(
  dataset: Dataset,
  value: unknown,
): Omit<PublicSuggestion, "label"> | null {
  if (typeof value !== "string") return null;
  try {
    const base = new URL(dataset.url);
    const prefix = `${base.pathname.replace(/\/+$/, "")}/`;
    const url = new URL(value, new URL(prefix, base));
    if (
      url.origin !== base.origin ||
      url.search ||
      url.hash ||
      !url.pathname.startsWith(prefix)
    )
      return null;
    const parts = url.pathname
      .slice(prefix.length)
      .split("/")
      .map(decodeURIComponent);
    if (parts.length !== 2 || !["pheno", "gene", "variant"].includes(parts[0]))
      return null;
    segment(parts[1]);
    return { type: parts[0] === "pheno" ? "trait" : parts[0] as "gene" | "variant", value: parts[1], href: datasetHref(dataset, ...parts) };
  } catch {
    return null;
  }
}

/** As many catalog rows as a PheWeb 1 server's own autocomplete returns. */
const SEARCH_ROWS = 10;
const CHROMOSOMES = new Set<string>(CHROM_ORDER);
/** Phenotype codes in natural order (`2` before `10`), built once rather than per comparison. */
const CODE_COLLATOR = new Intl.Collator("en", { numeric: true });

export type PublicSearchRoute =
  | { kind: "variant"; id: string }
  | { kind: "catalog" }
  | { kind: "source"; query: string };

/**
 * How to ask a PheWeb 1 server, decided from the shape of the text.
 *
 * Its autocomplete tries variants first and reads a leading uppercase T, M, X, Y or a number
 * as a chromosome. That scan of the variant index is the slow part, and it also wins: `TNF`
 * took 5-7 s where `tnf` took 0.3 s, `250` took 5.5 s, and `XBP1` answered with chromosome-X
 * variants instead of the gene (measured against the live sources, 2026-11-11). So only text
 * that IS a coordinate is sent in a form the server can read as one:
 *
 *  - a full variant id needs no lookup at all, exactly as on the local dataset: the variant
 *    page resolves or 404s it;
 *  - `rs` + digits goes as an rsID. Case decides between an rsID and the gene RS1, and the
 *    servers only know lowercase rsIDs, so a long one is lowercased and a short one is left
 *    as typed;
 *  - a partial coordinate (`10:1147`) is uppercased, since `x:` is not a chromosome to them;
 *  - other text that starts with a digit (`250.2`) is a phenotype code, answered from the
 *    catalog this app already holds;
 *  - everything else is lowercased. Names and symbols match case-insensitively upstream.
 */
/** A position typed as `chromosome<separator>digits`, with or without alleles: it means a different site on each genome build. */
export function isCoordinateText(query: string): boolean {
  return /^(?:chr)?(?:[1-9]|1\d|2[0-2]|X|Y|MT?)[-_:/]\d/i.test(query.trim());
}

export function publicSearchRoute(query: string): PublicSearchRoute {
  const text = query.trim();
  const variant = parseDecodedVariantId(text);
  if (variant && variant.ref && variant.alt && CHROMOSOMES.has(variant.chrom))
    return { kind: "variant", id: canonicalVariantId(variant) };
  if (/^rs\d*$/i.test(text))
    return { kind: "source", query: /^rs\d{3,}$/i.test(text) ? text.toLowerCase() : text };
  if (isCoordinateText(text))
    return { kind: "source", query: text.replace(/^chr/i, "").toUpperCase() };
  if (/^\d/.test(text)) return { kind: "catalog" };
  return { kind: "source", query: text.toLowerCase() };
}

/** Phenotypes whose code or name holds every word of the query: an exact code, then a code prefix, then the rest. */
async function catalogSuggestions(dataset: Dataset, query: string, signal?: AbortSignal): Promise<PublicSuggestion[]> {
  const matches = wordMatcher<PublicAssociation>(query, (row) => `${row.label ?? ""} ${row.phenocode ?? ""}`);
  const found = new Map<string, PublicSuggestion>();
  for (const row of await publicPhenotypes(dataset, signal)) {
    const code = row.phenocode;
    if (!code || found.has(code) || !matches(row)) continue;
    try {
      segment(code);
    } catch {
      continue;
    }
    found.set(code, {
      type: "trait",
      value: code,
      label: row.label ? `${row.label} (${code})` : code,
      href: datasetHref(dataset, "pheno", code),
    });
  }
  const needle = query.trim().toLowerCase();
  const rank = (row: PublicSuggestion) => {
    const code = row.value.toLowerCase();
    return code === needle ? 0 : code.startsWith(needle) ? 1 : 2;
  };
  return [...found.values()]
    .sort((a, b) =>
      rank(a) - rank(b) ||
      a.value.length - b.value.length ||
      CODE_COLLATOR.compare(a.value, b.value))
    .slice(0, SEARCH_ROWS);
}

/** Normalize PheWeb 1 variant autocomplete labels (e.g. `rs7903146 (10:112998590-C-T)`)
 *  to match PheWeb 2 (`rs7903146 · 10:112998590:C:T`). */
function formatPublicVariantLabel(display: string, rawValue: string): string {
  const parsed = parseDecodedVariantId(rawValue);
  const canonical = parsed ? canonicalVariantId(parsed) : rawValue;
  const trimmed = display.trim();
  const paren = /\(([^)]*)\)\s*$/.exec(trimmed);
  const prefix = paren ? trimmed.slice(0, paren.index).trim() : trimmed;
  if (prefix && parseDecodedVariantId(prefix) === null) {
    return `${prefix} · ${canonical}`;
  }
  const inner = paren?.[1]?.trim() ?? "";
  if (inner && parseDecodedVariantId(inner) === null) {
    return `${inner} · ${canonical}`;
  }
  return canonical;
}

export async function publicSearch(
  dataset: Dataset,
  query: string,
  signal?: AbortSignal,
): Promise<PublicSuggestion[]> {
  if (query.length < 2 || query.length > 128) return [];
  switch (dataset.publicApi) {
    case "pheweb2":
      return pheweb2.search(dataset, query, signal);
    case "remote_tabix": {
      const route = publicSearchRoute(query);
      if (route.kind === "variant") {
        return [{ type: "variant", value: route.id, label: route.id, href: datasetHref(dataset, "variant", route.id) }];
      }
      return catalogSuggestions(dataset, query, signal);
    }
    default: {
      // FinnGen is a PheWeb 1 fork: asked the same way, from the same catalog; only its rows differ.
      const route = publicSearchRoute(query);
      if (route.kind === "variant")
        return [{ type: "variant", value: route.id, label: route.id, href: datasetHref(dataset, "variant", route.id) }];
      if (route.kind === "catalog") return catalogSuggestions(dataset, query, signal);
      if (dataset.publicApi === "finngen") return finngen.autocompleteSuggestions(dataset, route.query, signal);
      return json(
        dataset,
        `/api/autocomplete?${new URLSearchParams({ query: route.query })}`,
        (source) => {
          const seen = new Set<string>();
          return array(source).flatMap((value) => {
            const row = record(value);
            const target = publicSuggestionTarget(dataset, row.url);
            if (!target || typeof row.display !== "string") return [];
            if (seen.has(target.href)) return [];
            seen.add(target.href);
            const label =
              target.type === "variant"
                ? formatPublicVariantLabel(row.display, target.value)
                : row.display;
            return [{ ...target, label }];
          });
        },
        undefined,
        signal,
      );
    }
  }
}

/** A dataset's analysis groups. Only PheWeb 2 declares them, so only its groups carry the source's own code. */
export async function publicStrata(dataset: Dataset, signal?: AbortSignal): Promise<(AncestryInfo & { sourceCode?: string })[]> {
  switch (dataset.publicApi) {
    case "pheweb2":
      return signal ? pheweb2.strata(dataset, signal) : pheweb2.strata(dataset);
    default:
      return [{ id: PUBLIC_COHORT, label: dataset.cohortLabel ?? "Study cohort", color: "#584199", pooled: false }];
  }
}

export async function publicGeneAnnotation(dataset: Dataset, symbol: string, signal?: AbortSignal) {
  switch (dataset.publicApi) {
    case "pheweb2":
      return pheweb2.geneAnnotation(dataset, symbol, signal);
    case "finngen":
      return finngen.geneAnnotation(dataset, symbol, signal);
    default:
      return null;
  }
}
