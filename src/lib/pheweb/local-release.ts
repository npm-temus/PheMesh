import "server-only";

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { PhewebPaths } from "./paths";

type FileIdentity = { size: number; mtimeMs: number; ctimeMs: number };
type ManifestEntry = { path: string; sha256: string; size: number; mtimeMs: number; ctimeMs: number };
type Manifest = { releaseId: string; entries: Map<string, ManifestEntry>; invalid: boolean };
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
const MAX_MANIFEST_FILES = 100_000;
const MANIFESTS_PIN = Symbol.for("pheweb.manifests");
type ManifestCache = Map<string, { stamp: string; manifest: Manifest | null }>;
function manifestCache(): ManifestCache {
  const scope = globalThis as typeof globalThis & { [MANIFESTS_PIN]?: ManifestCache };
  return (scope[MANIFESTS_PIN] ??= new Map());
}

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function fileIdentity(file: string): FileIdentity | null {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw new TypeError("A PheWeb data input must be a regular file");
    return { size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function safeRelative(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length < 2048 &&
    !path.isAbsolute(value) && !value.includes("\\") && !/[\u0000-\u001f\u007f]/u.test(value) &&
    value.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

/** Publication manifests describe an immutable mount; request paths only verify used files. */
function readManifest(paths: PhewebPaths): Manifest | null {
  const manifests = manifestCache();
  const file = `${paths.root}${path.sep}release-manifest.json`;
  const identity = fileIdentity(file);
  const stamp = JSON.stringify(identity);
  const cached = manifests.get(paths.root);
  if (cached?.stamp === stamp) return cached.manifest;
  let manifest: Manifest | null = null;
  if (identity && identity.size <= MAX_MANIFEST_BYTES) {
    try {
      const source = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8"));
      if (source.schemaVersion !== 1 || source.algorithm !== "sha256" || source.immutable !== true ||
        !Array.isArray(source.files) || source.files.length === 0 || source.files.length > MAX_MANIFEST_FILES) throw new TypeError("Invalid publication manifest");
      const entries = new Map<string, ManifestEntry>();
      for (const row of source.files) {
        if (!row || !safeRelative(row.path) || entries.has(row.path) || !/^[a-f0-9]{64}$/.test(row.sha256) ||
          !Number.isSafeInteger(row.size) || row.size < 0 || !Number.isFinite(row.mtimeMs) || row.mtimeMs < 0 ||
          !Number.isFinite(row.ctimeMs) || row.ctimeMs < 0) throw new TypeError("Invalid manifest file");
        entries.set(row.path, { path: row.path, sha256: row.sha256, size: row.size, mtimeMs: row.mtimeMs, ctimeMs: row.ctimeMs });
      }
      const rows = [...entries.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
      manifest = { releaseId: `pheweb-manifest-v1-${digest(rows.map(({ path: name, sha256 }) => [name, sha256]))}`, entries, invalid: false };
    } catch {
      // An optional malformed/stale manifest must not make an otherwise usable live mount disappear.
      manifest = null;
    }
  }
  // The application normally mounts one root; keep tests/reconfiguration bounded too.
  if (manifests.size >= 8) manifests.delete(manifests.keys().next().value!);
  manifests.set(paths.root, { stamp, manifest });
  return manifest;
}

function manifestEntry(paths: PhewebPaths, manifest: Manifest, file: string): ManifestEntry | null {
  const relative = path.relative(paths.root, file).split(path.sep).join("/");
  const entry = manifest.entries.get(relative);
  const identity = fileIdentity(file);
  if (!entry || !identity || entry.size !== identity.size || entry.mtimeMs !== identity.mtimeMs || entry.ctimeMs !== identity.ctimeMs) {
    manifest.invalid = true;
    return null;
  }
  return entry;
}

/** A bounded operational fingerprint, explicitly weaker than a content release. */
export function resolveLocalRelease(paths: PhewebPaths): { releaseId: string; releaseKind: "manifest" | "live_fingerprint" } {
  const inputs = [paths.phenoList, paths.phenotypes, paths.topHits, paths.matrix, paths.matrixIndex];
  const metadata = `${paths.root}${path.sep}dataset.json`;
  if (fileIdentity(metadata)) inputs.push(metadata);
  const manifest = readManifest(paths);
  if (manifest && !manifest.invalid) {
    for (const file of inputs) manifestEntry(paths, manifest, file);
    if (!manifest.invalid) return { releaseId: manifest.releaseId, releaseKind: "manifest" };
  }
  return {
    releaseId: `pheweb-live-v2-${digest(inputs.map((file) => [path.relative(paths.root, file), fileIdentity(file)]))}`,
    releaseKind: "live_fingerprint",
  };
}

/** File identities are query receipts, never a claim that stats are a byte checksum. */
export function localSourceIdentity(paths: PhewebPaths, file: string): { contentDigest: string; identityKind: "content" | "live_file" } {
  const manifest = readManifest(paths);
  const identity = fileIdentity(file);
  const relative = path.relative(paths.root, file).split(path.sep).join("/");
  // Missing optional inputs are evidence of absence, not a corrupt publication.
  if (!identity && !manifest?.entries.has(relative)) {
    return { contentDigest: digest(null), identityKind: "live_file" };
  }
  if (manifest && !manifest.invalid) {
    const entry = manifest.entries.get(relative);
    // Optional presentation files excluded from `releaseStamp` (e.g. ancestries.json)
    // must not poison an otherwise valid manifest when absent from it.
    if (!entry && (file === paths.ancestries || relative === "ancestries.json")) {
      return { contentDigest: digest(identity), identityKind: "live_file" };
    }
    if (entry && identity && entry.size === identity.size && entry.mtimeMs === identity.mtimeMs && entry.ctimeMs === identity.ctimeMs) {
      return { contentDigest: entry.sha256, identityKind: "content" };
    }
    manifest.invalid = true;
  }
  return { contentDigest: digest(identity), identityKind: "live_file" };
}
