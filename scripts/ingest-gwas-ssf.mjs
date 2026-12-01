#!/usr/bin/env node
/**
 * One-command end-to-end local PheMesh release pipeline for any NHGRI-EBI GWAS-SSF v1.0 cohort.
 *
 * Stages:
 *   1. Build Rust `phemesh-ingest` release binary (if missing or `--rebuild`).
 *   2. Stream-download, MD5-verify, annotate, BGZF/Tabix-index, and build matrix + SQLite via Rust.
 *   3. Seal immutable SHA-256 `release-manifest.json` (`scripts/create-release-manifest.mjs`).
 *   4. Parallel-warm Manhattan + QQ plot cache (`scripts/prepare-plots.mjs --qq --concurrency N`).
 *   5. Run multi-layer scientific & integrity verification (`scripts/verify-local-release.mjs`).
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const RUST_CRATE_DIR = path.join(ROOT, "tools", "phemesh-ingest");
const RUST_BIN_NAME = process.platform === "win32" ? "phemesh-ingest.exe" : "phemesh-ingest";
const RUST_BIN_PATH = path.join(RUST_CRATE_DIR, "target", "release", RUST_BIN_NAME);

const USAGE = [
  "Usage: node scripts/ingest-gwas-ssf.mjs (--profile <profile.json> | --pmid <id>) [options]",
  "",
  "Options:",
  "  --profile <path>          Declarative cohort profile JSON (e.g. tools/phemesh-ingest/profiles/helios-sg10k.json)",
  "  --pmid <id>               EBI GWAS Catalog PubMed ID (standalone or profile override)",
  "  --out <dir>               Target PheMesh local data directory (default: ./data)",
  "  --work <dir>              Scratch directory for downloads/intermediates (default: <out>/.ingest-work)",
  "  --download-jobs <1-24>    Parallel resumable EBI download workers (default: 12)",
  "  --process-jobs <1-32>     Parallel Rust trait processing workers (default: 8)",
  "  --warm-concurrency <1-16> Parallel Node plot-warming workers (default: 8)",
  "  --limit <N>               Optional trait subset cap for smoke runs",
  "  --keep-raw                Retain raw .h.tsv.gz downloads after processing",
  "  --keep-work               Retain scratch .ingest-work directory after completion",
  "  --rebuild                 Force cargo build --release before ingesting",
  "  --skip-ingest             Skip Rust ingest (reuse existing release files)",
  "  --skip-manifest           Skip release-manifest.json sealing",
  "  --skip-warm               Skip Manhattan/QQ cache warming",
  "  --skip-verify             Skip post-build verification",
  "  --http-base <url>         Optional running PheMesh URL for live Layer-6 HTTP route checks",
  "  --dry-run                 Print the planned pipeline steps without modifying disk",
].join("\n");

function parsePositiveInt(flag, raw, min, max) {
  const value = Number(raw);
  if (!raw || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${flag} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function parseIngestArgs(argv) {
  const opts = {
    profile: null,
    pmid: null,
    outDir: "./data",
    workDir: null,
    downloadJobs: 12,
    processJobs: 8,
    warmConcurrency: 8,
    limit: null,
    keepRaw: false,
    keepWork: false,
    rebuild: false,
    skipIngest: false,
    skipManifest: false,
    skipWarm: false,
    skipVerify: false,
    httpBase: null,
    dryRun: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const nextVal = () => {
      const v = argv[++i];
      if (!v || v.startsWith("--")) throw new Error(`${arg} requires a value`);
      return v;
    };
    switch (arg) {
      case "--profile":
        opts.profile = nextVal();
        break;
      case "--pmid":
        opts.pmid = nextVal();
        break;
      case "--out":
        opts.outDir = nextVal();
        break;
      case "--work":
        opts.workDir = nextVal();
        break;
      case "--download-jobs":
        opts.downloadJobs = parsePositiveInt("--download-jobs", nextVal(), 1, 24);
        break;
      case "--process-jobs":
        opts.processJobs = parsePositiveInt("--process-jobs", nextVal(), 1, 32);
        break;
      case "--warm-concurrency":
        opts.warmConcurrency = parsePositiveInt("--warm-concurrency", nextVal(), 1, 16);
        break;
      case "--limit":
        opts.limit = parsePositiveInt("--limit", nextVal(), 1, 100_000);
        break;
      case "--keep-raw":
        opts.keepRaw = true;
        break;
      case "--keep-work":
        opts.keepWork = true;
        break;
      case "--rebuild":
        opts.rebuild = true;
        break;
      case "--skip-ingest":
        opts.skipIngest = true;
        break;
      case "--skip-manifest":
        opts.skipManifest = true;
        break;
      case "--skip-warm":
        opts.skipWarm = true;
        break;
      case "--skip-verify":
        opts.skipVerify = true;
        break;
      case "--http-base":
        opts.httpBase = nextVal();
        break;
      case "--dry-run":
        opts.dryRun = true;
        break;
      case "--help":
      case "-h":
        opts.help = true;
        return opts;
      default:
        throw new Error(`Unknown option: ${arg}\n\n${USAGE}`);
    }
  }

  if (!opts.skipIngest && !opts.profile && !opts.pmid) {
    throw new Error(`Supply --profile <profile.json> or --pmid <id>.\n\n${USAGE}`);
  }
  if (opts.pmid && (!/^\d+$/.test(opts.pmid) || opts.pmid.length < 5)) {
    throw new Error(`Invalid --pmid value: ${opts.pmid}`);
  }
  return opts;
}

export function buildIngestPlan(opts, context = {}) {
  const rootDir = context.rootDir ?? ROOT;
  const binPath = context.binPath ?? RUST_BIN_PATH;
  const binExists = context.binExists ?? fs.existsSync(binPath);
  const resolvedOut = path.resolve(rootDir, opts.outDir);
  const resolvedProfile = opts.profile ? path.resolve(rootDir, opts.profile) : null;
  const resolvedWork = opts.workDir ? path.resolve(rootDir, opts.workDir) : null;

  const steps = [];

  if (!opts.skipIngest && (opts.rebuild || !binExists)) {
    steps.push({
      id: "build-rust",
      label: "Build phemesh-ingest Rust release binary",
      command: "cargo",
      args: ["build", "--release"],
      cwd: path.join(rootDir, "tools", "phemesh-ingest"),
    });
  }

  if (!opts.skipIngest) {
    const rustArgs = [];
    if (resolvedProfile) rustArgs.push("--profile", resolvedProfile);
    if (opts.pmid) rustArgs.push("--pmid", opts.pmid);
    rustArgs.push(
      "--out",
      resolvedOut,
      "--download-jobs",
      String(opts.downloadJobs),
      "--process-jobs",
      String(opts.processJobs),
    );
    if (resolvedWork) rustArgs.push("--work", resolvedWork);
    if (opts.limit !== null) rustArgs.push("--limit", String(opts.limit));
    if (opts.keepRaw) rustArgs.push("--keep-raw");
    if (!opts.keepWork) rustArgs.push("--clean-work");
    steps.push({
      id: "rust-ingest",
      label: "Run streaming Rust GWAS-SSF ingestion pipeline",
      command: binPath,
      args: rustArgs,
      cwd: rootDir,
    });
  }

  if (!opts.skipManifest) {
    steps.push({
      id: "seal-manifest",
      label: "Seal immutable SHA-256 release-manifest.json",
      command: process.execPath,
      args: [path.join(rootDir, "scripts", "create-release-manifest.mjs"), resolvedOut],
      cwd: rootDir,
    });
  }

  if (!opts.skipWarm) {
    steps.push({
      id: "warm-plots",
      label: `Warm Manhattan & QQ plot caches (concurrency=${opts.warmConcurrency})`,
      command: process.execPath,
      args: [
        path.join(rootDir, "scripts", "prepare-plots.mjs"),
        "--qq",
        "--concurrency",
        String(opts.warmConcurrency),
      ],
      cwd: rootDir,
      dynamicScanCacheSizing: true,
    });
  }

  if (!opts.skipVerify) {
    const verifyArgs = [
      path.join(rootDir, "scripts", "verify-local-release.mjs"),
      "--data-dir",
      resolvedOut,
    ];
    if (resolvedProfile) verifyArgs.push("--profile", resolvedProfile);
    if (opts.skipWarm) verifyArgs.push("--skip-warm-check");
    if (opts.httpBase) verifyArgs.push("--http-base", opts.httpBase);
    steps.push({
      id: "verify-release",
      label: "Run multi-layer local release verification",
      command: process.execPath,
      args: verifyArgs,
      cwd: rootDir,
    });
  }

  return {
    outDir: resolvedOut,
    profilePath: resolvedProfile,
    steps,
  };
}

function recommendedScanCacheEntries(outDir) {
  try {
    const listPath = path.join(outDir, "pheno-list.json");
    const parsed = JSON.parse(fs.readFileSync(listPath, "utf8"));
    const count = Array.isArray(parsed) ? parsed.length : 0;
    return Math.max(400, count * 2 + 32);
  } catch {
    return 400;
  }
}

function runStep(step, env) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    console.log(`\n==> [${step.id}] ${step.label}`);
    const child = spawn(step.command, step.args, {
      cwd: step.cwd,
      env,
      stdio: "inherit",
    });
    child.on("error", reject);
    child.on("close", (code) => {
      const secs = ((performance.now() - started) / 1000).toFixed(1);
      if (code === 0) {
        console.log(`<== [${step.id}] completed in ${secs}s`);
        resolve();
      } else {
        reject(new Error(`Step "${step.id}" failed with exit code ${code} after ${secs}s`));
      }
    });
  });
}

async function main() {
  const opts = parseIngestArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    return;
  }

  const plan = buildIngestPlan(opts);
  if (opts.dryRun) {
    console.log(JSON.stringify({ mode: "dry-run", ...plan }, null, 2));
    return;
  }

  const started = performance.now();
  for (const step of plan.steps) {
    const env = { ...process.env, PHEWEB_DATA_DIR: plan.outDir };
    if (step.dynamicScanCacheSizing || step.id === "verify-release") {
      const recommended = recommendedScanCacheEntries(plan.outDir);
      const current = Number(env.PHEWEB_SCAN_CACHE_MAX_ENTRIES || "0");
      if (!Number.isFinite(current) || current < recommended) {
        env.PHEWEB_SCAN_CACHE_MAX_ENTRIES = String(recommended);
      }
    }
    await runStep(step, env);
  }

  console.log(
    `\n[ingest-gwas-ssf] Pipeline finished cleanly in ${((performance.now() - started) / 1000).toFixed(1)}s -> ${plan.outDir}`,
  );
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  await main();
}
