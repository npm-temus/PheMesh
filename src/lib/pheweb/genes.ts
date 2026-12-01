import "server-only";

import fs from "node:fs";

import { getPhewebPaths } from "./paths";
import { canonicalGenesForAlias } from "./sqlite";

/**
 * The gene model, from `resources/genes-v37-hg38.bed`.
 *
 * 20,352 genes at 885 KB, so it is read once into memory rather than indexed.
 * Every gene name this drop uses resolves against it — verified: all 1,014
 * distinct `nearest_genes` values in `top_hits.json` and all 19,405 genes in
 * `best-phenos-by-gene.sqlite3` are present, with zero misses.
 *
 * This is a gene BODY model: chromosome, span, symbol, Ensembl id. It carries
 * NO exons, strand or transcripts, so it can back coordinate links and a
 * gene-span track but not a transcript track. The regional plot draws gene models
 * with exons and strand from the LocusZoom portal (`regional-page/portal.ts`) and
 * falls back to this list, names and spans only, when the portal is switched off
 * or cannot be reached.
 */

export interface GeneRecord {
  readonly name: string;
  readonly chrom: string;
  /** BED is 0-based half-open; converted to 1-based inclusive here. */
  readonly start: number;
  readonly end: number;
  readonly geneId: string | null;
}

const PINNED = Symbol.for("pheweb.genes");
type PinnedGlobal = typeof globalThis & {
  [PINNED]?: { byName: Map<string, GeneRecord>; byUpper: Map<string, GeneRecord> };
};

function index() {
  const scope = globalThis as PinnedGlobal;
  const pinned = scope[PINNED];
  if (pinned) return pinned;

  const byName = new Map<string, GeneRecord>();
  const byUpper = new Map<string, GeneRecord>();
  const text = fs.readFileSync(getPhewebPaths().genesBed, "utf8");
  for (const line of text.split("\n")) {
    if (line.length === 0 || line.startsWith("#")) continue;
    const f = line.split("\t");
    if (f.length < 4) continue;
    const start = Number(f[1]);
    const end = Number(f[2]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) continue;
    const record: GeneRecord = {
      name: f[3],
      chrom: f[0],
      // BED starts are 0-based; the app's positions are 1-based throughout.
      start: start + 1,
      end,
      geneId: f[4]?.trim() ? f[4].trim() : null,
    };
    byName.set(record.name, record);
    // Case-folded fallback only; the exact name always wins so a real symbol
    // is never shadowed by another gene's case variant.
    if (!byUpper.has(record.name.toUpperCase())) byUpper.set(record.name.toUpperCase(), record);
  }
  const built = { byName, byUpper };
  scope[PINNED] = built;
  return built;
}

/** Exact symbol lookup. */
export function geneByName(name: string): GeneRecord | null {
  return index().byName.get(name) ?? null;
}

/** Starts within ±500 kb by default, on the same chromosome, nearest first. */
export function getNearbyGenes(
  gene: Pick<GeneRecord, "name" | "chrom" | "start">,
  windowBp = 500_000,
  limit = 8,
): GeneRecord[] {
  return [...index().byName.values()]
    .filter((other) => other.name !== gene.name && other.chrom === gene.chrom && Math.abs(other.start - gene.start) <= windowBp)
    .sort((a, b) => Math.abs(a.start - gene.start) - Math.abs(b.start - gene.start) || a.name.localeCompare(b.name))
    .slice(0, Math.max(0, Math.trunc(limit)));
}

/**
 * Every gene whose body overlaps `chrom:start-end` (1-based, inclusive), by
 * position. A scan of the whole 20k-gene list, which is a millisecond: the list
 * is already in memory and a region request is rare next to a page view.
 */
export function genesInWindow(chrom: string, start: number, end: number): GeneRecord[] {
  const found: GeneRecord[] = [];
  for (const record of index().byName.values()) {
    if (record.chrom === chrom && record.start <= end && record.end >= start) found.push(record);
  }
  return found.sort((a, b) => a.start - b.start || a.name.localeCompare(b.name));
}

/** Gene records have already been converted from BED to 1-based inclusive. */
export function geneLengthBp(gene: Pick<GeneRecord, "start" | "end">): number {
  return gene.end - gene.start + 1;
}

export interface GeneResolution {
  readonly gene: GeneRecord;
  /** Set when the query was an alias rather than the canonical symbol. */
  readonly resolvedFrom: string | null;
  /** Other canonical genes the alias also names, when it is ambiguous. */
  readonly alternatives: readonly GeneRecord[];
}

/**
 * Resolve a user-supplied gene name: exact symbol, then case-insensitive, then
 * alias.
 *
 * `gene_aliases.canonicals_comma` is a COMMA-JOINED LIST — one alias can name
 * several canonical genes — so an ambiguous alias returns its first match plus
 * the alternatives rather than silently picking one and hiding the rest.
 */
export function resolveGene(query: string): GeneResolution | null {
  const trimmed = query.trim();
  if (trimmed.length === 0) return null;

  const exact = index().byName.get(trimmed);
  if (exact) return { gene: exact, resolvedFrom: null, alternatives: [] };

  const folded = index().byUpper.get(trimmed.toUpperCase());
  if (folded) return { gene: folded, resolvedFrom: null, alternatives: [] };

  const canonicals = canonicalGenesForAlias(trimmed)
    .map((name) => index().byName.get(name))
    .filter((record): record is GeneRecord => record !== undefined);
  if (canonicals.length === 0) return null;
  return { gene: canonicals[0], resolvedFrom: trimmed, alternatives: canonicals.slice(1) };
}

/** Symbols matching a prefix, for autocomplete. Exact prefix, case-insensitive. */
export function geneNamesWithPrefix(prefix: string, limit: number): GeneRecord[] {
  const needle = prefix.trim().toUpperCase();
  if (needle.length < 2) return [];
  const out: GeneRecord[] = [];
  for (const record of index().byName.values()) {
    if (!record.name.toUpperCase().startsWith(needle)) continue;
    out.push(record);
    if (out.length >= limit * 4) break;
  }
  // Shortest first, then alphabetical -- the same ranking the retired SQL used
  // (`length(value), value`), so autocomplete ordering does not change.
  out.sort((a, b) => a.name.length - b.name.length || a.name.localeCompare(b.name));
  return out.slice(0, limit);
}
