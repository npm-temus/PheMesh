#!/usr/bin/env node
/**
 * Download official UCSC hg38 <-> hg19 liftover chain files, filter them
 * strictly to canonical primary chromosomes (chr1-22, chrX, chrY, chrM on
 * both target and query), and write deterministic gzipped chain files under
 * `src/lib/genomics/chains/` for offline/hermetic server-side liftover.
 *
 * Usage:
 *   node scripts/build-compact-chains.mjs
 */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const OUT_DIR = path.join(ROOT, "src/lib/genomics/chains");

const PRIMARY_CHROMS = new Set([
  ...Array.from({ length: 22 }, (_, i) => `chr${i + 1}`),
  "chrX",
  "chrY",
  "chrM",
]);

const SOURCES = [
  {
    name: "hg38ToHg19.primary",
    url: "https://hgdownload.soe.ucsc.edu/goldenPath/hg38/liftOver/hg38ToHg19.over.chain.gz",
    outFile: "hg38ToHg19.primary.chain.gz",
  },
  {
    name: "hg19ToHg38.primary",
    url: "https://hgdownload.soe.ucsc.edu/goldenPath/hg19/liftOver/hg19ToHg38.over.chain.gz",
    outFile: "hg19ToHg38.primary.chain.gz",
  },
];

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function filterPrimaryChainText(rawText) {
  const lines = rawText.split(/\r?\n/);
  const outLines = [];
  let keep = false;
  let chainCount = 0;
  let blockCount = 0;
  let totalChains = 0;

  for (const line of lines) {
    if (line.startsWith("#")) continue;
    if (line === "") {
      if (keep) {
        outLines.push("");
        keep = false;
      }
      continue;
    }
    if (line.startsWith("chain ")) {
      totalChains += 1;
      const parts = line.trim().split(/\s+/);
      // chain score tName tSize tStrand tStart tEnd qName qSize qStrand qStart qEnd id
      const tName = parts[2];
      const qName = parts[7];
      keep = PRIMARY_CHROMS.has(tName) && PRIMARY_CHROMS.has(qName);
      if (keep) {
        chainCount += 1;
        outLines.push(line.trim());
      }
      continue;
    }
    if (keep) {
      blockCount += 1;
      outLines.push(line.trim());
    }
  }
  if (outLines.length > 0 && outLines[outLines.length - 1] !== "") {
    outLines.push("");
  }
  return {
    text: outLines.join("\n"),
    totalChains,
    chainCount,
    blockCount,
  };
}

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const manifest = {
    schemaVersion: 1,
    primaryChromosomes: [...PRIMARY_CHROMS],
    chains: {},
  };

  for (const source of SOURCES) {
    console.log(`Fetching ${source.url} ...`);
    const response = await fetch(source.url);
    if (!response.ok) {
      throw new Error(`Failed to fetch ${source.url}: HTTP ${response.status}`);
    }
    const gzBytes = Buffer.from(await response.arrayBuffer());
    const rawText = gunzipSync(gzBytes).toString("utf8");
    const filtered = filterPrimaryChainText(rawText);
    const outBytes = gzipSync(Buffer.from(filtered.text, "utf8"), {
      level: 9,
      mtime: 0,
    });
    const outPath = path.join(OUT_DIR, source.outFile);
    await fs.writeFile(outPath, outBytes);

    manifest.chains[source.name] = {
      sourceUrl: source.url,
      file: source.outFile,
      rawGzipSha256: sha256(gzBytes),
      rawGzipBytes: gzBytes.byteLength,
      filteredGzipSha256: sha256(outBytes),
      filteredGzipBytes: outBytes.byteLength,
      filteredTextBytes: Buffer.byteLength(filtered.text, "utf8"),
      totalChainsInSource: filtered.totalChains,
      retainedPrimaryChains: filtered.chainCount,
      retainedBlocks: filtered.blockCount,
    };
    console.log(
      `Wrote ${source.outFile}: ${(outBytes.byteLength / 1024).toFixed(1)} KiB (${filtered.chainCount}/${filtered.totalChains} chains, ${filtered.blockCount} blocks)`,
    );
  }

  await fs.writeFile(
    path.join(OUT_DIR, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  console.log("Wrote src/lib/genomics/chains/manifest.json");
}

await main();
