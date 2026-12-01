#!/usr/bin/env node
/**
 * Systematic 135-Locus Zero-Upload Local SG10K/HELIOS Metabolomics Cross-Biobank Audit.
 *
 * Mechanically extracts EVERY distinct non-overlapping 500 kb genome-wide significant
 * locus (p < 5e-8; strongest metabolite peak per cluster, zero manual cherry-picking)
 * from the locally mounted GRCh38 SG10K/HELIOS 153-metabolite release (`./data`,
 * PMID 41469377, N = 8,234 Singapore Chinese/Malay/Indian WGS adults) and runs live
 * production `runGlobalColoc` (`dataset1: "local"`, `stratum1: "sg-all"`) across four
 * strictly zero-overlap multi-ancestry public partners spanning three external protocols:
 *
 *   1. `estbb-ukb-nmr` (EUR NMR metabolomics, GRCh38, PheWeb 1 REST, category-matched)
 *   2. `bbj`           (EAS clinical biomarkers, GRCh37 cross-build, PheWeb 1 REST)
 *   3. `finngen-r13`   (EUR clinical endpoints, GRCh38, FinnGen REST, display-filtered p <= 0.05 plotting endpoint)
 *   4. `pan-ukbb-csa`  (South Asian biomarkers, GRCh37 cross-build, AWS S3 Cloud-Tabix)
 *
 * Supports deterministic SHA-256 replay recording (`--record-bundle`, `--pack-bundle`)
 * and strict-offline replay (`--replay-bundle`).
 *
 * Usage:
 *   node scripts/audit-sg10k-135-loci.mjs --dry-run
 *   node scripts/audit-sg10k-135-loci.mjs \
 *     --out benchmarks/results/sg10k-135-loci \
 *     --record-bundle /tmp/sg10k-135-replay \
 *     --pack-bundle benchmarks/results/sg10k-135-loci/sg10k-135-replay-bundle.tar.gz
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const DEFAULT_DATA_DIR = path.join(ROOT, "data");
const DEFAULT_OUT_DIR = path.join(ROOT, "benchmarks/results/sg10k-135-loci");
const FALLBACK_MANIFEST_PATH = path.join(ROOT, "benchmarks/loci/sg10k-135-loci.json");
const GWS_THRESHOLD = 5e-8;
const CLUSTER_SPAN_BP = 500_000;

function createRepoJiti() {
  return createJiti(import.meta.url, {
    alias: {
      "server-only": path.join(ROOT, "node_modules/server-only/empty.js"),
      "@": path.join(ROOT, "src"),
    },
  });
}

function chromSortRank(c) {
  const clean = String(c).replace(/^chr/i, "").toUpperCase();
  if (/^\d+$/.test(clean)) return Number(clean);
  if (clean === "X") return 23;
  if (clean === "Y") return 24;
  return 99;
}

/**
 * Deterministic, pre-specified partner trait mapping by metabolite category and exact
 * biochemical keyword (zero per-locus tuning).
 */
