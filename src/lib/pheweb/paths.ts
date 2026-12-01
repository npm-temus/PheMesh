import "server-only";

import fs from "node:fs";
import path from "node:path";
import { resolveLocalRelease } from "./local-release";

/**
 * Resolves the mounted PheWeb output tree read directly in place without an
 * ETL or external database build step.
 *
 * Without an immutable publication manifest, the release's operational identity
 * is explicitly a live file fingerprint rather than a whole-tree checksum.
 *
 * `PHEWEB_DATA_DIR` names the root directory that CONTAINS `release/` (or a
 * legacy upstream `generated-by-pheweb/` directory), not the subdirectory
 * itself, because `pheno-list.json`, `dataset.json`, `ancestries.json`, and
 * `config.py` are siblings of it.
 */
const DEFAULT_DATA_DIR = "./data";

/** Canonical subtree holding indexed release artifacts (tabix tables, SQLite indexes, summaries). */
export const RELEASE_DIR_NAME = "release";

/** Legacy upstream `statgen/pheweb` output directory, detected automatically as a fallback. */
export const LEGACY_GENERATED_DIR_NAME = "generated-by-pheweb";

/**
 * Error code matched by page classifiers and `isNoValidRelease` to distinguish
 * an unconfigured or unmounted data directory from an unexpected server fault.
 */
export const NO_VALID_RELEASE = "NO_VALID_RELEASE";

export class NoValidReleaseError extends Error {
  readonly code = NO_VALID_RELEASE;
  constructor(message: string) {
    super(message);
    this.name = "NoValidReleaseError";
  }
}

/**
 * Whether `error` is the "no data configured" failure, for a classifier that must
 * tell it from a real fault. By `code`, not `instanceof`: Next can evaluate this
 * module in more than one bundle (see `PINNED` below), so an error thrown in one
 * graph is not an instance of the class in another, and a test throws a plain
 * Error that carries only the code.
 */
export function isNoValidRelease(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === NO_VALID_RELEASE;
}

export interface PhewebPaths {
  /** Root containing `pheno-list.json` and `release/` (or legacy `generated-by-pheweb/`). */
  readonly root: string;
  /** `<root>/release` (or legacy `<root>/generated-by-pheweb`). */
  readonly generated: string;
  readonly phenoList: string;
  /** Optional: how to present the release's strata. May not exist. */
  readonly ancestries: string;
  readonly phenotypes: string;
  readonly topHits: string;
  readonly matrix: string;
  readonly matrixIndex: string;
  readonly bestPhenosByGene: string;
  readonly cprasRsids: string;
  readonly geneAliases: string;
  readonly genesBed: string;
}

/**
 * Built once per process and memoised on a global symbol.
 *
 * A module-level `let` is not enough: Next can evaluate the same module in more
 * than one bundle (route handler vs. server component graphs), and we want one
 * resolution -- and therefore one "is the tree readable" verdict -- per process.
 */
// `.v2`: paths gained `ancestries`. Hot reload keeps globals from the previous
// module, so its old paths object must not be reused without that field.
const PINNED = Symbol.for("pheweb.data-paths.v2");

type PinnedGlobal = typeof globalThis & { [PINNED]?: PhewebPaths };

/**
 * Resolve without touching the filesystem beyond the existence probes below.
 *
 * Path building deliberately concatenates rather than calling
 * `path.join(process.cwd(), ...)`: @vercel/nft cannot statically resolve a
 * cwd-built path, and when it fails it falls back to tracing the entire tree
 * under it into every route bundle. `data/` is 3.5 GB.
 */
function isDirectoryPresent(directory: string): boolean {
  const stat = statIfPresent(directory);
  return stat !== null && stat.isDirectory();
}

