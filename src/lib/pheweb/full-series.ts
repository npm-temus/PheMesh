import "server-only";

import { open, stat } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import type { Stats } from "node:fs";
import path from "node:path";
import type { Dataset } from "@/lib/datasets";
import { getLocalDataset } from "./local-dataset";
import { phenocodeFor } from "./catalog";
import { getPhewebPaths, seriesFiles } from "./paths";
import { localSourceIdentity } from "./local-release";
import { getDatasetProvenance, scientificDigest, type DatasetProvenance } from "./provenance";

export type FullSeriesManifest = DatasetProvenance & Readonly<{
  schemaVersion: "pheweb-full-series-v1";
  seriesId: string;
  datasetName: string;
  identityStatus: string;
  genomeBuild: string;
  trait: string;
  ancestry: string;
  phenocode: string;
  source: string;
  format: "bgzf_tsv";
  scope: "complete_supplied_series";
  bytes: number;
  sha256: string | null;
  consistency: "manifest_backed" | "live_file";
  note: string;
}>;

export class SeriesChangedError extends Error {
  readonly code = "source_changed";
}

const sameFile = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;

export type OpenSeries = Readonly<{
  handle: FileHandle;
  manifest: FullSeriesManifest;
  assertUnchanged: () => Promise<void>;
}>;

/** The file handle, checksum/fingerprint and manifest must refer to one version. */
export async function openFullSeries(trait: string, ancestry: string, dataset: Dataset = getLocalDataset()): Promise<OpenSeries | null> {
  if (dataset.source !== "local" || !dataset.genomeBuild) return null;
  const phenocode = phenocodeFor(trait, ancestry);
  if (!phenocode) return null;
  const paths = getPhewebPaths();
  const file = seriesFiles(phenocode).data;
  const handle = await open(file, "r");
  try {
    const initial = await handle.stat();
    if (!initial.isFile()) throw new TypeError("The source series must be a regular file");
    const identity = localSourceIdentity(paths, file);
    if (!sameFile(initial, await stat(file))) throw new SeriesChangedError("The source series changed while opening");
    const provenance = getDatasetProvenance(dataset);
    const source = path.relative(paths.root, file).split(path.sep).join("/");
    const seriesId = `series-v1-${scientificDigest({ ...provenance, trait, ancestry, phenocode, source, identity, size: initial.size, ...(identity.identityKind === "live_file" ? { dev: initial.dev, ino: initial.ino, mtimeMs: initial.mtimeMs, ctimeMs: initial.ctimeMs } : {}) })}`;
    const manifest: FullSeriesManifest = {
      ...provenance,
      schemaVersion: "pheweb-full-series-v1",
      seriesId,
      datasetName: dataset.name,
      identityStatus: dataset.identityStatus ?? "unverified",
      genomeBuild: dataset.genomeBuild,
      trait, ancestry, phenocode, source,
      format: "bgzf_tsv",
      scope: "complete_supplied_series",
      bytes: initial.size,
      sha256: identity.identityKind === "content" ? identity.contentDigest : null,
      consistency: identity.identityKind === "content" ? "manifest_backed" : "live_file",
      note: "The complete generated PheWeb association file, with its source header and supplied fields. This is distinct from retained plot rows and from the original GWAS analysis output. Live-file fingerprints are not byte checksums; historical replay is not guaranteed.",
    };
    return {
      handle,
      manifest,
      assertUnchanged: async () => {
        if (!sameFile(initial, await handle.stat())) throw new SeriesChangedError("The opened source series was modified during download");
      },
    };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function fullSeriesDownloadLinks(trait: string, ancestry: string): Promise<{ data: string; manifest: string; seriesId: string } | null> {
  const opened = await openFullSeries(trait, ancestry);
  if (!opened) return null;
  try {
    const query = new URLSearchParams({ trait, ancestry, file: opened.manifest.seriesId });
    const base = `/api/visualizations/series/export?${query}`;
    return { data: `${base}&format=gz`, manifest: `${base}&format=json`, seriesId: opened.manifest.seriesId };
  } finally {
    await opened.handle.close();
  }
}