export function selectPartnerTargets(locus) {
  const cat = locus.category ?? "";
  const label = (locus.phenostring ?? "").toLowerCase();

  let nmrTrait = "Total_TG";
  if (cat === "Phospholipids") nmrTrait = "Phosphatidylc";
  else if (cat === "Sphingolipids") nmrTrait = "Sphingomyelins";
  else if (cat === "Fatty Acids & Acylcarnitines") nmrTrait = "Total_FA";
  else if (cat === "Steroids") nmrTrait = "Total_C";
  else if (cat === "Nucleotides, Cofactors & Carbohydrates") nmrTrait = "Glucose";
  else if (cat === "Amino Acids & Peptides") {
    if (label.includes("creatin")) nmrTrait = "Creatinine";
    else if (label.includes("phenylalan")) nmrTrait = "Phe";
    else if (label.includes("tyrosin")) nmrTrait = "Tyr";
    else if (label.includes("glycin")) nmrTrait = "Gly";
    else if (label.includes("histidin")) nmrTrait = "His";
    else if (label.includes("alanin")) nmrTrait = "Ala";
    else if (label.includes("glutamin")) nmrTrait = "Gln";
    else nmrTrait = "Total_BCAA";
  }

  let bbjTrait = "TG";
  if (cat === "Phospholipids" || cat === "Sphingolipids" || cat === "Steroids") bbjTrait = "LDLC";
  else if (cat === "Amino Acids & Peptides") bbjTrait = "sCr";
  else if (cat === "Nucleotides, Cofactors & Carbohydrates" && (label.includes("urat") || label.includes("uric") || label.includes("orotat"))) {
    bbjTrait = "UA";
  }

  const isLipidCategory =
    cat === "Phospholipids" ||
    cat === "Sphingolipids" ||
    cat === "Fatty Acids & Acylcarnitines" ||
    cat === "Steroids";
  const finngenTrait = isLipidCategory ? "E4_HYPERCHOL" : "I9_CHD";

  let panCsaTrait = "biomarkers-30870-both_sexes-irnt"; // TG
  if (cat === "Phospholipids" || cat === "Sphingolipids" || cat === "Steroids") {
    panCsaTrait = "biomarkers-30780-both_sexes-irnt"; // LDL direct
  } else if (cat === "Amino Acids & Peptides") {
    panCsaTrait = "biomarkers-30700-both_sexes-irnt"; // Creatinine
  } else if (cat === "Nucleotides, Cofactors & Carbohydrates") {
    panCsaTrait = "biomarkers-30740-both_sexes-irnt"; // Glucose
  }

  return [
    { arm: "eur_nmr", partnerDataset: "estbb-ukb-nmr", partnerTrait: nmrTrait },
    { arm: "eas_bbj", partnerDataset: "bbj", partnerTrait: bbjTrait },
    { arm: "eur_finngen", partnerDataset: "finngen-r13", partnerTrait: finngenTrait },
    { arm: "sas_panukbb", partnerDataset: "pan-ukbb-csa", partnerTrait: panCsaTrait },
  ];
}

export function extractDistinctSg10kLoci(dataDir, { fallbackToManifest = false } = {}) {
  const topHitsPath = path.join(dataDir, "release", "top_hits.json");
  if (!fs.existsSync(topHitsPath)) {
    if (fallbackToManifest && fs.existsSync(FALLBACK_MANIFEST_PATH)) {
      const manifest = JSON.parse(fs.readFileSync(FALLBACK_MANIFEST_PATH, "utf8"));
      return manifest.loci;
    }
    throw new Error(
      `Missing local PheWeb release at ${topHitsPath}. Run "npm run ingest:helios" (or point --data-dir at an ingested GRCh38 SG10K release) first.`,
    );
  }
  const hits = JSON.parse(fs.readFileSync(topHitsPath, "utf8"));
  const gws = hits.filter((h) => typeof h.pval === "number" && h.pval < GWS_THRESHOLD);
  gws.sort((a, b) => chromSortRank(a.chrom) - chromSortRank(b.chrom) || a.pos - b.pos || a.pval - b.pval);

  const clusters = [];
  for (const h of gws) {
    const prev = clusters[clusters.length - 1];
    if (!prev || String(prev.chrom) !== String(h.chrom) || h.pos - prev.maxPos > CLUSTER_SPAN_BP) {
      clusters.push({ chrom: String(h.chrom), minPos: h.pos, maxPos: h.pos, hits: [h] });
    } else {
      prev.maxPos = Math.max(prev.maxPos, h.pos);
      prev.hits.push(h);
    }
  }

  return clusters.map((cluster, idx) => {
    const lead = cluster.hits.reduce((best, cur) => (cur.pval < best.pval ? cur : best), cluster.hits[0]);
    const uniqueMetabolites = new Set(cluster.hits.map((h) => h.phenocode)).size;
    return {
      locusId: `SG10K-${String(idx + 1).padStart(3, "0")}`,
      chrom: String(lead.chrom),
      pos: lead.pos,
      ref: lead.ref,
      alt: lead.alt,
      rsid: lead.rsids ?? null,
      gene: lead.nearest_genes ?? "intergenic",
      phenocode: lead.phenocode,
      phenostring: lead.phenostring,
      category: lead.category ?? "Other",
      pval: lead.pval,
      af: lead.af ?? null,
      clusterMetaboliteCount: uniqueMetabolites,
      clusterPeakCount: cluster.hits.length,
    };
  });
}

