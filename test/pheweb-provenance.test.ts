import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDataset } from "@/lib/datasets";
import { getPhewebPaths, localReleaseIdentity, releaseStamp } from "@/lib/pheweb/paths";
import { localSourceIdentity } from "@/lib/pheweb/local-release";
import { catalogIsStale, getCatalog } from "@/lib/pheweb/catalog";
import { withPublicDataset } from "@/lib/pheweb/dataset-context";
import { publicVariant } from "@/lib/pheweb/public-source";
import { clearPublicSourceCache, json } from "@/lib/pheweb/public-http";
import {
  buildResultSnapshot, currentSourceReceipts, getDatasetProvenance,
  recordSourceReceipt, scientificDigest, withProvenanceCapture,
  type SourceReceipt,
} from "@/lib/pheweb/provenance";

const dataset = getDataset("ukb-topmed")!;
const pathsCache = Symbol.for("pheweb.data-paths.v2");
const catalogCache = Symbol.for("pheweb.catalog.v4");
const directories: string[] = [];
const previousRoot = process.env.PHEWEB_DATA_DIR;
const fetcher = vi.fn();

beforeEach(() => {
  clearPublicSourceCache();
  Reflect.deleteProperty(globalThis, pathsCache);
  Reflect.deleteProperty(globalThis, catalogCache);
  fetcher.mockReset().mockResolvedValue(Response.json({ pval: 1e-12 }));
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => {
  clearPublicSourceCache();
  Reflect.deleteProperty(globalThis, pathsCache);
  Reflect.deleteProperty(globalThis, catalogCache);
  if (previousRoot === undefined) delete process.env.PHEWEB_DATA_DIR;
  else process.env.PHEWEB_DATA_DIR = previousRoot;
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

function mountedTree(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pheweb-provenance-"));
  directories.push(root);
  const generated = path.join(root, "release");
  fs.mkdirSync(path.join(generated, "pheno_gz"), { recursive: true });
  fs.writeFileSync(path.join(root, "pheno-list.json"), "[]");
  for (const [file, value] of Object.entries({ "phenotypes.json": "[]", "top_hits.json": "[]", "matrix.tsv.gz": "matrix", "matrix.tsv.gz.tbi": "index", "pheno_gz/trait.gz": "source-a" })) {
    fs.writeFileSync(path.join(generated, file), value);
  }
  process.env.PHEWEB_DATA_DIR = root;
  return root;
}

function publish(root: string): void {
  const result = spawnSync(process.execPath, [path.resolve("scripts/create-release-manifest.mjs"), root], { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
}

describe("scientific result identity", () => {
  it("is independent of object key order, receipt times, incidental reads and output format", () => {
    const base = { dataset, query: { trait: "LDL", group: "study-cohort" }, payload: { pval: 1e-12, beta: -0.5, count: null } };
    const receipt: SourceReceipt = { sourceId: "allowed-source", contentDigest: scientificDigest(base.payload), retrievedAt: "2026-10-23T01:00:00Z", identityKind: "content" };
    const first = buildResultSnapshot({ ...base, receipts: [receipt] });
    const second = buildResultSnapshot({ ...base, query: { group: "study-cohort", trait: "LDL" }, payload: { count: null, beta: -0.5, pval: 1e-12 }, receipts: [{ ...receipt, retrievedAt: "2026-10-23T02:00:00Z" }] });
    expect(first.snapshotId).toBe(second.snapshotId);
    expect(buildResultSnapshot({ ...base, receipts: [] }).snapshotId).toBe(first.snapshotId);
    expect(first.sources[0].retrievedAt).not.toBe(second.sources[0].retrievedAt);
  });

  it.each([
    { pval: 1e-24, beta: -0.5, count: null },
    { pval: 1e-12, beta: 0.5, count: null },
    { pval: 1e-12, beta: -0.5, count: 0 },
  ])("changes for scientific evidence %j", (payload) => {
    const base = { dataset, query: { trait: "LDL" }, payload: { pval: 1e-12, beta: -0.5, count: null } };
    expect(buildResultSnapshot({ ...base, payload }).snapshotId).not.toBe(buildResultSnapshot(base).snapshotId);
  });

  it("includes group/model identity, transform versions, build and dataset", () => {
    const base = { dataset, query: { trait: "LDL", model: "ADD", group: "female" }, payload: [0, null] };
    const initial = buildResultSnapshot(base).snapshotId;
    expect(buildResultSnapshot({ ...base, query: { ...base.query, model: "INT" } }).snapshotId).not.toBe(initial);
    expect(buildResultSnapshot({ ...base, transformVersions: { adapter: "v2" } }).snapshotId).not.toBe(initial);
    expect(buildResultSnapshot({ ...base, dataset: getDataset("ukb-saige")! }).snapshotId).not.toBe(initial);
    expect(getDatasetProvenance(dataset)).toMatchObject({ releaseKind: "live_fingerprint" });
  });

  it("does not collapse invalid numbers into missing evidence", () => {
    expect(() => scientificDigest({ pval: Number.NaN })).toThrow(/finite/);
    expect(() => scientificDigest({ pval: Infinity })).toThrow(/finite/);
  });
});

describe("request-local source receipts", () => {
  it("preserves original retrieval metadata on a cached public result", async () => {
    fetcher.mockResolvedValueOnce(Response.json({ pval: 1e-12 }, { headers: { ETag: '"r1"', "Last-Modified": "Fri, 23 Oct 2026 00:00:00 GMT" } }));
    const first = await withProvenanceCapture(() => json(dataset, "/test", (value) => value));
    const second = await withProvenanceCapture(() => json(dataset, "/test", (value) => value));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(second.receipts).toEqual(first.receipts);
    expect(first.receipts[0]).toMatchObject({ identityKind: "content", etag: '"r1"', contentDigest: scientificDigest({ pval: 1e-12 }) });
    expect(first.receipts[0].sourceId).toContain(dataset.url);
  });

  it("delivers deduplicated receipts to both independent request scopes", async () => {
    let finish!: (response: Response) => void;
    fetcher.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }));
    const first = withProvenanceCapture(() => json(dataset, "/shared", (value) => value));
    const second = withProvenanceCapture(() => json(dataset, "/shared", (value) => value));
    finish(Response.json({ pval: 1e-12 }));
    const results = await Promise.all([first, second]);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(results[0].receipts).toHaveLength(1);
    expect(results[1].receipts).toEqual(results[0].receipts);
    expect(currentSourceReceipts()).toEqual([]);
  });

  it("captures initial public catalog reads and later variant reads in one load", async () => {
    fetcher.mockImplementation(async (url: string) => String(url).endsWith("phenotypes.json")
      ? Response.json([{ phenocode: "trait", phenostring: "Trait", pval: 1e-8, chrom: "1", pos: 100, ref: "A", alt: "G" }])
      : Response.json({ chrom: "1", pos: 100, ref: "A", alt: "G", phenos: [{ phenocode: "trait", pval: 1e-8 }] }));
    await withPublicDataset(dataset, ["variant", "1:100:A:G"], async () => {
      expect(currentSourceReceipts()).toHaveLength(1);
      await publicVariant(dataset, "1-100-A-G");
      expect(currentSourceReceipts()).toHaveLength(2);
    });
    expect(currentSourceReceipts()).toEqual([]);
  });

  it("isolates concurrent datasets while nested captures propagate their receipts", async () => {
    const receipt: SourceReceipt = { sourceId: "parent", contentDigest: "a", retrievedAt: "2026-10-23T00:00:00Z", identityKind: "content" };
    const [first, second] = await Promise.all([
      withProvenanceCapture(async () => {
        recordSourceReceipt(receipt);
        const child = await withProvenanceCapture(async () => { recordSourceReceipt({ ...receipt, sourceId: "child" }); });
        expect(child.receipts.map((row) => row.sourceId)).toEqual(["child"]);
      }),
      withProvenanceCapture(() => json(getDataset("ukb-saige")!, "/other", (value) => value)),
    ]);
    expect(first.receipts.map((row) => row.sourceId)).toEqual(["child", "parent"]);
    expect(second.receipts).toHaveLength(1);
    expect(second.receipts[0].sourceId).toContain("ukb-saige");
  });
});

describe("local release publication and live fallback", () => {
  it("keeps a stale catalog and its receipts pinned until restart when local evidence changes", async () => {
    const root = mountedTree();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const list = path.join(root, "pheno-list.json");
    const hits = path.join(root, "release", "top_hits.json");
    fs.writeFileSync(list, JSON.stringify([{ phenocode: "trait", phenostring: "Original trait", ancestry: "Study cohort" }]));
    fs.writeFileSync(path.join(root, "release", "phenotypes.json"), JSON.stringify([{ phenocode: "trait", chrom: "1", pos: 10, ref: "A", alt: "G", pval: 1e-8 }]));
    const first = await withProvenanceCapture(async () => getCatalog());
    fs.writeFileSync(list, JSON.stringify([{ phenocode: "trait", phenostring: "Corrected trait", ancestry: "Study cohort" }]));
    fs.writeFileSync(hits, JSON.stringify([{ phenocode: "trait", chrom: "1", pos: 10, ref: "A", alt: "G", pval: 1e-12, beta: -0.5 }]));
    const stale = await withProvenanceCapture(async () => getCatalog());
    expect(stale.value).toBe(first.value);
    expect(stale.receipts).toEqual(first.receipts);
    expect(catalogIsStale()).toBe(true);

    Reflect.deleteProperty(globalThis, pathsCache);
    Reflect.deleteProperty(globalThis, catalogCache);
    const second = getCatalog();
    expect(second.releaseId).not.toBe(first.value.releaseId);
    expect(second.series[0]).toMatchObject({ traitLabel: "Corrected trait", bestEffect: { beta: -0.5 } });
    expect(catalogIsStale()).toBe(false);
    const reused = await withProvenanceCapture(async () => getCatalog());
    expect(reused.value).toBe(second);
    expect(reused.receipts.map((receipt) => receipt.sourceId)).toContain("local:pheno-list.json");
  });

  it("keeps no-manifest mounts usable and fingerprints catalog inputs beyond phenotypes.json", () => {
    const root = mountedTree();
    const first = localReleaseIdentity();
    expect(first.releaseKind).toBe("live_fingerprint");
    fs.writeFileSync(path.join(root, "release", "top_hits.json"), "[{\"pval\":1e-8}]");
    expect(releaseStamp()).not.toBe(first.releaseId);
  });

  it("generates a content release offline and invalidates it when a used association file changes", () => {
    const root = mountedTree();
    publish(root);
    const first = localReleaseIdentity();
    expect(first.releaseKind).toBe("manifest");
    const file = path.join(root, "release", "pheno_gz", "trait.gz");
    expect(localSourceIdentity(getPhewebPaths(), file).identityKind).toBe("content");
    fs.writeFileSync(file, "source-b");
    expect(localSourceIdentity(getPhewebPaths(), file).identityKind).toBe("live_file");
    expect(localReleaseIdentity().releaseKind).toBe("live_fingerprint");
    publish(root);
    expect(localReleaseIdentity().releaseKind).toBe("manifest");
    expect(localReleaseIdentity().releaseId).not.toBe(first.releaseId);
  });

  it("reads only the bounded publication manifest, never association bytes, during identity resolution", () => {
    const root = mountedTree();
    publish(root);
    const read = vi.spyOn(fs, "readFileSync");
    localReleaseIdentity();
    localReleaseIdentity();
    localSourceIdentity(getPhewebPaths(), path.join(root, "release", "pheno_gz", "trait.gz"));
    expect(read.mock.calls.map(([file]) => file)).toEqual([path.join(root, "release-manifest.json")]);
  });

  it("does not make an invalid or oversized optional manifest block a live mount", () => {
    const root = mountedTree();
    fs.writeFileSync(path.join(root, "release-manifest.json"), '{"schemaVersion":1,"files":[{"path":"../secret"}]}');
    expect(localReleaseIdentity().releaseKind).toBe("live_fingerprint");
    fs.writeFileSync(path.join(root, "release-manifest.json"), " ".repeat(16 * 1024 * 1024 + 1));
    expect(localReleaseIdentity().releaseKind).toBe("live_fingerprint");
  });

  it("pins manifests on globalThis and does not poison a manifest when reading an unmanifested ancestries.json", () => {
    const root = mountedTree();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fs.writeFileSync(path.join(root, "pheno-list.json"), JSON.stringify([{ phenocode: "trait", phenostring: "Trait", ancestry: "Study cohort" }]));
    fs.writeFileSync(path.join(root, "release", "phenotypes.json"), JSON.stringify([{ phenocode: "trait", chrom: "1", pos: 10, ref: "A", alt: "G", pval: 1e-8 }]));
    publish(root);
    // Add optional presentation file after manifest generation.
    const ancestriesFile = path.join(root, "ancestries.json");
    fs.writeFileSync(ancestriesFile, JSON.stringify({ ancestries: [{ id: "Study cohort", label: "Cohort" }] }));

    const manifests = Reflect.get(globalThis, Symbol.for("pheweb.manifests"));
    expect(localSourceIdentity(getPhewebPaths(), ancestriesFile).identityKind).toBe("live_file");
    expect(Reflect.get(globalThis, Symbol.for("pheweb.manifests"))).toBeInstanceOf(Map);
    expect(localReleaseIdentity().releaseKind).toBe("manifest");
    const catalog = getCatalog();
    expect(catalog.releaseKind).toBe("manifest");
    expect(catalogIsStale()).toBe(false);
    expect(manifests === undefined || manifests instanceof Map).toBe(true);
  });
});