function resolveArtifactsDir(absoluteRoot: string): string {
  const canonical = `${absoluteRoot}${path.sep}${RELEASE_DIR_NAME}`;
  if (isDirectoryPresent(canonical)) return canonical;
  const legacy = `${absoluteRoot}${path.sep}${LEGACY_GENERATED_DIR_NAME}`;
  if (isDirectoryPresent(legacy)) return legacy;
  return canonical;
}

function buildPaths(root: string): PhewebPaths {
  const trimmed = root.replace(/[/\\]+$/, "");
  const absoluteRoot = path.isAbsolute(trimmed)
    ? trimmed
    : `${process.cwd()}${path.sep}${trimmed}`;
  const generated = resolveArtifactsDir(absoluteRoot);
  const join = (...parts: string[]) => [generated, ...parts].join(path.sep);
  return {
    root: absoluteRoot,
    generated,
    phenoList: `${absoluteRoot}${path.sep}pheno-list.json`,
    ancestries: `${absoluteRoot}${path.sep}ancestries.json`,
    phenotypes: join("phenotypes.json"),
    topHits: join("top_hits.json"),
    matrix: join("matrix.tsv.gz"),
    matrixIndex: join("matrix.tsv.gz.tbi"),
    bestPhenosByGene: join("best-phenos-by-gene.sqlite3"),
    cprasRsids: join("sites", "cpras-rsids.sqlite3"),
    geneAliases: join("resources", "gene_aliases-v37.sqlite3"),
    genesBed: join("resources", "genes-v37-hg38.bed"),
  };
}

/** The files without which no page can render anything truthful. */
function assertReadable(paths: PhewebPaths): void {
  const required: ReadonlyArray<readonly [string, string]> = [
    [paths.phenoList, "pheno-list.json"],
    [paths.phenotypes, "phenotypes.json"],
    [paths.topHits, "top_hits.json"],
    [paths.matrix, "matrix.tsv.gz"],
    [paths.matrixIndex, "matrix.tsv.gz.tbi"],
  ];
  for (const [file, label] of required) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(/* turbopackIgnore: true */ file);
    } catch {
      throw new NoValidReleaseError(
        `PheWeb data is not readable: ${label} is missing under ${paths.root}. ` +
          `Set PHEWEB_DATA_DIR to a directory containing pheno-list.json and ${RELEASE_DIR_NAME}/ (or legacy ${LEGACY_GENERATED_DIR_NAME}/).`,
      );
    }
    if (!stat.isFile()) {
      throw new NoValidReleaseError(`PheWeb data is not readable: ${label} is not a regular file.`);
    }
  }
}

/**
 * Lightweight, non-pinning probe of whether a readable local PheWeb release
 * tree is mounted at `PHEWEB_DATA_DIR` (or `./data`). Checks the same
 * required release files as `getPhewebPaths()` without parsing the catalog
 * or pinning `globalThis` state.
 */
export function hasLocalRelease(): boolean {
  const configured = process.env.PHEWEB_DATA_DIR?.trim();
  const paths = buildPaths(configured && configured.length > 0 ? configured : DEFAULT_DATA_DIR);
  try {
    assertReadable(paths);
    return true;
  } catch (error) {
    if (isNoValidRelease(error)) return false;
    throw error;
  }
}

/**
 * Returns the resolved PheWeb tree or throws `NoValidReleaseError` (`code: "NO_VALID_RELEASE"`).
 *
 * Throwing rather than returning null prevents callers from silently rendering
 * an empty catalog as though the mounted cohort had no phenotypes.
 */
export function getPhewebPaths(): PhewebPaths {
  const scope = globalThis as PinnedGlobal;
  const pinned = scope[PINNED];
  if (pinned) return pinned;

  const configured = process.env.PHEWEB_DATA_DIR?.trim();
  const paths = buildPaths(configured && configured.length > 0 ? configured : DEFAULT_DATA_DIR);
  assertReadable(paths);
  scope[PINNED] = paths;
  return paths;
}

