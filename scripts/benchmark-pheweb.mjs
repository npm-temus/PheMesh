#!/usr/bin/env node
/**
 * Compare full QQ scan snapshots with the compact Manhattan path on the same
 * mounted series, then prove all fixed plot presets have identical payloads.
 *
 * node scripts/benchmark-pheweb.mjs [phenocode]
 *
 * Uses a private temporary cache and deletes it on completion. Timings cover
 * local data functions, excluding HTTP, authentication, rendering and module
 * initialization. An uncached read does not imply a cold operating-system cache.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { parseEnv } from "node:util";
import { serialize } from "node:v8";
import { createJiti } from "jiti";

function loadEnvFiles(rootDir, dev) {
  const mode = process.env.NODE_ENV || (dev ? "development" : "production");
  const candidates = [
    `.env.${mode}.local`,
    ...(mode !== "test" ? [".env.local"] : []),
    `.env.${mode}`,
    ".env",
  ];
  for (const name of candidates) {
    const file = path.join(rootDir, name);
    if (!existsSync(file)) continue;
    const parsed = parseEnv(readFileSync(file, "utf8"));
    for (const [key, value] of Object.entries(parsed)) {
      if (process.env[key] === undefined && value !== undefined) {
        process.env[key] = value;
      }
    }
  }
}

if (process.argv.includes("--help")) {
  console.log("Usage: node scripts/benchmark-pheweb.mjs [phenocode]\nRequires Node 22 and a mounted PheWeb release.");
  process.exit(0);
}
if (Number(process.versions.node.split(".")[0]) !== 22) {
  throw new Error("Use the repository's Node 22 runtime (.nvmrc) for comparable measurements.");
}

const root = fileURLToPath(new URL("../", import.meta.url));
process.chdir(root);
loadEnvFiles(root, process.env.NODE_ENV !== "production");

const jiti = createJiti(import.meta.url, {
  alias: {
    "server-only": path.join(root, "node_modules/server-only/empty.js"),
    "@": path.join(root, "src"),
  },
});
const { getCatalog } = jiti(path.join(root, "src/lib/pheweb/catalog.ts"));
const { getSeriesScan, getManhattanScan } = jiti(path.join(root, "src/lib/pheweb/plots.ts"));
const { manhattanSourceFrom } = jiti(path.join(root, "src/lib/pheweb/series-scan.ts"));
const { AF_FILTER_PRESETS } = jiti(path.join(root, "src/lib/association-filters/presets.ts"));
const { GENOME_BUILD } = jiti(path.join(root, "src/lib/constants.ts"));
const plotContract = JSON.parse(await fs.readFile(path.join(root, "src/lib/plots/contracts/plot-contract.json"), "utf8"));

const measure = async (fn) => {
  const start = performance.now();
  const value = await fn();
  return { ms: performance.now() - start, value };
};
const round = (value) => Number(value.toFixed(3));

// Each child starts with empty process memory, leaving only the disk snapshot.
if (process.argv[2] === "--child") {
  getCatalog();
  const load = process.argv[3] === "compact" ? getManhattanScan : getSeriesScan;
  const result = await measure(() => load(process.argv[4]));
  console.log(JSON.stringify({ ms: round(result.ms), total: result.value.total }));
} else {
  if (typeof getManhattanScan !== "function") throw new Error("The compact Manhattan reader is unavailable.");
  const cacheDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "pheweb-benchmark-"));
  process.env.PHEWEB_SCAN_CACHE_DIR = cacheDirectory;
  try {
    const catalog = getCatalog();
    const requested = process.argv[2];
    const row = requested
      ? catalog.series.find((series) => series.phenocode === requested)
      : catalog.series[0];
    if (!row) throw new Error(`No series found for ${requested ?? "this release"}`);

    const cacheBytes = async () => {
      let total = 0;
      for (const name of await fs.readdir(cacheDirectory)) {
        if (name.endsWith(".bin.gz")) total += (await fs.stat(path.join(cacheDirectory, name))).size;
      }
      return total;
    };
    const coldFull = await measure(() => getSeriesScan(row.phenocode));
    const fullDiskBytes = await cacheBytes();
    const coldCompact = await measure(() => getManhattanScan(row.phenocode));
    const compactDiskBytes = (await cacheBytes()) - fullDiskBytes;
    const meta = {
      releaseId: catalog.releaseId,
      genomeBuild: GENOME_BUILD,
      trait: row.trait,
      ancestry: row.ancestry,
      chromosomes: plotContract.chromosomes,
    };
    assert.equal(coldCompact.value.total, coldFull.value.total);
    for (const preset of AF_FILTER_PRESETS) {
      assert.deepEqual(
        manhattanSourceFrom(coldCompact.value, meta, preset.id),
        manhattanSourceFrom(coldFull.value, meta, preset.id),
        `Scientific payload changed for ${preset.id}`,
      );
    }

    const freshProcess = (mode) => {
      const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--child", mode, row.phenocode], {
        cwd: root,
        env: process.env,
        encoding: "utf8",
        timeout: 120_000,
        maxBuffer: 1024 * 1024,
      });
      if (child.status !== 0) throw new Error(child.stderr || child.error?.message || "Fresh-process benchmark failed.");
      const result = JSON.parse(child.stdout.trim().split("\n").at(-1));
      assert.equal(result.total, coldFull.value.total);
      return result.ms;
    };

    console.log(JSON.stringify({
      runtime: process.version,
      phenocode: row.phenocode,
      variants: coldFull.value.total,
      scientificPresetsCompared: AF_FILTER_PRESETS.length,
      fullScan: {
        uncachedComputeAndPersistMs: round(coldFull.ms),
        freshProcessDiskLoadMs: freshProcess("full"),
        serializedBytes: serialize(coldFull.value).byteLength,
        compressedCacheBytes: fullDiskBytes,
      },
      compactManhattan: {
        uncachedComputeAndPersistMs: round(coldCompact.ms),
        freshProcessDiskLoadMs: freshProcess("compact"),
        serializedBytes: serialize(coldCompact.value).byteLength,
        compressedCacheBytes: compactDiskBytes,
      },
      scope: "Local functions; excludes HTTP, auth, rendering and module initialization. No upstream head-to-head comparison.",
    }, null, 2));
  } finally {
    await fs.rm(cacheDirectory, { recursive: true, force: true });
  }
}