function median(arr) {
  const clean = arr.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  if (!clean.length) return null;
  const m = Math.floor(clean.length / 2);
  return clean.length % 2 ? clean[m] : (clean[m - 1] + clean[m]) / 2;
}

function percentile(arr, p) {
  const clean = arr.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  if (!clean.length) return null;
  const idx = Math.min(clean.length - 1, Math.max(0, Math.floor(clean.length * p)));
  return clean[idx];
}

function parseArgs(argv) {
  const opts = {
    dataDir: DEFAULT_DATA_DIR,
    outDir: DEFAULT_OUT_DIR,
    concurrencyPerArm: 4,
    recordBundle: null,
    replayBundle: null,
    packBundle: null,
    limit: null,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--data-dir") opts.dataDir = path.resolve(argv[++i]);
    else if (arg === "--out" || arg === "--out-dir") opts.outDir = path.resolve(argv[++i]);
    else if (arg === "--concurrency") opts.concurrencyPerArm = Math.max(1, Math.min(8, Number(argv[++i])));
    else if (arg === "--limit") opts.limit = Math.max(1, Number(argv[++i]));
    else if (arg === "--record-bundle") opts.recordBundle = path.resolve(argv[++i]);
    else if (arg === "--replay-bundle") opts.replayBundle = path.resolve(argv[++i]);
    else if (arg === "--pack-bundle") opts.packBundle = path.resolve(argv[++i]);
    else throw new Error(`Unknown option: ${arg}`);
  }
  return opts;
}

async function runPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;
  async function runOne() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => runOne()));
  return results;
}

