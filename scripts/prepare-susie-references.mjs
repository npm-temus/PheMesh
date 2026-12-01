#!/usr/bin/env node
/**
 * SuSiE Fine-Mapping Reference Table Staging & Integrity Helper.
 *
 * PheMesh does not redistribute third-party FinnGen R13 or BioBank Japan
 * (NBDC hum0197.v5) fine-mapping tables because each remains governed by its
 * upstream biobank's data-use terms. This script documents the exact 16
 * FinnGen R13 endpoints and 14 BBJ traits used in `calibrate:susie`,
 * deterministically assembles
 * reviewer-downloaded upstream files into the expected local paths (lifting
 * GRCh37 BBJ coordinates to GRCh38 via PheMesh's bundled reciprocal chains),
 * and verifies headers, trait coverage, row counts, and SHA-256 checksums.
 *
 * Usage:
 *   npm run prepare:susie -- --dry-run
 *   npm run prepare:susie -- --verify
 *   npm run prepare:susie -- --assemble-finngen /path/to/finngen-r13-finemap-dir
 *   npm run prepare:susie -- --assemble-bbj /path/to/BBJ.hum0197v5.SUSIE.tsv.gz
 */
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { createJiti } from "jiti";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const DEFAULT_FINNGEN_OUT = path.join(ROOT, "benchmarks/results/finngen-r13-susie");
const DEFAULT_BBJ_OUT = path.join(ROOT, "benchmarks/results/bbj-susie");

export const FINNGEN_R13_ENDPOINTS = Object.freeze([
  "T2D",
  "I9_HYPTENS",
  "I9_CHD",
  "I9_AF",
  "J10_ASTHMA_EXMORE",
  "E4_HYPERCHOL",
  "H7_GLAUCOMA",
  "K11_CHOLELITH",
  "C3_PROSTATE_WIDE",
  "C3_BREAST_WIDE",
  "L12_ATOPIC",
  "E4_OBESITY",
  "M13_RHEUMA",
  "M13_GOUT",
  "G6_ALZHEIMER",
  "I9_STR",
]);

export const BBJ_HUM0197V5_TRAITS = Object.freeze([
  "T2D",
  "CAD",
  "HDLC",
  "LDLC",
  "TC",
  "TG",
  "Atrial_Flutter",
  "Asthma",
  "AD",
  "PrC",
  "BrC",
  "Glaucoma",
  "RA",
  "IS",
]);

export const EXPECTED_FINNGEN_COMBINED_FILENAME = "finngen_R13_16traits.SUSIE.snp.filter.tsv";
export const EXPECTED_BBJ_COMBINED_FILENAME = "bbj_hum0197v5_14traits.SUSIE.grch38.tsv";

export const EXPECTED_FINNGEN_HEADER = [
  "trait",
  "region",
  "v",
  "cs",
  "cs_specific_prob",
  "chromosome",
  "position",
  "allele1",
  "allele2",
  "maf",
  "beta",
  "p",
  "se",
  "most_severe",
  "gene_most_severe",
];

export const EXPECTED_BBJ_HEADER = [
  "trait",
  "chrom",
  "pos",
  "ref",
  "alt",
  "pip",
  "cs_id",
  "rsid",
];

export const EXPECTED_CHECKSUMS = Object.freeze({
  finngenCombinedSha256: "1bf74b61686e3ba3be06bfd2886663ff88ad47bd5b6dbba0c52638e43e9eab36",
  finngenCombinedRows: 44552,
  bbjCombinedSha256: "5c2015f7f247e1f32a403ec345baf061cdd32508fa94e0b5204e0de15091d294",
  bbjCombinedRows: 18040,
});

function createRepoJiti() {
  return createJiti(import.meta.url, {
    alias: {
      "server-only": path.join(ROOT, "node_modules/server-only/empty.js"),
      "@": path.join(ROOT, "src"),
    },
  });
}

