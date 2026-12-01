import "server-only";
import type { GenomeBuild } from "@/lib/genomics/genome-build";

import { parseLocusQuery } from "@/lib/genomics/locus-query";
import type { Suggestion, SuggestionKind } from "@/lib/search-kinds";
import { traitHaystack, wordMatcher } from "@/lib/search-text";

import { getCatalog } from "./catalog";
import { geneNamesWithPrefix, resolveGene } from "./genes";
import { domainSuggestions, locusSuggestions } from "./href-suggestions";
import { rsidsWithPrefix, variantIdFromCpra, variantIdsForRsid } from "./sqlite";

/**
 * Search suggestions across phenotypes, domains, genes, variants and loci.
 *
 * A **domain** is a phenotype's category (Anthropometry, Clinical Chemistry) and a row
 * for one opens the phenotype list filtered to it. A **locus** is a position or window
 * typed as `chr15:48.0-48.3 Mb` (see `parseLocusQuery`), optionally with words around
 * it, and its rows open regional plots; such a query is not also a gene, a phenotype or
 * an rsID, so it is answered by `locusSuggestions` alone. Both kinds carry their own
 * `href`; the rest are routed by the search box from `kind` and `value`.
 *
 * THE `variant` KIND answers an rsID (`cpras-rsids.sqlite3`, 3.8M rows, indexed on rsid)
 * and a full variant id, which needs no lookup: it is parsed, and the variant page
 * resolves or 404s it. Only rsID -> variant is indexed; the reverse would be a full scan,
 * so a bare position is a locus, not a variant.
 *
 * Ranking started as the SQL this replaced -- prefix matches first, then shortest value,
 * then lexicographic -- and has two deliberate additions: an EXACT name outranks a prefix
 * (`bmi` is the BMI phenotype before it is the gene BMI1; a phenotype's `value` is its
 * internal id, so only its label can match), and a tie between kinds goes domain, phenotype,
 * gene, variant instead of to whichever value happens to be shorter.
 *
 * `kind` is filtered BEFORE the limit, never after -- filtering afterwards applies the
 * limit to the unfiltered set, so a scoped search can come back empty while matches exist
 * just past the cut.
 */

/** Two characters, matching the client's own floor and the retired SQL's. */
const MIN_QUERY_LENGTH = 2;

const KIND_TIER: Record<SuggestionKind, number> = { domain: 0, trait: 1, gene: 2, variant: 3, locus: 4 };

/** How well a suggestion answers the query: an exact name, then a prefix of its id, then a prefix of its label. */
function score(needle: string, s: Suggestion): number {
  const value = s.value.toLowerCase();
  const label = s.label.toLowerCase();
  return Number(value === needle || label === needle) * 4 +
    Number(value.startsWith(needle)) * 2 +
    Number(label.startsWith(needle));
}

/**
 * Best first. Each score is worked out once, not twice per comparison: a query that names a
 * domain pulls every phenotype in it into the pool, and the whole pool is sorted before the cut.
 */
function ranked(needle: string, pool: Suggestion[]): Suggestion[] {
  return pool
    .map((suggestion) => ({ suggestion, score: score(needle, suggestion) }))
    .sort((a, b) =>
      b.score - a.score ||
      KIND_TIER[a.suggestion.kind] - KIND_TIER[b.suggestion.kind] ||
      a.suggestion.value.length - b.suggestion.value.length ||
      a.suggestion.value.localeCompare(b.suggestion.value))
    .map(({ suggestion }) => suggestion);
}

/** Every word of the query in the phenotype's name, id or domain: `anthropometry height` is Body Height. */
function traitSuggestions(query: string): Suggestion[] {
  const matches = wordMatcher(query, traitHaystack);
  const out: Suggestion[] = [];
  for (const trait of getCatalog().traits) {
    if (!matches(trait)) continue;
    out.push({
      kind: "trait",
      value: trait.trait,
      label: trait.traitLabel,
      extra: trait.category,
    });
  }
  return out;
}

function geneSuggestions(query: string, limit: number): Suggestion[] {
  const out: Suggestion[] = [];
  for (const gene of geneNamesWithPrefix(query, limit * 2)) {
    out.push({ kind: "gene", value: gene.name, label: gene.name, extra: `chr${gene.chrom}` });
  }
  // An alias the reader typed resolves to its canonical symbol, which a prefix
  // scan over canonical names alone would never surface.
  const alias = resolveGene(query);
  if (alias?.resolvedFrom && !out.some((s) => s.value === alias.gene.name)) {
    out.push({
      kind: "gene",
      value: alias.gene.name,
      label: alias.gene.name,
      extra: `alias of ${alias.resolvedFrom}`,
    });
  }
  return out;
}

/**
 * A full variant id, or an rsID -> variant.
 *
 * A full id (`1-12345-A-G`, `chr1:12345:A:G`, `1_12345_A_G`, any separator the variant
 * page takes) is not looked up here: the page does that, and the id costs nothing to parse.
 */
function variantSuggestions(raw: string, limit: number): Suggestion[] {
  const id = variantIdFromCpra(raw);
  if (id !== null) return [{ kind: "variant", value: id, label: id, extra: null }];
  if (!/^rs\d*$/i.test(raw)) return [];
  const rsid = raw.toLowerCase();
  const exact = variantIdsForRsid(rsid);
  const out: Suggestion[] = exact.map((variantId) => ({
    kind: "variant" as const, value: variantId, label: rsid, extra: variantId,
  }));
  for (const hit of rsidsWithPrefix(rsid, limit)) {
    if (out.some((s) => s.value === hit.variantId)) continue;
    out.push({ kind: "variant", value: hit.variantId, label: hit.rsid, extra: hit.variantId });
  }
  return out;
}

export function searchAutocomplete(
  q: string,
  limit: number,
  kind: SuggestionKind | undefined,
  build: GenomeBuild,
): Suggestion[] {
  const raw = q.trim();
  if (raw.length < MIN_QUERY_LENGTH) return [];
  const needle = raw.toLowerCase();
  const capped = Number.isFinite(limit) ? Math.max(1, Math.min(25, Math.trunc(limit))) : 10;
  const wants = (k: SuggestionKind) => kind === undefined || kind === k;

  if (wants("locus")) {
    const locus = parseLocusQuery(raw, build);
    if (locus) return locusSuggestions(getCatalog(), locus, capped, build);
    if (kind === "locus") return [];
  }

  const pools: Suggestion[] = [];
  if (wants("domain")) pools.push(...domainSuggestions(getCatalog(), raw));
  if (wants("trait")) pools.push(...traitSuggestions(raw));
  if (wants("gene")) pools.push(...geneSuggestions(raw, capped));
  if (wants("variant")) pools.push(...variantSuggestions(raw, capped));

  return ranked(needle, pools).slice(0, capped);
}
