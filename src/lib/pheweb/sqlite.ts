import "server-only";

import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { slugifyAncestry, type Ancestry } from "@/lib/ancestry";
import { canonicalVariantId, parseDecodedVariantId } from "@/lib/variants";

import { getPhewebPaths } from "./paths";
import { recordLocalFileReceipt } from "./provenance";
import { splitLabels } from "./series-columns";

/**
 * The three optional SQLite lookups PheWeb ships, opened lazily and
 * independently read-only with stat-fingerprint invalidation.
 *
 * `node:sqlite` is unflagged from Node 22.13; `.nvmrc` pins 22.23.2 and the
 * Dockerfile's base is `node:22`, so no flag and no native dependency is needed.
 * On an older 22.x this module throws `ERR_UNKNOWN_BUILTIN_MODULE` at import,
 * which is the correct failure -- it is a deployment mismatch, not a data
 * problem.
 *
 * These three files are what close the README's "Blocked on external data" gaps
 * for rsID search, gene-alias resolution, and the gene page.
 */

type Handle = InstanceType<typeof DatabaseSync>;
type DbSlot = "rsids" | "genes" | "aliases";
type PinnedEntry = { key: string; db: Handle };
type PinnedStore = Partial<Record<DbSlot, PinnedEntry>>;

const PINNED = Symbol.for("pheweb.sqlite");
type PinnedGlobal = typeof globalThis & {
  [PINNED]?: PinnedStore;
};

function pinnedStore(): PinnedStore {
  const scope = globalThis as PinnedGlobal;
  return (scope[PINNED] ??= {});
}

function closeSlot(slot: DbSlot): void {
  const scope = globalThis as PinnedGlobal;
  const map = scope[PINNED];
  if (!map) return;
  const prev = map[slot];
  delete map[slot];
  if (Object.keys(map).length === 0) Reflect.deleteProperty(scope, PINNED);
  try {
    prev?.db.close();
  } catch {
    /* ignore cleanup error */
  }
}

/** Close every pinned SQLite handle (used by tests and cleanup). */
export function closeSqliteHandles(): void {
  for (const slot of ["rsids", "genes", "aliases"] as const) closeSlot(slot);
}