function printUsage() {
  console.log(`Usage:
  npm run prepare:susie -- --dry-run
  npm run prepare:susie -- --verify [--finngen-dir <dir>] [--bbj-dir <dir>]
  npm run prepare:susie -- --assemble-finngen <src-dir> [--finngen-dir <out-dir>]
  npm run prepare:susie -- --assemble-bbj <src-tsv-or-dir> [--bbj-dir <out-dir>] [--bbj-build GRCh37|GRCh38]

Upstream access portals (governed by each biobank's original data-use terms):
  - FinnGen R13 SuSiE fine-mapping: https://www.finngen.fi/en/access_results
    (per-endpoint finngen_R13_<ENDPOINT>.SUSIE.snp.filter.tsv and .cred.summary.tsv)
  - BioBank Japan (hum0197.v5 / Kanai et al. 2021): https://pheweb.jp/downloads
    and NBDC Human Database https://humandb.dbcls.jp/en/hum0197-v5
`);
}

function parseArgs(argv) {
  const opts = {
    dryRun: false,
    verify: false,
    assembleFinngen: null,
    assembleBbj: null,
    finngenDir: DEFAULT_FINNGEN_OUT,
    bbjDir: DEFAULT_BBJ_OUT,
    bbjBuild: "GRCh37",
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--verify") opts.verify = true;
    else if (arg === "--assemble-finngen") opts.assembleFinngen = path.resolve(argv[++i] ?? "");
    else if (arg === "--assemble-bbj") opts.assembleBbj = path.resolve(argv[++i] ?? "");
    else if (arg === "--finngen-dir") opts.finngenDir = path.resolve(argv[++i] ?? "");
    else if (arg === "--bbj-dir") opts.bbjDir = path.resolve(argv[++i] ?? "");
    else if (arg === "--bbj-build") opts.bbjBuild = argv[++i] ?? "GRCh37";
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (opts.bbjBuild !== "GRCh37" && opts.bbjBuild !== "GRCh38") {
    throw new Error(`--bbj-build must be GRCh37 or GRCh38 (received ${opts.bbjBuild})`);
  }
  if (!opts.help && !opts.verify && !opts.assembleFinngen && !opts.assembleBbj) {
    opts.dryRun = true;
  }
  return opts;
}

function readTextMaybeGzip(filePath) {
  const raw = fs.readFileSync(filePath);
  const isGzip = raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b;
  return (isGzip ? zlib.gunzipSync(raw) : raw).toString("utf8");
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function findVariantFile(srcDir, baseName) {
  const candidates = [baseName, `${baseName}.gz`, `${baseName}.bgz`];
  for (const name of candidates) {
    const full = path.join(srcDir, name);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
  }
  return null;
}

async function assembleFinngen(srcDir, outDir) {
  await fsp.mkdir(outDir, { recursive: true });
  const combinedParts = [];
  let expectedHeaderLine = null;
  let totalRows = 0;

  for (const endpoint of FINNGEN_R13_ENDPOINTS) {
    const snpBase = `finngen_R13_${endpoint}.SUSIE.snp.filter.tsv`;
    const credBase = `finngen_R13_${endpoint}.SUSIE.cred.summary.tsv`;
    const snpSrc = findVariantFile(srcDir, snpBase);
    const credSrc = findVariantFile(srcDir, credBase);
    if (!snpSrc) {
      throw new Error(`Missing FinnGen R13 SNP filter file for ${endpoint}: expected ${snpBase}[.gz|.bgz] in ${srcDir}`);
    }
    if (!credSrc) {
      throw new Error(`Missing FinnGen R13 credible-set summary file for ${endpoint}: expected ${credBase}[.gz|.bgz] in ${srcDir}`);
    }

    const snpText = readTextMaybeGzip(snpSrc);
    const credText = readTextMaybeGzip(credSrc);
    const snpOut = path.join(outDir, snpBase);
    const credOut = path.join(outDir, credBase);
    if (path.resolve(snpSrc) !== path.resolve(snpOut)) {
      await fsp.writeFile(snpOut, snpText, "utf8");
    }
    if (path.resolve(credSrc) !== path.resolve(credOut)) {
      await fsp.writeFile(credOut, credText, "utf8");
    }

    const nlIdx = snpText.indexOf("\n");
    if (nlIdx === -1) throw new Error(`Empty FinnGen file: ${snpSrc}`);
    const headerLine = snpText.slice(0, nlIdx + 1);
    const cols = headerLine.trim().split("\t");
    if (cols.join("\t") !== EXPECTED_FINNGEN_HEADER.join("\t")) {
      throw new Error(`Unexpected header in ${snpSrc}: ${cols.join("\t")}`);
    }
    if (expectedHeaderLine === null) {
      expectedHeaderLine = headerLine;
      combinedParts.push(headerLine);
    }
    const body = snpText.slice(nlIdx + 1);
    combinedParts.push(body);
    totalRows += body.split(/\r?\n/).filter((l) => l.length > 0).length;
  }

  const combinedPath = path.join(outDir, EXPECTED_FINNGEN_COMBINED_FILENAME);
  await fsp.writeFile(combinedPath, combinedParts.join(""), "utf8");
  const digest = sha256File(combinedPath);
  return {
    combinedPath,
    endpointsAssembled: FINNGEN_R13_ENDPOINTS.length,
    totalRows,
    sha256: digest,
    matchesReferenceSha256: digest === EXPECTED_CHECKSUMS.finngenCombinedSha256,
  };
}

function pickColumn(headerMap, candidates) {
  for (const name of candidates) {
    const idx = headerMap.get(name.toLowerCase());
    if (idx !== undefined) return idx;
  }
  return -1;
}

async function assembleBbj(srcPath, outDir, bbjBuild) {
  await fsp.mkdir(outDir, { recursive: true });
  const stat = fs.statSync(srcPath);
  const inputFiles = stat.isDirectory()
    ? fs
        .readdirSync(srcPath)
        .filter((f) => /\.(?:tsv|txt)(?:\.(?:gz|bgz))?$/i.test(f))
        .sort()
        .map((f) => path.join(srcPath, f))
    : [srcPath];

  if (inputFiles.length === 0) {
    throw new Error(`No BBJ TSV files found at ${srcPath}`);
  }

  const wantedTraits = new Set(BBJ_HUM0197V5_TRAITS);
  const rowsByTrait = new Map(BBJ_HUM0197V5_TRAITS.map((t) => [t, []]));
  const liftoverMod =
    bbjBuild === "GRCh37"
      ? createRepoJiti()(path.join(ROOT, "src/lib/genomics/liftover.ts"))
      : null;

  let skippedUnmapped = 0;

  for (const filePath of inputFiles) {
    const text = readTextMaybeGzip(filePath);
    const lines = text.split(/\r?\n/);
    if (lines.length < 2) continue;
    const header = lines[0].trim().split("\t");
    const headerMap = new Map(header.map((col, idx) => [col.trim().toLowerCase(), idx]));

    const traitIdx = pickColumn(headerMap, ["trait", "phenotype"]);
    const chromIdx = pickColumn(headerMap, ["chrom", "chromosome", "chr"]);
    const posIdx = pickColumn(headerMap, ["pos", "position", "bp"]);
    const refIdx = pickColumn(headerMap, ["ref", "allele1", "a1"]);
    const altIdx = pickColumn(headerMap, ["alt", "allele2", "a2"]);
    const pipIdx = pickColumn(headerMap, ["pip", "prob", "cs_specific_prob"]);
    const csIdx = pickColumn(headerMap, ["cs_id", "cs"]);
    const rsidIdx = pickColumn(headerMap, ["rsid", "rs_id", "v", "variant"]);
    const methodIdx = pickColumn(headerMap, ["method"]);
    const cohortIdx = pickColumn(headerMap, ["cohort", "pop", "population"]);

    if (traitIdx < 0 || chromIdx < 0 || posIdx < 0 || refIdx < 0 || altIdx < 0 || pipIdx < 0 || csIdx < 0) {
      throw new Error(`Missing required BBJ SuSiE columns in ${filePath}: found [${header.join(", ")}]`);
    }

    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line) continue;
      const parts = line.split("\t");
      const trait = (parts[traitIdx] ?? "").trim();
      if (!wantedTraits.has(trait)) continue;
      if (methodIdx >= 0 && !/susie/i.test(parts[methodIdx] ?? "")) continue;
      if (cohortIdx >= 0 && parts[cohortIdx] && !/^bbj$/i.test(parts[cohortIdx].trim())) continue;

      const csId = (parts[csIdx] ?? "").trim();
      if (!csId || csId === "-1" || csId === "0" || csId.toLowerCase() === "na") continue;

      let chrom = (parts[chromIdx] ?? "").trim().replace(/^chr/i, "");
      let pos = Number(parts[posIdx]);
      let ref = (parts[refIdx] ?? "").trim().toUpperCase();
      let alt = (parts[altIdx] ?? "").trim().toUpperCase();
      if (!chrom || !Number.isFinite(pos) || pos <= 0 || !ref || !alt) continue;

      if (liftoverMod) {
        const lifted = liftoverMod.liftoverVariant({ chrom, pos, ref, alt }, "GRCh37", "GRCh38");
        if (!lifted.ok) {
          skippedUnmapped += 1;
          continue;
        }
        chrom = lifted.liftedVariant.chrom;
        pos = lifted.liftedVariant.pos;
        ref = lifted.liftedVariant.ref;
        alt = lifted.liftedVariant.alt;
      }

      const pip = (parts[pipIdx] ?? "").trim();
      const rsid = rsidIdx >= 0 && parts[rsidIdx] ? parts[rsidIdx].trim() : `${chrom}:${pos}:${ref}:${alt}`;
      rowsByTrait.get(trait).push(`${trait}\t${chrom}\t${pos}\t${ref}\t${alt}\t${pip}\t${csId}\t${rsid}`);
    }
  }

  const outLines = [EXPECTED_BBJ_HEADER.join("\t")];
  let totalRows = 0;
  const missingTraits = [];
  for (const trait of BBJ_HUM0197V5_TRAITS) {
    const rows = rowsByTrait.get(trait);
    if (!rows || rows.length === 0) missingTraits.push(trait);
    else {
      totalRows += rows.length;
      outLines.push(...rows);
    }
  }

  const outPath = path.join(outDir, EXPECTED_BBJ_COMBINED_FILENAME);
  await fsp.writeFile(outPath, `${outLines.join("\n")}\n`, "utf8");
  const digest = sha256File(outPath);
  return {
    outPath,
    traitsPopulated: BBJ_HUM0197V5_TRAITS.length - missingTraits.length,
    missingTraits,
    totalRows,
    skippedUnmapped,
    sha256: digest,
    matchesReferenceSha256: digest === EXPECTED_CHECKSUMS.bbjCombinedSha256,
  };
}