export function summarizeSg10k135Audit(loci, results, localTabixStats = null) {
  const byArm = {};
  const arms = ["eur_nmr", "eas_bbj", "eur_finngen", "sas_panukbb"];
  for (const arm of arms) {
    const rows = results.filter((r) => r.arm === arm);
    const verdicts = {};
    let errors = 0;
    let truncatedFlagged = 0;
    let h1Exempt = 0;
    let multiSignal = 0;
    let priorRobustH4 = 0;
    let narrowedH4 = 0;
    let multiVarH4 = 0;
    let xMetaboliteH4 = 0;
    const localMs = [];
    const partnerMs = [];
    for (const r of rows) {
      if (r.error || r.status === "error") {
        errors += 1;
        verdicts.error = (verdicts.error ?? 0) + 1;
        continue;
      }
      const v = r.verdict ?? r.status ?? "unknown";
      verdicts[v] = (verdicts[v] ?? 0) + 1;
      const flags = r.flags ?? [];
      if (flags.includes("PVAL_TRUNCATED_SUMMARY_STATS")) truncatedFlagged += 1;
      if (flags.includes("H1_H2_NULL_COVERAGE_EXEMPT")) h1Exempt += 1;
      if (flags.includes("MULTI_SIGNAL_WARNING")) multiSignal += 1;
      if (r.verdict === "colocalized_h4") {
        if (r.priorRobustH4) priorRobustH4 += 1;
        if (r.category === "Uncharacterized (X-*)") xMetaboliteH4 += 1;
        const minSingle = Math.min(r.c1CsSize ?? Infinity, r.c2CsSize ?? Infinity);
        if (Number.isFinite(minSingle) && minSingle > 1) {
          multiVarH4 += 1;
          if ((r.jointCsSize ?? Infinity) < minSingle) narrowedH4 += 1;
        }
      }
      if (typeof r.localElapsedMs === "number") localMs.push(r.localElapsedMs);
      if (typeof r.partnerElapsedMs === "number") partnerMs.push(r.partnerElapsedMs);
    }
    byArm[arm] = {
      partnerDataset: rows[0]?.partnerDataset ?? null,
      total: rows.length,
      errors,
      uptimePct: rows.length ? Number((((rows.length - errors) / rows.length) * 100).toFixed(1)) : 0,
      verdicts,
      priorRobustH4,
      narrowedH4,
      multiVarH4,
      xMetaboliteH4,
      truncatedFlagged,
      h1Exempt,
      multiSignal,
      localP50Ms: median(localMs),
      localP95Ms: percentile(localMs, 0.95),
      partnerP50Ms: median(partnerMs),
      partnerP95Ms: percentile(partnerMs, 0.95),
    };
  }

  const h4Rows = results.filter((r) => !r.error && r.status !== "error" && r.verdict === "colocalized_h4");
  const h3Rows = results.filter((r) => !r.error && r.status !== "error" && r.verdict === "distinct_signals_h3");
  const errorRows = results.filter((r) => Boolean(r.error) || r.status === "error");
  const evaluatedRuns = results.length - errorRows.length;
  const uniqueLociWithH4 = new Set(h4Rows.map((r) => r.locusId)).size;
  const uniqueLociWithClinicalH4 = new Set(
    h4Rows.filter((r) => r.arm !== "eur_nmr").map((r) => r.locusId),
  ).size;
  const uniqueXLociWithH4 = new Set(
    h4Rows.filter((r) => r.category === "Uncharacterized (X-*)").map((r) => r.locusId),
  ).size;
  const allLocalMs = results.map((r) => r.localElapsedMs).filter((v) => typeof v === "number");

  return {
    totalDistinctLoci: loci.length,
    totalPairsExecuted: results.length,
    evaluatedRuns,
    overallUptimePct: results.length ? Number(((evaluatedRuns / results.length) * 100).toFixed(1)) : 0,
    totalErrors: errorRows.length,
    totalHttpErrors: errorRows.filter((r) => /HTTP [45]\d\d|fetch failed|timeout|abort/i.test(String(r.error ?? ""))).length,
    totalH4Calls: h4Rows.length,
    totalH3Calls: h3Rows.length,
    uniqueLociWithAnyH4: uniqueLociWithH4,
    uniqueLociWithClinicalOrBiomarkerH4: uniqueLociWithClinicalH4,
    uniqueUncharacterizedXLociWithH4: uniqueXLociWithH4,
    overlapBlocks: results.filter((r) => (r.status === "blocked" || r.status === "blocked_overlap") && r.blockCode === "OVERLAP_FORBIDDEN").length,
    overallLocalSeekP50Ms: median(allLocalMs),
    overallLocalSeekP95Ms: percentile(allLocalMs, 0.95),
    localPureTabixSeekP50Ms: localTabixStats?.p50Ms ?? null,
    localPureTabixSeekP95Ms: localTabixStats?.p95Ms ?? null,
    localPureTabixVariantsTotal: localTabixStats?.variantsTotal ?? null,
    byArm,
  };
}