/** Per-series association file plus its tabix index. Both must exist to serve a series. */
export function seriesFiles(phenocode: string): { data: string; index: string } {
  if (!/^[A-Za-z0-9_.-]+$/.test(phenocode)) {
    throw new TypeError(`Unsafe phenocode for a filesystem path: ${JSON.stringify(phenocode)}`);
  }
  const { generated } = getPhewebPaths();
  const data = [generated, "pheno_gz", `${phenocode}.gz`].join(path.sep);
  return { data, index: `${data}.tbi` };
}

/**
 * Both halves of a series, checked before a reader touches them.
 *
 * A missing `.tbi` is the failure worth catching here: tabix does not report it
 * as "no index", it reports it as a parse error from somewhere deep inside the
 * BGZF reader, several frames away from the phenocode that caused it. Callers
 * map this to the `release_object_missing` capability code instead.
 */
export function assertSeriesReadable(phenocode: string): { data: string; index: string } {
  const files = seriesFiles(phenocode);
  for (const [file, label] of [[files.data, "association file"], [files.index, "tabix index"]] as const) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(file);
    } catch {
      throw new NoValidReleaseError(`Series ${phenocode} is missing its ${label}.`);
    }
    if (!stat.isFile()) {
      throw new NoValidReleaseError(`Series ${phenocode}'s ${label} is not a regular file.`);
    }
  }
  return files;
}

/** PheWeb's own precomputed Manhattan and QQ JSON for a series. */
export function precomputedPlotFiles(phenocode: string): { manhattan: string; qq: string } {
  if (!/^[A-Za-z0-9_.-]+$/.test(phenocode)) {
    throw new TypeError(`Unsafe phenocode for a filesystem path: ${JSON.stringify(phenocode)}`);
  }
  const { generated } = getPhewebPaths();
  return {
    manhattan: [generated, "manhattan", `${phenocode}.json`].join(path.sep),
    qq: [generated, "qq", `${phenocode}.json`].join(path.sep),
  };
}

/**
 * A publication identity, or an honestly labelled bounded live fingerprint.
 * Scientific result snapshots additionally cover each query's supplied data;
 * this token alone cannot prove that every per-series association is unchanged.
 */
export function releaseStamp(): string {
  return localReleaseIdentity().releaseId;
}

export function localReleaseIdentity(): { releaseId: string; releaseKind: "manifest" | "live_fingerprint" } {
  return resolveLocalRelease(getPhewebPaths());
}

/**
 * Whether `ancestries.json` has moved: the third input of the catalog, after
 * phenotype declarations and summaries. Kept separate from expensive scan keys.
 *
 * Deliberately NOT part of `releaseStamp`. That id keys the persistent scan
 * caches and stamps exports, and nothing in a scan or an export depends on how a
 * stratum is labelled or coloured: folding the file in would throw away every
 * cached scan the first time someone corrected a label. It does change what the
 * catalog says (labels, the pooled flag, the order strata tie-break in), so the
 * catalog compares this too before calling itself current.
 *
 * `"none"` when the file is absent, which is the normal zero-config state.
 */
export function ancestriesStamp(): string {
  const stat = statIfPresent(getPhewebPaths().ancestries);
  return stat === null ? "none" : `ancestries-${stat.size.toString(36)}-${Math.trunc(stat.mtimeMs).toString(36)}`;
}

/**
 * `fs.statSync` that answers null for a file that is not there.
 *
 * A function of its parameter on purpose, like `readJson` in the catalog: a
 * `fs.statSync(paths.something)` written inline is a path the bundler can partly
 * resolve (the root is built from `process.cwd()`), and what it cannot resolve it
 * traces as a wildcard, which pulls the whole project, `data/` included, into the
 * server bundle. `next build` reports that as "Dynamic filesystem access causes
 * tracing of the whole project".
 */
function statIfPresent(file: string): fs.Stats | null {
  try {
    return fs.statSync(/* turbopackIgnore: true */ file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