function inspectTsv(filePath, expectedHeader, expectedTraits) {
  if (!fs.existsSync(filePath)) {
    return { exists: false, path: filePath };
  }
  const text = fs.readFileSync(filePath, "utf8");
  const lines = text.split(/\r?\n/).filter((l) => l.length > 0);
  const header = lines.length > 0 ? lines[0].split("\t") : [];
  const headerMatches = header.join("\t") === expectedHeader.join("\t");
  const presentTraits = new Set();
  for (let i = 1; i < lines.length; i += 1) {
    const tabIdx = lines[i].indexOf("\t");
    if (tabIdx > 0) presentTraits.add(lines[i].slice(0, tabIdx));
  }
  const missingTraits = expectedTraits.filter((t) => !presentTraits.has(t));
  return {
    exists: true,
    path: filePath,
    headerMatches,
    rowCount: Math.max(0, lines.length - 1),
    traitsFound: presentTraits.size,
    missingTraits,
    sha256: sha256File(filePath),
  };
}

function verifyStaged(finngenDir, bbjDir) {
  const finngenCombined = inspectTsv(
    path.join(finngenDir, EXPECTED_FINNGEN_COMBINED_FILENAME),
    EXPECTED_FINNGEN_HEADER,
    FINNGEN_R13_ENDPOINTS,
  );
  const missingCredSummary = FINNGEN_R13_ENDPOINTS.filter(
    (ep) => !fs.existsSync(path.join(finngenDir, `finngen_R13_${ep}.SUSIE.cred.summary.tsv`)),
  );
  const bbjCombined = inspectTsv(
    path.join(bbjDir, EXPECTED_BBJ_COMBINED_FILENAME),
    EXPECTED_BBJ_HEADER,
    BBJ_HUM0197V5_TRAITS,
  );

  const ok =
    finngenCombined.exists &&
    finngenCombined.headerMatches &&
    finngenCombined.missingTraits.length === 0 &&
    missingCredSummary.length === 0 &&
    bbjCombined.exists &&
    bbjCombined.headerMatches &&
    bbjCombined.missingTraits.length === 0;

  return {
    ok,
    finngen: {
      ...finngenCombined,
      missingCredSummary,
      matchesReferenceSha256: finngenCombined.sha256 === EXPECTED_CHECKSUMS.finngenCombinedSha256,
    },
    bbj: {
      ...bbjCombined,
      matchesReferenceSha256: bbjCombined.sha256 === EXPECTED_CHECKSUMS.bbjCombinedSha256,
    },
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    return;
  }

  if (opts.dryRun) {
    console.log(
      JSON.stringify(
        {
          mode: "dry-run",
          finngenR13: {
            portal: "https://www.finngen.fi/en/access_results",
            endpointCount: FINNGEN_R13_ENDPOINTS.length,
            endpoints: FINNGEN_R13_ENDPOINTS,
            requiredPerEndpointFiles: [
              "finngen_R13_<ENDPOINT>.SUSIE.snp.filter.tsv",
              "finngen_R13_<ENDPOINT>.SUSIE.cred.summary.tsv",
            ],
            combinedOutput: path.relative(ROOT, path.join(opts.finngenDir, EXPECTED_FINNGEN_COMBINED_FILENAME)),
            expectedRows: EXPECTED_CHECKSUMS.finngenCombinedRows,
            expectedSha256: EXPECTED_CHECKSUMS.finngenCombinedSha256,
          },
          bbjHum0197v5: {
            portals: [
              "https://pheweb.jp/downloads",
              "https://humandb.dbcls.jp/en/hum0197-v5",
            ],
            traitCount: BBJ_HUM0197V5_TRAITS.length,
            traits: BBJ_HUM0197V5_TRAITS,
            outputHeader: EXPECTED_BBJ_HEADER,
            combinedOutput: path.relative(ROOT, path.join(opts.bbjDir, EXPECTED_BBJ_COMBINED_FILENAME)),
            expectedRows: EXPECTED_CHECKSUMS.bbjCombinedRows,
            expectedSha256: EXPECTED_CHECKSUMS.bbjCombinedSha256,
          },
        },
        null,
        2,
      ),
    );
    return;
  }

  if (opts.assembleFinngen) {
    const res = await assembleFinngen(opts.assembleFinngen, opts.finngenDir);
    console.log(JSON.stringify({ step: "assemble-finngen", ...res }, null, 2));
  }
  if (opts.assembleBbj) {
    const res = await assembleBbj(opts.assembleBbj, opts.bbjDir, opts.bbjBuild);
    console.log(JSON.stringify({ step: "assemble-bbj", ...res }, null, 2));
  }
  if (opts.verify) {
    const report = verifyStaged(opts.finngenDir, opts.bbjDir);
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) {
      process.exitCode = 1;
    }
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