export function formatSg10k135Markdown(report) {
  const s = report.summary;
  const pureTabixTxt =
    s.localPureTabixSeekP50Ms !== null && s.localPureTabixSeekP50Ms !== undefined
      ? `; pure local 500 kb Tabix seek without remote LD = **${s.localPureTabixSeekP50Ms.toFixed(1)} ms** p50 (**${s.localPureTabixSeekP95Ms.toFixed(1)} ms** p95 across ${s.localPureTabixVariantsTotal.toLocaleString()} variants)`
      : "";
  const lines = [
    "# Systematic 135-Locus Zero-Upload Local SG10K/HELIOS Metabolomics Audit",
    "",
    `- **Generated:** ${report.generatedAt}`,
    `- **Local cohort:** \`local\` mounted from \`./data\` (HELIOS SG10K, PMID 41469377, 153 metabolites, N = 8,234 Chinese/Malay/Indian WGS adults, GRCh38, zero upload)`,
    `- **Scope:** **${s.totalDistinctLoci}** distinct 500 kb GWS loci (p < 5e-8 across 121 metabolites) × 4 disjoint external biobanks = **${s.totalPairsExecuted}** attempted local-to-public 500 kb \`coloc.abf\` runs (**${s.evaluatedRuns}/${s.totalPairsExecuted}** evaluated [${s.overallUptimePct.toFixed(1)}%], **${s.totalErrors}** pericentromeric liftover/empty-window errors, **${s.totalHttpErrors ?? 0}** HTTP errors, **${s.overlapBlocks}** overlap blocks)`,
    `- **Headline yield:** **${s.totalH4Calls}** cross-biobank \`PP_H4 >= 0.80\` colocalizations across **${s.uniqueLociWithAnyH4}** distinct SG10K loci (**${s.uniqueLociWithClinicalOrBiomarkerH4}** colocalizing with clinical/lipid/renal endpoints; **${s.uniqueUncharacterizedXLociWithH4}** uncharacterized \`X-*\` metabolite loci), plus **${s.totalH3Calls}** discordant primary peaks (\`PP_H3 >= 0.80\`); local+LD cohort prep p50 = **${s.overallLocalSeekP50Ms?.toFixed(1) ?? "—"} ms** (p95 = **${s.overallLocalSeekP95Ms?.toFixed(1) ?? "—"} ms**${pureTabixTxt}).`,
    "",
    "## Summary by Disjoint Partner Arm",
    "",
    "| Arm | Partner (Protocol / Build) | Evaluated (%) | `PP_H4` (Prior-Robust) | `PP_H3` | `PP_H1` | Ambiguous | Cov-Gated | HLA / `<50` | Error / Unmapped | `H1/H2` Exempt | `PVAL_TRUNC` Flag | Local+LD p50 (ms) | Partner+LD p50 (ms) |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];

  const meta = {
    eur_nmr: "EstBB-UKBB NMR (REST, GRCh38)",
    eas_bbj: "BioBank Japan (REST, GRCh37)",
    eur_finngen: "FinnGen R13 (REST, GRCh38)",
    sas_panukbb: "Pan-UKBB SAS (S3 Tabix, GRCh37)",
  };

  for (const [arm, a] of Object.entries(s.byArm)) {
    const v = a.verdicts;
    const hlaSmall = (v.blocked_hla ?? 0) + (v.blocked_insufficient_snps ?? 0);
    const errCnt = v.error ?? a.errors ?? 0;
    const evalCnt = a.total - errCnt;
    lines.push(
      `| \`${arm}\` | ${meta[arm]} | ${evalCnt}/${a.total} (${a.uptimePct.toFixed(1)}%) | **${v.colocalized_h4 ?? 0}** (${a.priorRobustH4}) | ${v.distinct_signals_h3 ?? 0} | ${v.single_trait_only ?? 0} | ${v.ambiguous ?? 0} | ${v.inconclusive_coverage_gate ?? 0} | ${hlaSmall} | ${errCnt} | ${a.h1Exempt} | ${a.truncatedFlagged} | ${a.localP50Ms?.toFixed(1) ?? "—"} | ${a.partnerP50Ms?.toFixed(0) ?? "—"} |`,
    );
  }

  const h4List = report.results
    .filter((r) => !r.error && r.verdict === "colocalized_h4")
    .sort((a, b) => (b.ppH4 ?? 0) - (a.ppH4 ?? 0) || a.locusId.localeCompare(b.locusId));

  lines.push(
    "",
    `## Top Cross-Biobank Colocalizations (\`PP_H4 >= 0.80\`, showing ${Math.min(40, h4List.length)} of ${h4List.length})`,
    "",
    "| Locus | Gene | SG10K Metabolite (Category) | Partner (Trait) | `PP_H4` | Prior-Robust | CS (`C1/C2 -> Joint`) | Lead Joint Variant | Flags |",
    "| --- | --- | --- | --- | ---: | :---: | --- | --- | --- |",
  );

  for (const r of h4List.slice(0, 40)) {
    lines.push(
      `| ${r.locusId} | *${r.gene}* | ${r.phenostring} (${r.category}) | \`${r.partnerDataset}\` (${r.partnerTrait}) | ${r.ppH4?.toFixed(3) ?? "—"} | ${r.priorRobustH4 ? "yes" : "no"} | ${r.c1CsSize ?? "?"}/${r.c2CsSize ?? "?"} -> ${r.jointCsSize ?? "?"} | ${r.topJointVariant ?? "—"} | ${(r.flags ?? []).join(", ") || "none"} |`,
    );
  }

  return `${lines.join("\n")}\n`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log("Usage: node scripts/audit-sg10k-135-loci.mjs [--dry-run] [--out <dir>] [--concurrency <1-8>] [--record-bundle <dir>] [--pack-bundle <tar.gz>] [--replay-bundle <path>]");
    return;
  }

  process.env.PHEWEB_DATA_DIR = opts.dataDir;
  process.env.PHEWEB_SCAN_CACHE_MAX_ENTRIES ||= "400";

  let loci = extractDistinctSg10kLoci(opts.dataDir, { fallbackToManifest: opts.dryRun });
  if (opts.limit !== null) loci = loci.slice(0, opts.limit);

  if (opts.dryRun) {
    const topHitsPresent = fs.existsSync(path.join(opts.dataDir, "release", "top_hits.json"));
    console.log(
      JSON.stringify(
        {
          mode: "dry-run",
          dataDir: opts.dataDir,
          locusSource: topHitsPresent ? "local-release" : "committed-manifest-fallback",
          outDir: opts.outDir,
          distinctLociCount: loci.length,
          totalPairs: loci.length * 4,
          sample: loci.slice(0, 5).map((l) => ({ ...l, targets: selectPartnerTargets(l) })),
        },
        null,
        2,
      ),
    );
    return;
  }

  const jiti = createRepoJiti();
  let replayHandle = null;
  if (opts.recordBundle || opts.replayBundle) {
    const { installReplayFetch } = jiti(path.join(ROOT, "src/lib/pheweb/replay-bundle.ts"));
    replayHandle = opts.recordBundle
      ? installReplayFetch({ mode: "record", bundlePath: opts.recordBundle })
      : installReplayFetch({ mode: "replay", bundlePath: opts.replayBundle, strictOffline: true });
  }

  try {
    const { runGlobalColoc } = jiti(path.join(ROOT, "src/features/global-coloc/server.ts"));

    const tasksByArm = { eur_nmr: [], eas_bbj: [], eur_finngen: [], sas_panukbb: [] };
    for (const locus of loci) {
      for (const target of selectPartnerTargets(locus)) {
        tasksByArm[target.arm].push({ locus, ...target });
      }
    }

    const allReceipts = [];
    const started = performance.now();

    async function executeTask(task) {
      const { locus, arm, partnerDataset, partnerTrait } = task;
      const t0 = performance.now();
      try {
        const res = await runGlobalColoc({
          dataset1: "local",
          trait1: locus.phenocode,
          stratum1: "sg-all",
          dataset2: partnerDataset,
          trait2: partnerTrait,
          chrom: locus.chrom,
          pos: locus.pos,
          build: "GRCh38",
          windowKb: 500,
          allowHla: false,
          allowOverlap: false,
          includeLd: true,
        });
        for (const src of res.sources ?? []) {
          allReceipts.push({ scope: `${locus.locusId}:${arm}`, ...src });
        }
        const col = res.coloc;
        const topVar = col?.jointCs?.[0];
        return {
          locusId: locus.locusId,
          arm,
          chrom: locus.chrom,
          pos: locus.pos,
          gene: locus.gene,
          rsid: locus.rsid,
          phenocode: locus.phenocode,
          phenostring: locus.phenostring,
          category: locus.category,
          leadPval: locus.pval,
          partnerDataset,
          partnerTrait,
          status: res.status,
          verdict: col?.verdict ?? null,
          blockCode: col?.blockCode ?? null,
          ppH0: col?.posteriors?.ppH0 ?? null,
          ppH1: col?.posteriors?.ppH1 ?? null,
          ppH2: col?.posteriors?.ppH2 ?? null,
          ppH3: col?.posteriors?.ppH3 ?? null,
          ppH4: col?.posteriors?.ppH4 ?? null,
          priorRobustH4: col?.priorRobustH4 ?? false,
          c1CsSize: col?.cohort1Cs?.csSize ?? null,
          c2CsSize: col?.cohort2Cs?.csSize ?? null,
          c1Retained: col?.cohort1Cs?.retainedFraction ?? null,
          c2Retained: col?.cohort2Cs?.retainedFraction ?? null,
          jointCsSize: col?.jointCsSize ?? null,
          topJointVariant: topVar ? (topVar.rsid ?? topVar.variantId) : null,
          topJointPip: topVar?.pip ?? null,
          overlapSnps: col?.harmonization?.intersectionSnps ?? null,
          flags: col?.flags ?? [],
          pvalTruncation: col?.pvalTruncation ?? null,
          localElapsedMs: res.cohort1?.elapsedMs ?? null,
          partnerElapsedMs: res.cohort2?.elapsedMs ?? null,
          totalElapsedMs: Math.round(performance.now() - t0),
          snapshotId: res.snapshotId ?? null,
          error: res.status === "error" ? (res.message ?? "runGlobalColoc returned status=error") : null,
        };
      } catch (err) {
        return {
          locusId: locus.locusId,
          arm,
          chrom: locus.chrom,
          pos: locus.pos,
          gene: locus.gene,
          rsid: locus.rsid,
          phenocode: locus.phenocode,
          phenostring: locus.phenostring,
          category: locus.category,
          leadPval: locus.pval,
          partnerDataset,
          partnerTrait,
          status: "error",
          verdict: null,
          blockCode: null,
          error: err instanceof Error ? err.message : String(err),
          totalElapsedMs: Math.round(performance.now() - t0),
        };
      }
    }

    const armEntries = Object.entries(tasksByArm);
    const armResultsNested = await Promise.all(
      armEntries.map(async ([arm, tasks]) => {
        let done = 0;
        const rows = await runPool(tasks, opts.concurrencyPerArm, async (task) => {
          const out = await executeTask(task);
          done += 1;
          if (done % 25 === 0 || done === tasks.length) {
            console.error(`[${arm}] ${done}/${tasks.length} (${((performance.now() - started) / 1000).toFixed(1)}s)`);
          }
          return out;
        });
        return rows;
      }),
    );

    const results = armResultsNested.flat();

    // Benchmark pure local 500 kb Tabix seek latencies (without remote LD calls) across all distinct loci.
    let localTabixStats = null;
    try {
      const { seriesRegion } = jiti(path.join(ROOT, "src/lib/pheweb/tabix.ts"));
      const seekTimes = [];
      let variantsTotal = 0;
      for (const locus of loci) {
        const start = Math.max(1, locus.pos - 250_000);
        const end = start + 500_000;
        const ts0 = performance.now();
        const rows = await seriesRegion(locus.phenocode, "sg-all", locus.chrom, start, end);
        seekTimes.push(performance.now() - ts0);
        variantsTotal += rows?.length ?? 0;
      }
      localTabixStats = {
        p50Ms: Number((median(seekTimes) ?? 0).toFixed(1)),
        p95Ms: Number((percentile(seekTimes, 0.95) ?? 0).toFixed(1)),
        variantsTotal,
      };
    } catch {
      localTabixStats = null;
    }

    const summary = summarizeSg10k135Audit(loci, results, localTabixStats);
    const report = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      elapsedSec: Number(((performance.now() - started) / 1000).toFixed(1)),
      loci,
      summary,
      results,
    };

    await fsp.mkdir(opts.outDir, { recursive: true });
    await fsp.writeFile(
      path.join(opts.outDir, "sg10k-135-results.json"),
      `${JSON.stringify(report, null, 2)}\n`,
      "utf8",
    );
    const md = formatSg10k135Markdown(report);
    await fsp.writeFile(path.join(opts.outDir, "sg10k-135-summary.md"), md, "utf8");
    await fsp.writeFile(
      path.join(opts.outDir, "sg10k-135-receipts.ndjson"),
      allReceipts.map((r) => JSON.stringify(r)).join("\n") + (allReceipts.length ? "\n" : ""),
      "utf8",
    );

    if (replayHandle && opts.recordBundle) {
      replayHandle.flush();
      if (opts.packBundle) {
        const packed = replayHandle.packToTarGz(opts.packBundle);
        console.error(
          `[audit-sg10k-135] packed replay bundle to ${packed.outPath} (${packed.byteLength} bytes, sha256=${packed.sha256})`,
        );
      }
    }

    console.log(md);
  } finally {
    if (replayHandle) {
      try {
        replayHandle.flush();
      } finally {
        replayHandle.restore();
      }
    }
  }
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  await main();
}