function statIfPresent(file: string): fs.Stats | null {
  try {
    return fs.statSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function statFingerprint(file: string, stat: fs.Stats): string {
  return `${file}:${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

function openDatabase(slot: DbSlot, file: string): Handle | null {
  const stat = statIfPresent(file);
  if (stat === null) {
    closeSlot(slot);
    return null;
  }
  const key = statFingerprint(file, stat);
  const current = pinnedStore()[slot];
  if (current && current.key === key) return current.db;
  closeSlot(slot);
  let db: Handle | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    pinnedStore()[slot] = { key, db };
    return db;
  } catch (error) {
    try {
      db?.close();
    } catch {
      /* ignore cleanup error */
    }
    closeSlot(slot);
    throw error;
  }
}

function withDatabase<T>(slot: DbSlot, file: string, run: (db: Handle) => T): T | null {
  const db = openDatabase(slot, file);
  if (db === null) return null;
  try {
    return run(db);
  } catch (error) {
    closeSlot(slot);
    throw error;
  }
}

function missingDatabaseError(label: string): Error {
  return Object.assign(new Error(`PheWeb data is not readable: ${label} is missing.`), {
    code: "NO_VALID_RELEASE",
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validPval(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
}

/**
 * PheWeb keys variants as `chrom-pos-ref-alt`; this app's canonical id is
 * colon-delimited. `parseDecodedVariantId` already accepts `-` as a separator,
 * so the conversion is a parse and a re-render rather than a string split.
 */
export function variantIdFromCpra(cpra: string): string | null {
  const parsed = parseDecodedVariantId(cpra);
  return parsed ? canonicalVariantId(parsed) : null;
}

/**
 * rsID -> canonical variant id.
 *
 * `cpras_rsids` carries `CREATE INDEX rsid_idx ON cpras_rsids (rsid)`, so this
 * direction is an index seek (measured 4 ms). The REVERSE direction has no
 * index and would be a full scan of 3.8M rows, which is why nothing here offers
 * it -- a variant page that wanted its rsID reads it off the association row,
 * where PheWeb already put it.
 */
export function variantIdsForRsid(rsid: string): string[] {
  const file = getPhewebPaths().cprasRsids;
  const rows = withDatabase("rsids", file, (db) => {
    recordLocalFileReceipt(file);
    return db.prepare("SELECT cpra FROM cpras_rsids WHERE rsid = ?").all(rsid) as Array<{ cpra: string }>;
  });
  if (rows === null) return [];
  const ids: string[] = [];
  for (const row of rows) {
    const id = variantIdFromCpra(row.cpra);
    if (id !== null) ids.push(id);
  }
  return ids;
}

/** Prefix search over rsIDs, for autocomplete. Uses the same index. */
export function rsidsWithPrefix(prefix: string, limit: number): Array<{ rsid: string; variantId: string }> {
  const capped = Number.isFinite(limit) ? Math.trunc(limit) : 0;
  if (prefix.length < 2 || capped < 1) return [];
  const upper = `${prefix.slice(0, -1)}${String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)}`;
  const file = getPhewebPaths().cprasRsids;
  const rows = withDatabase("rsids", file, (db) => {
    recordLocalFileReceipt(file);
    return db
      .prepare("SELECT rsid, cpra FROM cpras_rsids WHERE rsid >= ? AND rsid < ? ORDER BY rsid LIMIT ?")
      .all(prefix, upper, capped) as Array<{ rsid: string; cpra: string }>;
  });
  if (rows === null) return [];
  const out: Array<{ rsid: string; variantId: string }> = [];
  for (const row of rows) {
    const variantId = variantIdFromCpra(row.cpra);
    if (variantId !== null) out.push({ rsid: row.rsid, variantId });
  }
  return out;
}

export interface GenePhenotype {
  readonly phenocode: string;
  readonly ancestry: Ancestry | null;
  readonly traitLabel: string | null;
  readonly category: string | null;
  readonly pval: number;
  readonly beta: number | null;
  readonly se: number | null;
  readonly af: number | null;
}

/**
 * Gene -> its best association per phenotype.
 *
 * Note this table is NOT threshold-filtered the way the retired mart was: it
 * holds all 19,405 genes including entries at p = 5e-3. Any surface that says
 * "genes with a hit below X" must filter, not count rows.
 */
export function phenotypesForGene(gene: string): GenePhenotype[] {
  const row = withDatabase("genes", getPhewebPaths().bestPhenosByGene, (db) =>
    db
      .prepare("SELECT json FROM best_phenos_for_each_gene WHERE gene = ?")
      .get(gene) as { json: string } | undefined,
  );
  if (row === null) throw missingDatabaseError("best-phenos-by-gene.sqlite3");
  if (!row) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.json);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((entry: unknown) => {
    if (!isRecord(entry)) return [];
    const phenocode = typeof entry.phenocode === "string" ? entry.phenocode : null;
    const pval = validPval(entry.pval);
    if (phenocode === null || pval === null) return [];
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    return [{
      phenocode,
      ancestry: slugifyAncestry(entry.ancestry),
      traitLabel: typeof entry.phenostring === "string" ? entry.phenostring : null,
      category: typeof entry.category === "string" ? entry.category : null,
      pval,
      beta: num(entry.beta),
      se: num(entry.sebeta),
      af: num(entry.af),
    }];
  });
}

/**
 * Resolve an alias to its canonical symbol(s).
 *
 * `canonicals_comma` is a COMMA-JOINED LIST: an alias can name more than one
 * canonical gene. Returning the list rather than the first lets the caller
 * disambiguate instead of silently picking one.
 */
export function canonicalGenesForAlias(alias: string): string[] {
  const row = withDatabase("aliases", getPhewebPaths().geneAliases, (db) =>
    db
      .prepare("SELECT canonicals_comma FROM gene_aliases WHERE alias = ?")
      .get(alias) as { canonicals_comma: string } | undefined,
  );
  if (row === null || !row || typeof row.canonicals_comma !== "string") return [];
  return splitLabels(row.canonicals_comma);
}
