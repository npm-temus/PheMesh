#!/usr/bin/env node
/**
 * Generic, profile-driven 6-layer verification for any local PheMesh release.
 *
 * Layers:
 *   1. Immutable SHA-256 manifest, dataset identity metadata, series readability, λ_GC & warm plot cache.
 *   2. Exact numerical & allele parity vs live NHGRI-EBI GWAS-SSF Cloud Tabix (from profile `ebiParityLoci`).
 *   3. Cell-for-cell matrix.tsv.gz <-> pheno_gz/ parity across all 22 autosomes + full all-trait check.
 *   4. SQLite rsID lookup, HGNC gene-alias resolution, biological gene top-hits, Manhattan & QQ λ_GC parity.
 *   5. Live local-to-public cross-biobank colocalization benchmark (from profile `colocBenchmark`).
 *   6. Optional live Next.js HTTP route & health smoke checks when `--http-base <url>` is supplied.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const USAGE = [
  "Usage: node scripts/verify-local-release.mjs [options]",
  "",
  "Options:",
  "  --profile <path>     Optional cohort profile JSON with verification expectations",
  "  --data-dir <dir>     Local PheMesh release directory (default: $PHEWEB_DATA_DIR or ./data)",
  "  --http-base <url>    Optional running PheMesh base URL (e.g. http://127.0.0.1:3000) for Layer-6 checks",
  "  --skip-ebi           Skip Layer 2 live EBI network parity checks",
  "  --skip-coloc         Skip Layer 5 live local-to-public colocalization check",
  "  --skip-warm-check    Skip warm plot-cache file count check",
  "  --json               Emit only the final JSON report on stdout",
].join("\n");

export function parseVerifyArgs(argv) {
  const opts = {
    profile: null,
    dataDir: null,
    httpBase: null,
    skipEbi: false,
    skipColoc: false,
    skipWarmCheck: false,
    jsonOnly: false,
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
      case "--data-dir":
        opts.dataDir = nextVal();
        break;
      case "--http-base":
        opts.httpBase = nextVal().replace(/\/+$/, "");
        break;
      case "--skip-ebi":
        opts.skipEbi = true;
        break;
      case "--skip-coloc":
        opts.skipColoc = true;
        break;
      case "--skip-warm-check":
        opts.skipWarmCheck = true;
        break;
      case "--json":
        opts.jsonOnly = true;
        break;
      case "--help":
      case "-h":
        opts.help = true;
        return opts;
      default:
        throw new Error(`Unknown option: ${arg}\n\n${USAGE}`);
    }
  }
  return opts;
}

function approxEqual(a, b, relTol = 1e-4, absTol = 1e-5) {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  if (a === b) return true;
  const diff = Math.abs(a - b);
  return diff <= absTol || diff <= relTol * Math.max(Math.abs(a), Math.abs(b));
}

async function main() {
  const opts = parseVerifyArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  const log = (...args) => {
    if (!opts.jsonOnly) console.log(...args);
  };

  const dataDir = path.resolve(ROOT, opts.dataDir || process.env.PHEWEB_DATA_DIR || "./data");
  process.env.PHEWEB_DATA_DIR = dataDir;
  process.env.PHEWEB_SCAN_CACHE_MAX_ENTRIES ||= "400";

  const profile = opts.profile
    ? JSON.parse(fs.readFileSync(path.resolve(ROOT, opts.profile), "utf8"))
    : null;
  const spec = profile?.verification ?? {};

  const jiti = createJiti(import.meta.url, {
    alias: {
      "server-only": path.join(ROOT, "node_modules/server-only/empty.js"),
      "@": path.join(ROOT, "src"),
    },
  });

  const { getLocalDataset } = jiti(path.join(ROOT, "src/lib/pheweb/local-dataset.ts"));
  const { getCatalog, assertServable } = jiti(path.join(ROOT, "src/lib/pheweb/catalog.ts"));
  const { assertSeriesReadable } = jiti(path.join(ROOT, "src/lib/pheweb/paths.ts"));
  const { seriesRegion, seriesVariant, variantPhewas } = jiti(path.join(ROOT, "src/lib/pheweb/tabix.ts"));
  const { variantIdsForRsid, rsidsWithPrefix, phenotypesForGene } = jiti(path.join(ROOT, "src/lib/pheweb/sqlite.ts"));
  const { resolveGene } = jiti(path.join(ROOT, "src/lib/pheweb/genes.ts"));
  const { getQqScan, filteredManhattanSource } = jiti(path.join(ROOT, "src/lib/pheweb/plots.ts"));
  const { defaultScanCacheDir } = jiti(path.join(ROOT, "src/lib/pheweb/scan-cache.ts"));
  const { computedLambda } = jiti(path.join(ROOT, "src/lib/plots/contracts/normal-quantile.mjs"));
  const { fetchEbiGwasSsfRegion } = jiti(path.join(ROOT, "src/lib/pheweb/gwas-ssf-tabix-source.ts"));
  const { runGlobalColoc } = jiti(path.join(ROOT, "src/features/global-coloc/server.ts"));

  const report = {
    profileId: profile?.id ?? null,
    dataDir,
  };

  // ── Layer 1: Manifest, metadata, series readability & warm plot cache ──
  const ds = getLocalDataset();
  if (profile?.dataset) {
    assert.equal(ds.identityStatus, profile.dataset.identityStatus);
    assert.equal(ds.name, profile.dataset.name);
    assert.equal(ds.genomeBuild, profile.dataset.genomeBuild);
    assert.equal(ds.ancestryGroup, profile.dataset.ancestryGroup);
    assert.equal(ds.modality, profile.dataset.modality);
    if (profile.dataset.declaredDisjointPublic !== undefined) {
      assert.equal(ds.declaredDisjointPublic, profile.dataset.declaredDisjointPublic);
    }
    if (profile.dataset.overlapGroups !== undefined) {
      assert.deepEqual(ds.overlapGroups ?? [], profile.dataset.overlapGroups);
    }
  }

  assertServable();
  const cat = getCatalog();
  assert.equal(
    cat.releaseKind,
    "manifest",
    `Expected immutable releaseKind="manifest", got ${cat.releaseKind}`,
  );
  assert.ok(cat.series.length > 0, "Catalog has no series");
  if (spec.expectedSeriesCount) {
    assert.equal(cat.series.length, spec.expectedSeriesCount);
    assert.equal(cat.traits.length, spec.expectedSeriesCount);
  }
  const ancestryId = profile?.ancestry?.id ?? cat.ancestries[0]?.id ?? "all";
  if (profile?.ancestry?.id) {
    assert.ok(
      cat.ancestries.some((a) => a.id === profile.ancestry.id),
      `Expected ancestry "${profile.ancestry.id}" in catalog`,
    );
  }

  for (const s of cat.series) {
    assertSeriesReadable(s.phenocode);
    if (spec.minVariantsPerSeries) {
      assert.ok(
        s.numVariantsTested >= spec.minVariantsPerSeries,
        `${s.phenocode} has too few variants: ${s.numVariantsTested}`,
      );
    }
    if (s.lambdaGC !== null) {
      assert.ok(s.lambdaGC > 0.85 && s.lambdaGC < 1.25, `${s.phenocode} unusual λ_GC=${s.lambdaGC}`);
    }
    if (spec.expectedSampleSize) {
      assert.equal(s.numSamples, spec.expectedSampleSize, `${s.phenocode} unexpected N=${s.numSamples}`);
    }
  }

  const cacheDir = defaultScanCacheDir();
  const cacheFiles = fs.existsSync(cacheDir)
    ? fs.readdirSync(cacheDir).filter((f) => f.endsWith(".bin.gz"))
    : [];
  if (!opts.skipWarmCheck) {
    const minWarm = cat.series.length * 2;
    assert.ok(
      cacheFiles.length >= minWarm,
      `Expected >= ${minWarm} warmed plot snapshots, found ${cacheFiles.length}`,
    );
  }

  report.layer1_manifest_and_completeness = {
    ok: true,
    releaseId: cat.releaseId,
    releaseKind: cat.releaseKind,
    seriesCount: cat.series.length,
    topHitsCount: cat.topHits.length,
    categories: Object.fromEntries(cat.categories),
    warmedPlotSnapshots: cacheFiles.length,
  };
  log(
    `[PASS] Layer 1: Manifest, metadata, ${cat.series.length}/${cat.series.length} series & ${cacheFiles.length} warm plot snapshots`,
  );

  // ── Layer 2: Ground-truth parity vs live EBI GWAS-SSF Cloud Tabix ──
  const lociChecks = Array.isArray(spec.ebiParityLoci) ? spec.ebiParityLoci : [];
  if (opts.skipEbi || lociChecks.length === 0) {
    report.layer2_live_ebi_parity = { ok: true, skipped: true };
    log("[SKIP] Layer 2: Live EBI Cloud-Tabix parity skipped");
  } else {
    const ebiParity = [];
    for (const check of lociChecks) {
      const start = check.pos - 25_000;
      const end = check.pos + 25_000;
      const [localRows, ebiRes] = await Promise.all([
        seriesRegion(check.accession, ancestryId, check.chrom, start, end),
        fetchEbiGwasSsfRegion(check.accession, { chrom: check.chrom, start, end }),
      ]);
      const localMap = new Map(localRows.map((r) => [`${r.chrom}:${r.pos}:${r.ref}:${r.alt}`, r]));
      const ebiMap = new Map();
      for (const r of ebiRes.rows) {
        const k = `${r.chrom}:${r.pos}:${r.ref}:${r.alt}`;
        const prev = ebiMap.get(k);
        if (!prev || r.pval < prev.pval) ebiMap.set(k, r);
      }
      assert.equal(
        localMap.size,
        ebiMap.size,
        `${check.locus} ${check.accession}: row count local=${localMap.size} vs ebi=${ebiMap.size}`,
      );
      let mismatches = 0;
      for (const [k, er] of ebiMap) {
        const lr = localMap.get(k);
        if (
          !lr ||
          !approxEqual(lr.beta, er.beta, 1e-4, 1e-5) ||
          !approxEqual(lr.se, er.se, 1e-4, 1e-5) ||
          !approxEqual(lr.af, er.af, 1e-3, 1e-5) ||
          !approxEqual(lr.pval, er.pval, 1e-3, 1e-300)
        ) {
          mismatches += 1;
        }
      }
      assert.equal(mismatches, 0, `${check.locus} ${check.accession}: ${mismatches} mismatches vs live EBI!`);
      ebiParity.push({ locus: check.locus, accession: check.accession, variantsChecked: ebiMap.size, mismatches });
    }
    report.layer2_live_ebi_parity = { ok: true, loci: ebiParity };
    log(`[PASS] Layer 2: 100% live EBI Cloud-Tabix numerical & allele parity across ${ebiParity.length} loci`);
  }

  // ── Layer 3: matrix.tsv.gz <-> pheno_gz/ parity across all 22 chromosomes + full-series variant ──
  const totalSeries = cat.series.length;
  const probeSeries = spec.colocBenchmark?.trait1 ?? cat.series[0].phenocode;
  const sampleTraits = Array.from(
    new Set([
      cat.series[0].phenocode,
      probeSeries,
      cat.series[Math.floor(totalSeries / 2)].phenocode,
      cat.series[totalSeries - 1].phenocode,
    ]),
  );
  let matrixChromChecks = 0;
  let matrixCellsChecked = 0;
  for (let c = 1; c <= 22; c += 1) {
    const chrom = String(c);
    let probeRows = [];
    for (const startPos of [20_000_000, 30_000_000, 40_000_000, 50_000_000]) {
      probeRows = await seriesRegion(probeSeries, ancestryId, chrom, startPos, startPos + 50_000);
      if (probeRows && probeRows.length > 0) break;
    }
    assert.ok(probeRows && probeRows.length > 0, `No probe rows on chr${chrom}`);
    const v = probeRows[Math.floor(probeRows.length / 2)];
    const hit = await variantPhewas({ chrom: v.chrom, pos: v.pos, ref: v.ref, alt: v.alt });
    assert.ok(hit, `variantPhewas missed ${v.variantId} on chr${chrom}`);
    assert.equal(hit.cells.length + hit.untestedPhenocodes.length, totalSeries);
    const byCode = new Map(hit.cells.map((cell) => [cell.phenocode, cell]));
    for (const code of sampleTraits) {
      const sr = await seriesVariant(code, ancestryId, { chrom: v.chrom, pos: v.pos, ref: v.ref, alt: v.alt });
      const cell = byCode.get(code) ?? null;
      if (sr === null) {
        assert.equal(cell, null, `Matrix has cell for untested ${code} at ${v.variantId}`);
      } else {
        assert.ok(cell, `Matrix missing cell for ${code} at ${v.variantId}`);
        assert.ok(approxEqual(cell.pval, sr.pval, 1e-6, 1e-300));
        assert.ok(approxEqual(cell.beta, sr.beta, 1e-6, 1e-6));
        assert.ok(approxEqual(cell.se, sr.se, 1e-6, 1e-6));
        assert.ok(approxEqual(cell.af, sr.af, 1e-6, 1e-6));
      }
      matrixCellsChecked += 1;
    }
    matrixChromChecks += 1;
  }

  let fullVariantSummary = null;
  if (spec.matrixFullCheckVariant) {
    const mv = spec.matrixFullCheckVariant;
    const coord = { chrom: mv.chrom, pos: mv.pos, ref: mv.ref, alt: mv.alt };
    const fullHit = await variantPhewas(coord);
    assert.ok(fullHit, `variantPhewas returned null at ${mv.chrom}:${mv.pos}:${mv.ref}:${mv.alt}`);
    assert.equal(fullHit.cells.length + fullHit.untestedPhenocodes.length, totalSeries);
    const fullByCode = new Map(fullHit.cells.map((cell) => [cell.phenocode, cell]));
    for (const s of cat.series) {
      const sr = await seriesVariant(s.phenocode, ancestryId, coord);
      const cell = fullByCode.get(s.phenocode) ?? null;
      if (sr === null) {
        assert.equal(cell, null, `Matrix reported tested cell for untested ${s.phenocode}`);
        assert.ok(fullHit.untestedPhenocodes.includes(s.phenocode));
      } else {
        assert.ok(cell, `Matrix missed tested cell for ${s.phenocode}`);
        assert.ok(approxEqual(cell.pval, sr.pval, 1e-6, 1e-300));
        assert.ok(approxEqual(cell.beta, sr.beta, 1e-6, 1e-6));
        assert.ok(approxEqual(cell.se, sr.se, 1e-6, 1e-6));
        assert.ok(approxEqual(cell.af, sr.af, 1e-6, 1e-6));
      }
      matrixCellsChecked += 1;
    }
    fullVariantSummary = {
      variant: `${mv.chrom}:${mv.pos}:${mv.ref}:${mv.alt}`,
      tested: fullHit.cells.length,
      untested: fullHit.untestedPhenocodes.length,
    };
  }

  report.layer3_matrix_parity = {
    ok: true,
    chromosomesChecked: matrixChromChecks,
    fullVariantCheck: fullVariantSummary,
    totalCellsVerified: matrixCellsChecked,
  };
  log(
    `[PASS] Layer 3: Matrix <-> pheno_gz parity across all ${matrixChromChecks} chromosomes (${matrixCellsChecked} cells, 0 mismatches)`,
  );

  // ── Layer 4: SQLite, HGNC alias, biological gene hits, Manhattan & QQ λ_GC ──
  if (spec.matrixFullCheckVariant?.rsid) {
    const mv = spec.matrixFullCheckVariant;
    const expectedId = `${mv.chrom}:${mv.pos}:${mv.ref}:${mv.alt}`;
    assert.deepEqual(variantIdsForRsid(mv.rsid), [expectedId]);
    assert.ok(rsidsWithPrefix(mv.rsid.slice(0, 8), 10).length >= 1);
  }
  assert.equal(resolveGene("AD2")?.gene.name, "APOE");

  const bioResults = [];
  for (const b of spec.geneExpectations ?? []) {
    const hits = phenotypesForGene(b.gene);
    assert.ok(hits.length > 0, `No gene hits for ${b.gene}`);
    const top = hits[0];
    assert.match(
      top.traitLabel ?? "",
      new RegExp(b.traitRegex, "i"),
      `${b.gene} top trait "${top.traitLabel}" did not match /${b.traitRegex}/i`,
    );
    assert.ok(top.pval <= b.maxPval, `${b.gene} top pval=${top.pval} > ${b.maxPval}`);
    bioResults.push({ gene: b.gene, topTrait: top.traitLabel, phenocode: top.phenocode, pval: top.pval });
  }

  const tWarm0 = performance.now();
  const filtered = await filteredManhattanSource(probeSeries, ancestryId, "all:all");
  const qq = await getQqScan(probeSeries);
  const warmMs = Math.round(performance.now() - tWarm0);
  const sProbe = cat.byPhenocode.get(probeSeries);
  const qqLambda = computedLambda(qq.medianAutosomalPval);
  assert.ok(
    Math.abs(qqLambda - sProbe.lambdaGC) < 1e-4,
    `λ_GC mismatch on ${probeSeries}: qqScan=${qqLambda} vs qqJson=${sProbe.lambdaGC}`,
  );
  const mc = filtered.manhattan.counts;
  assert.equal(mc.binnedVariants + mc.displayedPeaks + mc.displayedUnbinned, mc.testedVariants);

  report.layer4_sqlite_biology_and_plots = {
    ok: true,
    bioTopHits: bioResults,
    probeSeries,
    warmCacheLoadMs: warmMs,
    lambdaDiff: Number(Math.abs(qqLambda - sProbe.lambdaGC).toExponential(2)),
    manhattanCountReconciled: mc.testedVariants,
  };
  log(`[PASS] Layer 4: SQLite, biology, Manhattan reconciliation & warm cache (${warmMs} ms)`);

  // ── Layer 5: Local-to-public Coloc benchmark ──
  const cb = spec.colocBenchmark;
  if (opts.skipColoc || !cb) {
    report.layer5_local_coloc_parity = { ok: true, skipped: true };
    log("[SKIP] Layer 5: Local-to-public Coloc parity skipped");
  } else {
    const colocRes = await runGlobalColoc({
      dataset1: "local",
      trait1: cb.trait1,
      stratum1: ancestryId,
      dataset2: cb.dataset2,
      trait2: cb.trait2,
      chrom: cb.chrom,
      pos: cb.pos,
      build: profile?.dataset?.genomeBuild ?? "GRCh38",
      windowKb: 500,
      allowHla: false,
      allowOverlap: false,
      includeLd: true,
    });
    assert.equal(colocRes.status, "ok");
    assert.equal(colocRes.overlaps.length, 0);
    assert.equal(colocRes.coloc.verdict, "colocalized_h4");
    assert.ok(
      colocRes.coloc.posteriors.ppH4 >= cb.minPpH4,
      `Expected PP_H4 >= ${cb.minPpH4}, got ${colocRes.coloc.posteriors.ppH4}`,
    );
    assert.equal(colocRes.coloc.priorRobustH4, true);
    if (cb.expectedJointCsSize !== undefined) {
      assert.equal(colocRes.coloc.jointCsSize, cb.expectedJointCsSize);
    }
    report.layer5_local_coloc_parity = {
      ok: true,
      status: colocRes.status,
      verdict: colocRes.coloc.verdict,
      ppH4: Number(colocRes.coloc.posteriors.ppH4.toFixed(4)),
      priorRobustH4: colocRes.coloc.priorRobustH4,
      jointCsSize: colocRes.coloc.jointCsSize,
      overlaps: colocRes.overlaps.length,
      localElapsedMs: colocRes.cohort1.elapsedMs,
    };
    log(
      `[PASS] Layer 5: Local-to-public Coloc parity (PP_H4=${report.layer5_local_coloc_parity.ppH4}, CS=${colocRes.coloc.jointCsSize}, local=${colocRes.cohort1.elapsedMs} ms)`,
    );
  }

  // ── Layer 6: Optional live HTTP server route verification ──
  if (opts.httpBase) {
    const healthResp = await fetch(`${opts.httpBase}/api/health`);
    assert.equal(healthResp.status, 200, `/api/health returned ${healthResp.status}`);
    const healthJson = await healthResp.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.ready, true);

    const routes = ["/", "/phenotypes", "/top-hits", `/pheno/${probeSeries}`];
    if (spec.matrixFullCheckVariant) {
      const mv = spec.matrixFullCheckVariant;
      routes.push(`/variant/${mv.chrom}-${mv.pos}-${mv.ref}-${mv.alt}`);
    }
    if (spec.geneExpectations?.[0]?.gene) {
      routes.push(`/gene/${spec.geneExpectations[0].gene}`);
    }
    const routeResults = [];
    for (const route of routes) {
      const t0 = performance.now();
      const resp = await fetch(`${opts.httpBase}${route}`);
      const elapsedMs = Math.round(performance.now() - t0);
      assert.equal(resp.status, 200, `Live route ${route} returned HTTP ${resp.status}`);
      routeResults.push({ route, status: resp.status, elapsedMs });
    }
    report.layer6_live_http_routes = { ok: true, baseUrl: opts.httpBase, routes: routeResults };
    log(`[PASS] Layer 6: Live HTTP health & ${routeResults.length} App Router routes on ${opts.httpBase}`);
  } else {
    report.layer6_live_http_routes = { ok: true, skipped: true };
  }

  if (opts.jsonOnly) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log("\n=== FULL VERIFICATION SUMMARY ===");
    console.log(JSON.stringify(report, null, 2));
  }
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  await main();
}
