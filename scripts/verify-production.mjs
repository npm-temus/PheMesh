import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createLocalFixture, TRAIT, ANCESTRY, VARIANT, REGION, LABEL, ROWS, ENCODED_GENES } from "./smoke/fixture.mjs";
import { request } from "./smoke/http.mjs";
import { verifyInteractions } from "./smoke/verify-interactions.mjs";
import { verifyComparisons } from "./smoke/verify-comparisons.mjs";
import { verifyPheweb2Api } from "./smoke/verify-pheweb2-api.mjs";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function unusedPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export async function startSmokeServer(dataRoot, scratch, config = {}) {
  const port = await unusedPort();
  const origin = `http://127.0.0.1:${port}`;
  const configFile = path.join(scratch, "upstreams.json");
  const auditFile = path.join(scratch, "unexpected-network.log");
  await fs.writeFile(auditFile, "");
  await fs.writeFile(configFile, JSON.stringify({ auditFile, ...config }));
  const child = spawn(process.execPath, ["--import", path.join(project, "scripts/smoke/upstream-preload.mjs"), path.join(project, ".next/standalone/server.js")], {
    cwd: project,
    env: {
      ...process.env, NODE_ENV: "production", NODE_OPTIONS: "", HOSTNAME: "127.0.0.1", PORT: String(port),
      NEXT_TELEMETRY_DISABLED: "1", PHEWEB_DATA_DIR: dataRoot,
      PHEWEB_SCAN_CACHE_DIR: path.join(scratch, "cache"), PHEWEB_SMOKE_CONFIG: configFile,
      EXPORTS_ENABLED: "true",
      REGION_ANNOTATIONS_ENABLED: "false", VARIANT_LOOKUPS_ENABLED: "false",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  const capture = (chunk) => { logs = (logs + chunk).slice(-100_000); };
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  const closed = new Promise((resolve) => child.once("exit", resolve));
  async function stop() {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    await Promise.race([closed, wait(5000)]);
    if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await closed; }
  }
  try {
    const deadline = Date.now() + 30_000;
    for (;;) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Production server exited early\n${logs}`);
      try {
        // /api/health deliberately reports local readiness, so it cannot be the
        // startup condition for the absent/invalid-local-data scenarios.
        const response = await fetch(`${origin}/`, { redirect: "manual", signal: AbortSignal.timeout(1000) });
        await response.body?.cancel();
        if (response.status === 200) break;
      } catch { /* Startup has not opened its socket yet. */ }
      if (Date.now() > deadline) throw new Error(`Production server did not start\n${logs}`);
      await wait(100);
    }
  } catch (error) { await stop(); throw error; }
  return { origin, stop, logs: () => logs, auditFile };
}

function readyPage(result, expected, route) {
  assert.equal(result.response.status, 200, `${route}: HTTP ${result.response.status}`);
  assert(!result.markup.includes('id="__next_error__"'), `${route}: framework error document`);
  assert(!result.markup.includes("Something went wrong"), `${route}: generic error boundary`);
  const text = result.markup.replace(/<[^>]*>/g, "").replace(/&(?:amp|#x27|#39|quot);/g, (entity) => ({ "&amp;": "&", "&#x27;": "'", "&#39;": "'", "&quot;": '"' })[entity]).replace(/\s+/g, " ");
  for (const fragment of expected) assert(text.includes(fragment), `${route}: ready content lacks ${fragment}`);
}

function pageSnapshot(result, family) {
  const serialized = result.text.replaceAll('\\"', '"');
  const body = family ? serialized.slice(serialized.indexOf(`"family":"${family}"`)) : serialized;
  const snapshots = [...new Set(body.match(/snapshot-v1-[a-f0-9]{64}/g) ?? [])];
  if (family) {
    assert(serialized.includes(`"family":"${family}"`), `the ${family} metadata reaches the explorer`);
    assert(snapshots[0], "the resolved explorer snapshot is present");
    return snapshots[0];
  }
  assert.equal(snapshots.length, 1, "one resolved scientific snapshot reaches the explorer");
  return snapshots[0];
}

async function verifyPublicExports(server, dataset) {
  const prefix = `/datasets/${dataset}`;
  const api = `/api/datasets/${dataset}/visualizations`;
  const page = await request(server, `${prefix}/pheno/${TRAIT}`);
  const snapshot = pageSnapshot(page, "filtered-manhattan");
  const regional = await request(server, `/api/datasets/${dataset}/region/association?${new URLSearchParams({ trait: TRAIT, ancestry: "study-cohort", region: REGION })}`);
  const source = JSON.parse(regional.text);
  const plotQuery = new URLSearchParams({ family: "filtered-manhattan", format: "json", scope: "displayed_subset", release: source.releaseId, snapshot, trait: TRAIT, ancestry: "study-cohort", afFilterPreset: "all:all" });
  const exported = await request(server, `${api}/phenotype/export?${plotQuery}`);
  assert.equal(exported.response.status, 200, exported.text);
  const payload = JSON.parse(exported.text);
  assert.equal(payload.metadata.visualization.provenance.datasetId, dataset);
  assert.equal(payload.metadata.visualization.provenance.snapshotId, snapshot);
  assert.equal(payload.rows.find((row) => row.variant_id === VARIANT).af, 0.8);
  assert(payload.metadata.visualization.provenance.sources.length > 0, "public export retains actual source receipts");
  plotQuery.set("scope", "source_rows");
  const ranges = await request(server, `${api}/phenotype/export?${plotQuery}`);
  assert.equal(ranges.response.status, 200, ranges.text);
  const rangeRows = JSON.parse(ranges.text).rows;
  assert(rangeRows.length > 0, "source summary ranges are exported rather than empty density bins");
  assert(rangeRows.every((row) => row.count === null), "source range counts remain unknown");
  plotQuery.delete("snapshot");
  assert.equal((await request(server, `${api}/phenotype/export?${plotQuery}`)).response.status, 409, "legacy exports cannot silently change scientific identity");
  plotQuery.set("snapshot", `snapshot-v1-${"0".repeat(64)}`);
  assert.equal((await request(server, `${api}/phenotype/export?${plotQuery}`)).response.status, 409, "stale evidence is rejected");
  const regionQuery = new URLSearchParams({ format: "json", scope: "source_rows", release: source.releaseId, snapshot: source.snapshotId, trait: TRAIT, ancestry: "study-cohort", region: REGION });
  const regionExport = await request(server, `${api}/region/export?${regionQuery}`);
  assert.equal(regionExport.response.status, 200, regionExport.text);
  assert.equal(JSON.parse(regionExport.text).rows.length, ROWS.length);
  const variantPage = await request(server, `${prefix}/variant/${encodeURIComponent(VARIANT)}`);
  const phewasQuery = new URLSearchParams({ format: "json", scope: "source_rows", release: source.releaseId, snapshot: pageSnapshot(variantPage), variant: VARIANT });
  const phewas = await request(server, `${api}/phewas/export?${phewasQuery}`);
  assert.equal(phewas.response.status, 200, phewas.text);
  assert.equal(JSON.parse(phewas.text).metadata.visualization.provenance.datasetId, dataset);
}

async function verifyPublic(server, mgiBiovuFailure = "invalid") {
  for (const [dataset, build, name, label] of [
    ["ukb-topmed", "GRCh38", "UK Biobank TOPMed", LABEL],
    ["ukb-saige", "GRCh37", "UK Biobank HRC", LABEL],
    ["bbj", "GRCh37", "BioBank Japan PheWeb", LABEL],
    ["ckb", "GRCh38", "China Kadoorie Biobank", TRAIT],
    ["tpmi", "GRCh38", "Taiwan Precision Medicine Initiative", LABEL],
    ["estbb", "GRCh38", "Estonian Biobank", LABEL],
    ["koges", "GRCh37", "KoGES (National Biobank of Korea)", LABEL],
    ["qgp", "GRCh37", "Qatar Genome Programme (45 Traits)", LABEL],
  ]) {
    const prefix = `/datasets/${dataset}`;
    for (const [suffix, expected] of [
      ["", ["association results", "Phenotypes", build]], ["/phenotypes", [label]], ["/top-hits", [label]],
      [`/pheno/${TRAIT}`, [label, "Manhattan plot", "Top loci"]],
      [`/variant/${encodeURIComponent(VARIANT)}`, ["1:400", "Phenotype"]],
      ["/gene/SMOKE1", ["SMOKE1", label]],
      [`/region/${TRAIT}/${encodeURIComponent(REGION)}`, [label, build]],
      ["/about", [name, build]],
    ]) {
      const route = prefix + suffix;
      const result = await request(server, route);
      readyPage(result, expected, route);
      if (suffix.startsWith("/pheno/")) {
        assert(result.markup.includes(`<title>${label}`), "native phenotype metadata");
        assert.match(result.markup, /id="plot-heading"/, "ready plot, not an unavailable notice");
      }
      if (suffix.startsWith("/region/")) assert.match(result.markup, /data-regional-plot/, "ready regional renderer");
    }
    const query = new URLSearchParams({ trait: TRAIT, ancestry: "study-cohort", region: REGION });
    const result = await request(server, `/api/datasets/${dataset}/region/association?${query}`);
    assert.equal(result.response.status, 200, result.text);
    const body = JSON.parse(result.text);
    assert.equal(body.status, "ready");
    assert.equal(body.trait, TRAIT);
    assert.match(body.releaseId, new RegExp(`^public-${dataset}-`));
    assert.equal(body.rows.find((row) => row[0] === 400)?.[6], 0.8, "public regional AF is never folded");
    const search = await request(server, `/api/datasets/${dataset}/search/autocomplete?q=SMOKE1`);
    assert.equal(search.response.status, 200, search.text);
    assert.equal(JSON.parse(search.text).suggestions[0].href, `${prefix}/gene/SMOKE1`);
    await verifyPublicExports(server, dataset);
    for (const suffix of ["/unknown", "/pheno", "/pheno/missing-source", "/gene/MISSING", "/variant/not-a-variant", "/variant/1%3A9999%3AA%3AG"]) {
      const result = await request(server, prefix + suffix);
      assert([200, 404].includes(result.response.status), result.text.slice(0, 500));
      assert.match(result.markup, /name="robots" content="noindex"/);
      // After streaming starts, Next supplies the native boundary through RSC;
      // its visible fallback is hydrated by the browser, not rendered by fetch.
      assert(/not found/i.test(result.markup) || result.markup.includes("NEXT_HTTP_ERROR_FALLBACK;404"), `${prefix}${suffix}: missing native not-found outcome`);
      const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      assert.match(result.markup, new RegExp(`<title>[^<]*${escapedName}`), "unmatched metadata retains study identity");
    }
    for (const trait of ["source-down", "source-invalid"]) {
      const result = await request(server, `${prefix}/pheno/${trait}`);
      assert.equal(result.response.status, 200);
      assert(!result.markup.includes("Something went wrong"), "source failures retain an actionable state");
      assert(!result.markup.includes('id="plot-heading"'), "source failure cannot look like a ready plot");
      assert.match(result.markup, /Source unavailable|Source data issue|Source data invalid|source_invalid|Source not supplied|unavailable/i);
      assert.match(result.markup, /Try again/, "source failures offer a retry");
      assert.match(result.markup, /Choose another dataset/, "source failures offer a study switch");
    }
  }
  for (const [dataset, build, name] of [
    ["cartagene", "GRCh38", "CARTaGENE Quebec"],
    ["estbb-ukb-nmr", "GRCh38", "EstBB-UKBB NMR Metabolomics"],
  ]) {
    const prefix = `/datasets/${dataset}`;
    readyPage(await request(server, prefix), ["association results", "Phenotypes", build], prefix);
    readyPage(await request(server, `${prefix}/phenotypes`), [LABEL], `${prefix}/phenotypes`);
    readyPage(await request(server, `${prefix}/about`), [name, build], `${prefix}/about`);
  }
  for (const [dataset, name] of [["mgi-biovu", "MGI BioVU Labs Meta"]]) {
    for (const suffix of ["/phenotypes", `/pheno/${TRAIT}`]) {
      const route = `/datasets/${dataset}${suffix}`;
      const result = await request(server, route);
      readyPage(result, [name, mgiBiovuFailure === "unavailable" ? "Source unavailable" : "Source data issue", "Try again", "Continue with another dataset"], `${route}: source-specific failure`);
      assert(!result.markup.includes('id="plot-heading"'), "bad sources never render a ready plot");
      if (suffix.startsWith("/pheno/")) assert(result.markup.includes(`<title>${name}`), "metadata falls back to study title");
    }
    // Informational pages have no dependency on the failing catalog.
    readyPage(await request(server, `/datasets/${dataset}/about`), [name], "source-independent about page");
  }
  assert.equal((await request(server, "/datasets/ukb-neale")).response.status, 404);
  assert.equal((await request(server, "/datasets/unknown-study")).response.status, 404);
}

async function verifyPheweb2(server) {
  const prefix = "/datasets/clsa";
  for (const [suffix, expected] of [
    ["", ["Canadian Longitudinal Study on Aging", "Analysis groups", "GRCh38"]],
    ["/phenotypes", [LABEL]], ["/top-hits", [LABEL, "Analysis group"]],
    [`/pheno/${TRAIT}?ancestry=european-female`, [LABEL, "Manhattan plot", "Top loci", "European ancestry · Female"]],
    [`/variant/${encodeURIComponent(VARIANT)}`, ["analysis group", "not independent replications"]],
    ["/gene/SMOKE1", ["SMOKE1", LABEL, "Analysis group"]],
    [`/region/${TRAIT}/${encodeURIComponent(REGION)}?ancestry=european-female`, [LABEL, "European ancestry · Female"]],
  ]) {
    const route = prefix + suffix, result = await request(server, route);
    readyPage(result, expected, route);
    if (suffix.startsWith("/pheno/")) assert.match(result.markup, /id="plot-heading"/, "PheWeb 2 plot is ready");
    if (suffix.startsWith("/region/")) assert.match(result.markup, /data-regional-plot/, "PheWeb 2 region is ready");
  }
  const query = new URLSearchParams({ trait: TRAIT, ancestry: "european-female", region: REGION });
  const regional = await request(server, `/api/datasets/clsa/region/association?${query}`);
  assert.equal(regional.response.status, 200, regional.text);
  assert.equal(JSON.parse(regional.text).ancestry, "european-female");
  const search = await request(server, "/api/datasets/clsa/search/autocomplete?q=SMOKE1");
  assert.equal(search.response.status, 200, search.text);
  assert.equal(JSON.parse(search.text).suggestions[0].href, "/datasets/clsa/gene/SMOKE1");

  // UKB Imaging (PheWeb 2 with `both` sex token, CSA/AFR/EAS/EUR strata, and gated interactions).
  const imagingPrefix = "/datasets/ukb-imaging";
  for (const [suffix, expected] of [
    ["", ["UKB Imaging Atlas", "Analysis groups", "GRCh38"]],
    ["/phenotypes", [LABEL]], ["/top-hits", [LABEL, "Analysis group"]],
    [`/pheno/${TRAIT}?ancestry=csa-both`, [LABEL, "Manhattan plot", "Top loci", "Central/South Asian ancestry · All sexes"]],
    [`/variant/${encodeURIComponent(VARIANT)}`, ["analysis group", "not independent replications"]],
    ["/gene/SMOKE1", ["SMOKE1", LABEL, "Analysis group"]],
    [`/region/${TRAIT}/${encodeURIComponent(REGION)}?ancestry=csa-both`, [LABEL, "Central/South Asian ancestry · All sexes"]],
    ["/about", ["UKB Imaging Atlas", "Public · PheWeb 2", "GRCh38"]],
    ["/interactions", ["Interaction analyses are not published by UKB Imaging Atlas"]],
  ]) {
    const route = imagingPrefix + suffix, result = await request(server, route);
    readyPage(result, expected, route);
    if (suffix.startsWith("/pheno/")) assert.match(result.markup, /id="plot-heading"/, "UKB Imaging plot is ready");
    if (suffix.startsWith("/region/")) assert.match(result.markup, /data-regional-plot/, "UKB Imaging region is ready");
  }
  const imagingRegional = await request(server, `/api/datasets/ukb-imaging/region/association?${new URLSearchParams({ trait: TRAIT, ancestry: "csa-both", region: REGION })}`);
  assert.equal(imagingRegional.response.status, 200, imagingRegional.text);
  assert.equal(JSON.parse(imagingRegional.text).ancestry, "csa-both");
  const imagingSearch = await request(server, "/api/datasets/ukb-imaging/search/autocomplete?q=SMOKE1");
  assert.equal(imagingSearch.response.status, 200, imagingSearch.text);
  assert.equal(JSON.parse(imagingSearch.text).suggestions[0].href, "/datasets/ukb-imaging/gene/SMOKE1");
}

async function verifyFinngen(server) {
  for (const [dataset, name] of [
    ["finngen-r13", "FinnGen R13"],
    ["finngen-mvp-ukbb", "FinnGen-MVP-UKBB Meta-Analysis"],
  ]) {
    const prefix = `/datasets/${dataset}`;
    for (const [suffix, expected] of [
      ["", ["association results", "Phenotypes", "GRCh38"]],
      ["/phenotypes", [LABEL]],
      ["/top-hits", [`Cross-phenotype top hits are not published by ${name}`]],
      [`/pheno/${TRAIT}`, [LABEL, "Manhattan plot", "Top loci"]],
      [`/variant/${encodeURIComponent(VARIANT)}`, ["1:400", "Phenotype"]],
      ["/gene/SMOKE1", ["SMOKE1", LABEL]],
      [`/region/${TRAIT}/${encodeURIComponent(REGION)}`, [LABEL, "GRCh38"]],
      ["/about", [name, "Public · FinnGen", "GRCh38"]],
    ]) {
      const route = prefix + suffix;
      const result = await request(server, route);
      readyPage(result, expected, route);
      if (suffix.startsWith("/pheno/")) {
        assert(result.markup.includes(`<title>${LABEL}`), "native FinnGen phenotype metadata");
        assert.match(result.markup, /id="plot-heading"/, "ready FinnGen plot");
      }
      if (suffix.startsWith("/region/")) assert.match(result.markup, /data-regional-plot/, "ready FinnGen regional renderer");
    }
    const query = new URLSearchParams({ trait: TRAIT, ancestry: "study-cohort", region: REGION });
    const regional = await request(server, `/api/datasets/${dataset}/region/association?${query}`);
    assert.equal(regional.response.status, 200, regional.text);
    const body = JSON.parse(regional.text);
    assert.equal(body.status, "ready");
    assert.equal(body.trait, TRAIT);
    assert.match(body.releaseId, new RegExp(`^public-${dataset}-`));
    assert.equal(body.rows.find((row) => row[0] === 400)?.[6], 0.8, "FinnGen string AF parses unfolded");
    const search = await request(server, `/api/datasets/${dataset}/search/autocomplete?q=SMOKE1`);
    assert.equal(search.response.status, 200, search.text);
    assert.equal(JSON.parse(search.text).suggestions[0].href, `${prefix}/gene/SMOKE1`);
    await verifyPublicExports(server, dataset);
    for (const trait of ["source-down", "source-invalid"]) {
      const result = await request(server, `${prefix}/pheno/${trait}`);
      assert.equal(result.response.status, 200);
      assert(!result.markup.includes("Something went wrong"), "FinnGen source failure retains an actionable state");
      assert(!result.markup.includes('id="plot-heading"'), "FinnGen source failure cannot look like a ready plot");
    }
  }
}

async function verifyGlobalSearch(server, expectLocalReady = false) {
  const expectedDatasetCount = expectLocalReady ? 20 : 19;
  const directory = await request(server, "/search");
  readyPage(
    directory,
    [
      "Search all datasets",
      `all ${expectedDatasetCount} datasets`,
      "FinnGen R13",
      "UKB Imaging Atlas",
      "Pan-UK Biobank African (AFR)",
      "HELIOS Singapore Metabolomics (SG10K)",
    ],
    "/search",
  );
  const allAbout = await request(server, "/about/all");
  readyPage(
    allAbout,
    ["About PheMesh", "Federated platform overview", "Connected datasets", "Authors, affiliations and citation"],
    "/about/all",
  );
  // Pan-UKBB and EBI GWAS-SSF Cloud Tabix trait and gene routes render clean regional-mode guidance instead of 404.
  const panPheno = await request(server, "/datasets/pan-ukbb-afr/pheno/phecode-250.2-both_sexes");
  readyPage(panPheno, ["Cloud Tabix Archive", "phecode-250.2-both_sexes"], "/datasets/pan-ukbb-afr/pheno/phecode-250.2-both_sexes");
  const panGene = await request(server, "/datasets/pan-ukbb-afr/gene/TCF7L2");
  readyPage(panGene, ["Cloud Tabix Archive", "TCF7L2"], "/datasets/pan-ukbb-afr/gene/TCF7L2");
  const heliosHome = await request(server, "/datasets/helios-sg");
  readyPage(heliosHome, ["HELIOS Singapore Metabolomics (SG10K)", "GRCh38"], "/datasets/helios-sg");
  const heliosPhenos = await request(server, "/datasets/helios-sg/phenotypes");
  readyPage(heliosPhenos, ["GCST90557882", "Myristoyl dihydrosphingomyelin"], "/datasets/helios-sg/phenotypes");
  const heliosPheno = await request(server, "/datasets/helios-sg/pheno/GCST90557882");
  readyPage(
    heliosPheno,
    ["Cloud Tabix Archive", "NHGRI-EBI GWAS Catalog HTTPS", "GCST90557882"],
    "/datasets/helios-sg/pheno/GCST90557882",
  );
  const heliosGene = await request(server, "/datasets/helios-sg/gene/SPTLC3");
  readyPage(
    heliosGene,
    ["Cloud Tabix Archive", "NHGRI-EBI GWAS Catalog HTTPS", "SPTLC3"],
    "/datasets/helios-sg/gene/SPTLC3",
  );
  const heliosAbout = await request(server, "/datasets/helios-sg/about");
  readyPage(heliosAbout, ["HELIOS Singapore Metabolomics (SG10K)", "Cloud Tabix", "GRCh38"], "/datasets/helios-sg/about");
  if (expectLocalReady) {
    assert(directory.markup.includes('id="dataset-local"'), "mounted local dataset appears in /search directory");
  } else {
    assert(!directory.markup.includes('id="dataset-local"'), "unmounted local dataset is omitted from /search directory");
  }

  // Fan-out text search across all 15 public cohorts (plus local when mounted).
  const geneSearch = await request(server, "/search?q=SMOKE1");
  readyPage(geneSearch, ["Results by dataset", "SMOKE1"], "/search?q=SMOKE1");
  for (const id of [
    "ukb-topmed", "ukb-saige", "finngen-r13", "estbb", "cartagene", "estbb-ukb-nmr",
    "mgi-biovu", "clsa", "ukb-imaging", "finngen-mvp-ukbb", "tpmi", "bbj", "ckb", "koges", "qgp",
  ]) {
    assert(geneSearch.text.includes(`/datasets/${id}/gene/SMOKE1`), `/search?q=SMOKE1 should match ${id}`);
  }
  if (expectLocalReady) {
    assert(geneSearch.text.includes('href="/gene/SMOKE1"') || geneSearch.text.includes('\\"/gene/SMOKE1\\"'), "global search includes local gene hit");
  } else {
    assert(!geneSearch.markup.includes('id="dataset-local"'), "unmounted local dataset is omitted from /search results");
  }

  // Fan-out typed variant lookup across all 15 public cohorts (verifying variant endpoints across PheWeb 1, PheWeb 2, and FinnGen).
  const variantSearch = await request(server, `/search?q=${encodeURIComponent(VARIANT)}`);
  readyPage(variantSearch, ["Results by dataset", VARIANT], `/search?q=${VARIANT}`);
  for (const id of ["ukb-topmed", "tpmi", "clsa", "ukb-imaging", "finngen-r13", "finngen-mvp-ukbb"]) {
    assert(variantSearch.text.includes(`/datasets/${id}/variant/`), `/search?q=${VARIANT} should resolve ${id}`);
  }
}

async function verifyHealthAndSecurityHeaders(server, scenario) {
  const health = await request(server, "/api/health");
  const body = JSON.parse(health.text);
  assert.match(health.response.headers.get("cache-control") ?? "", /no-store/, "/api/health is never cached");
  if (scenario === "valid") {
    assert.equal(health.response.status, 200, `/api/health valid: ${health.text}`);
    assert.deepEqual(body, { ok: true, ready: true });
  } else {
    assert.equal(health.response.status, 503, `/api/health ${scenario}: ${health.text}`);
    assert.deepEqual(body, { ok: false, ready: false, code: "no_valid_release" });
    assert.equal(health.response.headers.get("retry-after"), "5");
  }
  const home = await request(server, "/");
  assert.equal(home.response.status, 200, "/ renders");
  for (const [label, res] of [["/api/health", health.response], ["/", home.response]]) {
    assert.equal(res.headers.get("x-powered-by"), null, `${label}: X-Powered-By must be absent`);
    assert.equal(res.headers.get("permissions-policy"), "camera=(), microphone=(), geolocation=()", `${label}: Permissions-Policy header`);
    assert.equal(res.headers.get("strict-transport-security"), "max-age=63072000; includeSubDomains", `${label}: production HSTS header`);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff", `${label}: nosniff header`);
    assert.equal(res.headers.get("x-frame-options"), "DENY", `${label}: X-Frame-Options header`);
  }
}

export async function verifyLocal(server) {
  for (const route of ["/local", "/phenotypes", "/top-hits", `/pheno/${TRAIT}`, `/variant/${encodeURIComponent(VARIANT)}`, "/gene/SMOKE1", `/region/${TRAIT}/${encodeURIComponent(REGION)}`]) {
    const result = await request(server, route);
    readyPage(result, [route === "/local" ? "Explore Synthetic smoke cohort" : route.includes("variant") ? "1:400" : LABEL], route);
    if (route.startsWith("/pheno/")) assert.match(result.markup, /id="plot-heading"/, "ready local Manhattan plot");
    if (route.startsWith("/variant/")) assert.match(result.markup, /aria-label="Association results"/, "ready local association results");
    if (route.startsWith("/region/")) assert.match(result.markup, /data-regional-plot/, "ready local regional renderer");
  }
  for (const gene of ENCODED_GENES) {
    const route = `/gene/${encodeURIComponent(gene)}`;
    const result = await request(server, route);
    readyPage(result, [gene, LABEL], route);
    assert(result.markup.includes(`<title>${gene} · PheMesh</title>`), `${route}: decoded metadata identity`);
    assert(result.markup.includes(`<h1`) && result.markup.includes(gene), `${route}: decoded body identity`);
  }
  const query = new URLSearchParams({ trait: TRAIT, ancestry: ANCESTRY, region: REGION });
  const region = await request(server, `/api/region/association?${query}`);
  assert.equal(region.response.status, 200, region.text);
  assert.equal(region.response.headers.get("cache-control"), "private, no-store", "local regional API uses PRIVATE_NO_STORE");
  assert.match(region.response.headers.get("vary") ?? "", /cookie/i, "local regional API varies on Cookie");
  const source = JSON.parse(region.text);
  assert.equal(source.count, 6);
  assert.equal(source.rows.find((row) => row[0] === 400)?.[6], 0.8);
  const filter = "all:custom:0.79:0.81";
  const pageQuery = new URLSearchParams({ ancestry: ANCESTRY, afFilterPreset: filter, focus: VARIANT });
  const filteredPage = await request(server, `/pheno/${TRAIT}?${pageQuery}`);
  readyPage(filteredPage, [LABEL, "Manhattan plot"], "source AF focused page");
  const snapshot = pageSnapshot(filteredPage, "filtered-manhattan");
  for (const format of ["csv", "tsv", "json"]) {
    const exportQuery = new URLSearchParams({ family: "filtered-manhattan", format, scope: "displayed_subset", release: source.releaseId, snapshot, trait: TRAIT, ancestry: ANCESTRY, afFilterPreset: filter });
    const result = await request(server, `/api/visualizations/phenotype/export?${exportQuery}`);
    assert.equal(result.response.status, 200, result.text);
    assert.equal(result.response.headers.get("cache-control"), "private, no-store", `local ${format} export uses PRIVATE_NO_STORE`);
    assert.match(result.response.headers.get("vary") ?? "", /cookie/i, `local ${format} export varies on Cookie`);
    assert(result.text.includes("1:400:A:G"), `${format}: AF .8 retained`);
    assert(!result.text.includes("1:200:A:G"), `${format}: AF .2 excluded`);
    if (format === "json") {
      const payload = JSON.parse(result.text);
      assert.equal(payload.metadata.scientificParameters.frequencyBasis, "source_af");
      assert.equal(payload.metadata.normalizedState.afFilterPreset, filter);
      assert.equal(payload.rows.length, 1);
      assert.equal(payload.rows[0].af, 0.8, "exported source AF is unchanged");
      assert(payload.metadata.visualization.provenance.sources.length > 0, "local export retains used-file receipts");
    } else {
      const separator = format === "csv" ? "," : "\t";
      const [header, ...rows] = result.text.trimEnd().split(/\r?\n/).map((line) => line.split(separator));
      assert.equal(rows.length, 1, `${format}: exact retained row count`);
      const [row] = rows;
      assert.equal(Number(row[header.indexOf("af")]), 0.8, `${format}: source AF column`);
      assert(result.response.headers.get("content-disposition").includes("0.79-0.81"), "filename retains AF bounds");
    }
    exportQuery.delete("afFilterPreset");
    exportQuery.set("filterPreset", filter);
    assert.equal((await request(server, `/api/visualizations/phenotype/export?${exportQuery}`)).response.status, 400);
  }
  const fullPage = await request(server, `/pheno/${TRAIT}`);
  const seriesMatch = fullPage.text.match(/series-v1-[a-f0-9]{64}/);
  assert(seriesMatch, "the phenotype supplies the independent full-file identity");
  const fullQuery = new URLSearchParams({ trait: TRAIT, ancestry: ANCESTRY, file: seriesMatch[0], format: "json" });
  const manifest = await request(server, `/api/visualizations/series/export?${fullQuery}`);
  assert.equal(manifest.response.status, 200, manifest.text);
  assert.equal(JSON.parse(manifest.text).scope, "complete_supplied_series");
  fullQuery.set("format", "gz");
  const fullResponse = await fetch(`${server.origin}/api/visualizations/series/export?${fullQuery}`);
  assert.equal(fullResponse.status, 200);
  const bytes = Buffer.from(await fullResponse.arrayBuffer());
  assert.equal(bytes.length, JSON.parse(manifest.text).bytes, "stream contains the entire compressed series");
  assert.deepEqual(bytes.subarray(0, 2), Buffer.from([0x1f, 0x8b]));
}

export async function verifyProduction() {
  await fs.access(path.join(project, ".next/standalone/server.js"));
  // Match the Docker image's standalone static-asset installation.
  await fs.cp(path.join(project, ".next/static"), path.join(project, ".next/standalone/.next/static"), { recursive: true });
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "phemesh-production-smoke-"));
  try {
    for (const scenario of ["absent", "invalid", "valid"]) {
      const directory = path.join(scratch, scenario);
      await fs.mkdir(directory, { recursive: true });
      const dataRoot = path.join(directory, "data");
      if (scenario === "invalid") {
        await fs.mkdir(dataRoot);
        await fs.writeFile(path.join(dataRoot, "dataset.json"), "{");
      } else if (scenario === "valid") await createLocalFixture(dataRoot);
      const mgiBiovuFailure = scenario === "absent" ? "unavailable" : "invalid";
      const server = await startSmokeServer(dataRoot, directory, { mgiBiovuFailure });
      try {
        await verifyHealthAndSecurityHeaders(server, scenario);
        if (scenario !== "valid") {
          const home = await request(server, "/");
          readyPage(
            home,
            ["PheMesh", "Search all datasets", "all 19 datasets", "UK Biobank TOPMed", "All datasets (19 biobanks)"],
            "unmounted all-datasets overview",
          );
          assert(!home.markup.includes("No local dataset"), "unmounted root defaults to All datasets status");
          assert(!home.markup.includes('id="dataset-local"'), "unmounted root directory omits local dataset");
          assert(!home.markup.includes('label="Local release"'), "unmounted selector omits Local release optgroup");
          assert(!home.markup.includes('value="local"'), "unmounted selector omits local dataset option");
          assert.match(home.markup, /<option[^>]*value="all-datasets"[^>]*selected/, "unmounted root selects All datasets by default");
        } else {
          const home = await request(server, "/");
          readyPage(
            home,
            ["PheMesh", "Search all datasets", "all 20 datasets", "Synthetic smoke cohort", "All datasets (20 biobanks)"],
            "mounted all-datasets overview",
          );
          assert(home.markup.includes('id="dataset-local"'), "mounted root directory includes local dataset");
          assert(home.markup.includes('href="/local"'), "mounted root directory links local dataset to /local");
          assert(home.markup.includes('label="Local release"'), "mounted selector includes Local release optgroup");
          assert(home.markup.includes('value="local"'), "mounted selector includes local dataset option");
          assert.match(home.markup, /<option[^>]*value="all-datasets"[^>]*selected/, "mounted root selects All datasets by default");

          const localHome = await request(server, "/local");
          readyPage(localHome, ["Explore Synthetic smoke cohort", "Local dataset", "All datasets (20 biobanks)"], "mounted local overview");
          assert.match(localHome.markup, /<option[^>]*value="local"[^>]*selected/, "mounted /local selects local dataset");
        }
        await verifyPublic(server, mgiBiovuFailure);
        await verifyPheweb2(server);
        await verifyFinngen(server);
        await verifyGlobalSearch(server, scenario === "valid");
        await verifyInteractions(server);
        await verifyComparisons(server, scenario);
        if (scenario === "valid") {
          await verifyLocal(server);
          await verifyPheweb2Api(server);
        }
        assert.equal(await fs.readFile(server.auditFile, "utf8"), "", "no unfixture outbound requests");
        console.log(`ok production HTTP smoke: ${scenario} local data, 20 datasets (PheWeb 1 / PheWeb 2 / FinnGen / Cloud Tabix)`);
      } catch (error) {
        throw new Error(`${scenario}: ${error.message}\n${server.logs()}`, { cause: error });
      } finally { await server.stop(); }
    }
  } finally { await fs.rm(scratch, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await verifyProduction();
}
