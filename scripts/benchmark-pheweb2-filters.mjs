#!/usr/bin/env node
/**
 * Reproduce strongest-100k filter timings and prepared-read admission on an
 * isolated synthetic release. Run with the repository's Node 22 runtime.
 * Optional --api-source <snapshot.ts> compares an earlier API implementation
 * against the current dependencies and binner without modifying the checkout.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { createLocalFixture, TRAIT, ANCESTRY } from "./smoke/fixture.mjs";

if (process.argv.includes("--help")) {
  console.log("Usage: node scripts/benchmark-pheweb2-filters.mjs [--api-source snapshot.ts]\nUses a temporary synthetic 100,000-row release; requires Node 22.");
  process.exit(0);
}
if (Number(process.versions.node.split(".")[0]) !== 22) {
  throw new Error("Use the repository's Node 22 runtime (.nvmrc) for comparable measurements.");
}
const sourceArgument = process.argv.indexOf("--api-source");
if (process.argv.length > (sourceArgument === 2 && process.argv[3] ? 4 : 2)) {
  throw new Error("Expected only --api-source <snapshot.ts>, or no arguments.");
}
const root = fileURLToPath(new URL("../", import.meta.url));
const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "pheweb2-filter-benchmark-"));
const priorDataDirectory = process.env.PHEWEB_DATA_DIR;
const round = value => Number(value.toFixed(3));
const measure = async operation => {
  const start = performance.now();
  const value = await operation();
  return { ms: round(performance.now() - start), value };
};
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

try {
  const dataDirectory = path.join(scratch, "data");
  await createLocalFixture(dataDirectory);
  const rows = Array.from({ length: 100_000 }, (_, index) => [
    String(Math.floor(index / 5000) + 1), index % 5000 + 1,
    "A", index % 4 === 0 ? "AT" : "G",
    10 ** -(2.137 + (index % 91) / 13), (index % 997 + 1) / 1000,
    -.12, .03, `rs${index + 1}`, "SYNTHETIC", "ADD", 1000,
  ].join("\t"));
  const header = "chrom\tpos\tref\talt\tpval\taf\tbeta\tsebeta\trsids\tnearest_genes\ttest\tn_samples";
  await fs.writeFile(path.join(dataDirectory, "release", "best_of_pheno", TRAIT), gzipSync([header, ...rows, ""].join("\n")));
  process.env.PHEWEB_DATA_DIR = dataDirectory;
  const jiti = createJiti(import.meta.url, {
    alias: { "server-only": path.join(root, "node_modules/server-only/empty.js"), "@": path.join(root, "src") },
  });
  let apiFile = path.join(root, "src/lib/pheweb/pheweb2-api.ts");
  if (sourceArgument >= 0) {
    const source = await fs.readFile(path.resolve(process.argv[sourceArgument + 1]), "utf8");
    apiFile = path.join(scratch, "api-snapshot.ts");
    await fs.writeFile(apiFile, source.replaceAll('from "./', `from "${root}/src/lib/pheweb/`));
  }
  const { getCatalog } = jiti(path.join(root, "src/lib/pheweb/catalog.ts"));
  const { clearPheweb2ApiCache, loadPheweb2ApiResource: load } = jiti(apiFile);
  getCatalog(); // Exclude catalog initialization from filter measurements.
  const resource = ["phenotypes", TRAIT, ANCESTRY, "filter"];
  const filter = query => load(resource, new URLSearchParams(query));
  const queries = Array.from({ length: 12 }, (_, index) => new URLSearchParams({
    min_maf: String(.01 + index * .005), max_maf: String(.49 - index * .005), indel: ["both", "false", "true"][index % 3],
  }).toString());
  clearPheweb2ApiCache();
  const cold = await measure(() => filter(""));
  const distinct = [];
  const signatures = [digest(cold.value.data)];
  for (const query of queries) {
    const measured = await measure(() => filter(query));
    assert.equal(measured.value.status, 200);
    distinct.push(measured.ms);
    signatures.push(digest(measured.value.data));
  }
  const repeated = await measure(() => filter(queries[0]));
  assert.equal(digest(repeated.value.data), signatures[1]);

  clearPheweb2ApiCache();
  // Enter the file jobs before requesting an uncached prepared response.
  const burst = Array.from({ length: 8 }, (_, index) => filter(`min_maf=${.001 + index * .001}`)
    .then(() => 200, error => error.status ?? error.message));
  const admissionDeadline = performance.now() + 5000;
  for (;;) {
    const filterSymbol = Object.getOwnPropertySymbols(globalThis).find(symbol => symbol.description?.startsWith("pheweb.pheweb2-filters."));
    const filtered = filterSymbol === undefined ? undefined : Reflect.get(globalThis, filterSymbol);
    const prepared = Reflect.get(globalThis, Symbol.for("pheweb.pheweb2-api-files.v2"));
    if (filtered ? filtered.pending.size === 4 : prepared?.pending.size === 8) break;
    if (performance.now() > admissionDeadline) throw new Error("Filter burst did not saturate admission.");
    await setImmediate();
  }
  const prepared = await measure(() => load(["phenotypes", TRAIT, ANCESTRY, "manhattan"], new URLSearchParams())
    .then(response => ({ status: response.status }), error => ({ status: error.status ?? 500, code: error.code })));
  const burstStatuses = await Promise.all(burst);
  const sorted = [...distinct].sort((a, b) => a - b);
  console.log(JSON.stringify({
    runtime: process.version,
    rows: rows.length,
    coldFilterMs: cold.ms,
    distinctFilters: { count: distinct.length, medianMs: round((sorted[5] + sorted[6]) / 2), totalMs: round(distinct.reduce((sum, ms) => sum + ms, 0)), eachMs: distinct },
    repeatedFilterMs: repeated.ms,
    preparedDuringFilterBurst: { ...prepared.value, ms: prepared.ms, filterStatuses: burstStatuses },
    outputSha256: digest(signatures),
    scope: "Synthetic local functions; excludes fixture/catalog/module initialization, HTTP, authentication and rendering. Each run uses a fresh process and temporary release.",
  }, null, 2));
} finally {
  if (priorDataDirectory === undefined) delete process.env.PHEWEB_DATA_DIR;
  else process.env.PHEWEB_DATA_DIR = priorDataDirectory;
  await fs.rm(scratch, { recursive: true, force: true });
}
