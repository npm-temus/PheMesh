import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { createJiti } from "jiti";

const USAGE = "Usage: npm run prepare:plots -- [trait] [--qq] [--concurrency <1-16>] [--phenocodes <a,b,...>]";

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
    if (!fs.existsSync(file)) continue;
    const parsed = parseEnv(fs.readFileSync(file, "utf8"));
    for (const [key, value] of Object.entries(parsed)) {
      if (process.env[key] === undefined && value !== undefined) {
        process.env[key] = value;
      }
    }
  }
}

export function parsePreparePlotsArgs(argv) {
  let includeQq = false;
  let concurrency = 1;
  let trait;
  let phenocodes;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--qq") {
      includeQq = true;
      continue;
    }
    if (arg === "--concurrency" || arg.startsWith("--concurrency=")) {
      const raw = arg.includes("=") ? arg.slice("--concurrency=".length) : argv[++i];
      const parsed = Number(raw);
      if (!raw || !Number.isInteger(parsed) || parsed < 1 || parsed > 16) {
        throw new Error(`--concurrency must be an integer between 1 and 16.\n${USAGE}`);
      }
      concurrency = parsed;
      continue;
    }
    if (arg === "--phenocodes" || arg.startsWith("--phenocodes=")) {
      const raw = arg.includes("=") ? arg.slice("--phenocodes=".length) : argv[++i];
      const list = (raw || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (list.length === 0) {
        throw new Error(`--phenocodes requires at least one comma-separated phenocode.\n${USAGE}`);
      }
      phenocodes = list;
      continue;
    }
    if (arg.startsWith("--")) {
      throw new Error(`Unknown option: ${arg}\n${USAGE}`);
    }
    if (trait !== undefined) {
      throw new Error(USAGE);
    }
    trait = arg;
  }

  return { includeQq, concurrency, trait, phenocodes };
}

export function partitionRoundRobin(items, workerCount) {
  const buckets = Array.from({ length: Math.max(1, Math.min(workerCount, items.length)) }, () => []);
  items.forEach((item, index) => {
    buckets[index % buckets.length].push(item);
  });
  return buckets;
}

function runWorker(scriptPath, phenocodes, includeQq, workerIndex, totalWorkers) {
  return new Promise((resolve, reject) => {
    const workerArgs = [
      scriptPath,
      ...(includeQq ? ["--qq"] : []),
      "--concurrency",
      "1",
      "--phenocodes",
      phenocodes.join(","),
    ];
    const child = spawn(process.execPath, workerArgs, {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        // Prevent parallel warming workers from silently dropping disk snapshots on `.scan-cache.lock` contention.
        PHEWEB_SCAN_CACHE_WAIT_LOCK_MS: process.env.PHEWEB_SCAN_CACHE_WAIT_LOCK_MS || "15000",
      },
    });
    const prefix = `[w${workerIndex + 1}/${totalWorkers}] `;
    const forward = (stream, target) => {
      let buf = "";
      stream.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (line.length > 0) target.write(`${prefix}${line}\n`);
        }
      });
      stream.on("end", () => {
        if (buf.length > 0) target.write(`${prefix}${buf}\n`);
      });
    };
    forward(child.stdout, process.stdout);
    forward(child.stderr, process.stderr);
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Worker ${workerIndex + 1} exited with code ${code}`));
    });
  });
}

async function main() {
  const { includeQq, concurrency, trait, phenocodes } = parsePreparePlotsArgs(process.argv.slice(2));
  const root = process.cwd();
  // Match the application's data/cache locations, including .env.local.
  loadEnvFiles(root, process.env.NODE_ENV !== "production");

  const jiti = createJiti(import.meta.url, {
    alias: {
      "server-only": path.join(root, "node_modules/server-only/empty.js"),
      "@": path.join(root, "src"),
    },
  });
  const { getCatalog } = jiti(path.join(root, "src/lib/pheweb/catalog.ts"));
  const { getManhattanScan, getQqScan } = jiti(path.join(root, "src/lib/pheweb/plots.ts"));
  const { configuredDiskScanLimits } = jiti(path.join(root, "src/lib/pheweb/scan-cache.ts"));

  const phenocodeSet = phenocodes ? new Set(phenocodes) : null;
  const rows = getCatalog().series.filter((row) => {
    if (phenocodeSet && !phenocodeSet.has(row.phenocode)) return false;
    if (trait && row.trait !== trait) return false;
    return true;
  });
  if (!rows.length) {
    throw new Error(`No series found for ${trait ?? phenocodes?.join(",") ?? "this release"}`);
  }

  const limits = configuredDiskScanLimits();
  const minSnapshots = rows.length * (includeQq ? 2 : 1);
  let warnedLimit = false;
  if (minSnapshots > limits.entries) {
    warnedLimit = true;
    console.warn(
      `[prepare-plots] Warning: preparing ${rows.length} series will write at least ${minSnapshots} snapshots, exceeding the disk cache limit of ${limits.entries} entries. Earlier snapshots will be evicted; set PHEWEB_SCAN_CACHE_MAX_ENTRIES to increase the limit.`,
    );
  }

  if (concurrency > 1 && rows.length > 1) {
    const started = performance.now();
    const buckets = partitionRoundRobin(
      rows.map((row) => row.phenocode),
      concurrency,
    );
    const scriptPath = fileURLToPath(import.meta.url);
    console.log(
      `[prepare-plots] Warming ${rows.length} series (${includeQq ? "Manhattan + QQ" : "Manhattan"}) across ${buckets.length} workers...`,
    );
    await Promise.all(
      buckets.map((chunk, index) =>
        runWorker(scriptPath, chunk, includeQq, index, buckets.length),
      ),
    );
    console.log(
      `[prepare-plots] Completed ${rows.length} series in ${((performance.now() - started) / 1000).toFixed(1)}s.`,
    );
    return;
  }

  let writtenSnapshots = 0;
  for (const [index, row] of rows.entries()) {
    const start = performance.now();
    const scan = await getManhattanScan(row.phenocode);
    writtenSnapshots += 1;
    if (scan.annotatedVariants > 0) {
      await getManhattanScan(row.phenocode, undefined, "lof");
      await getManhattanScan(row.phenocode, undefined, "nonsyn");
      writtenSnapshots += 2;
    }
    if (includeQq) {
      await getQqScan(row.phenocode);
      writtenSnapshots += 1;
    }
    if (!warnedLimit && writtenSnapshots > limits.entries) {
      warnedLimit = true;
      console.warn(
        `[prepare-plots] Warning: prepared ${writtenSnapshots} snapshots, exceeding the disk cache limit of ${limits.entries} entries. Earlier snapshots are being evicted; set PHEWEB_SCAN_CACHE_MAX_ENTRIES to increase the limit.`,
      );
    }
    console.log(
      `${index + 1}/${rows.length} ${row.phenocode}: ${scan.total.toLocaleString()} variants, ${((performance.now() - start) / 1000).toFixed(2)}s`,
    );
  }
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  await main();
}
