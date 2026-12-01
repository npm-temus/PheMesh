#!/usr/bin/env node
/**
 * Reproducible 500-locus (250 EUR + 250 EAS) empirical audit harness across
 * all 19 live public biobank sources (automatically scoping to the 18 v1.0.0
 * public sources when replaying the frozen v1.0.0 replay bundle) via PheMesh's
 * federated comparison and 500 kb colocalization engines.
 *
 * Supports transparent content-addressed HTTP/LD/S3 replay recording
 * (`--record-bundle <dir>`, optional `--pack-bundle <out.tar.gz>`) and
 * strict-offline deterministic replay (`--replay-bundle <path>`).
 *
 * Archives full SHA-256 `SourceReceipt` provenance logs per locus, full
 * `coloc-inputs-500.ndjson.gz` regional inputs (with signed 1000G `rToLead`
 * and `r2ToLead` joined via `alignSignedLdColumns`), and complete diagnostics
 * for offline ablation, SuSiE calibration, and Pan-UKBB multi-ancestry audits.
 *
 * Usage:
 *   node scripts/audit-500-loci.mjs --manifest benchmarks/loci/seed-loci.json --dry-run
 *   node scripts/audit-500-loci.mjs --manifest benchmarks/loci/loci-500-eur-eas.json \
 *     --out benchmarks/results/audit-500 --record-bundle /tmp/phemesh-replay
 *   node scripts/audit-500-loci.mjs --manifest benchmarks/loci/loci-500-eur-eas.json \
 *     --out /tmp/audit-replay --replay-bundle /tmp/phemesh-replay
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import zlib from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const DEFAULT_INPUT = path.join(ROOT, "benchmarks/loci/seed-loci.json");
const DEFAULT_OUT_DIR = path.join(ROOT, "benchmarks/results/audit-500");
const DOCUMENTED_QUANT_PORTAL_FALLBACK_N = {
  "estbb-ukb-nmr": 599_249,
};

const SWEEP_P12_KEYS = [
  ["5e-5", 5e-5],
  ["1e-5", 1e-5],
  ["5e-6", 5e-6],
  ["1e-6", 1e-6],
];

const LAB_CORRELATE_PATTERNS = [
  {
    trigger: /(?:type\s*2|t2d|diabetes|dm2|e11|250\.2)/i,
    match: /(?:gluc|hba1c|glycat|fasting|insulin|diabet|t2d|250\.2|e11)/i,
  },
  {
    trigger: /(?:hyperchol|ldl|apob|cholesterol|total_c|ldlc)/i,
    match: /(?:ldl|chol|apob|hyperchol|lipid|non[-_ ]?hdl)/i,
  },
  {
    trigger: /(?:hdl|apoa)/i,
    match: /(?:hdl|apoa|chol|lipid)/i,
  },
  {
    trigger: /(?:triglyc|\btg\b)/i,
    match: /(?:triglyc|serum_tg|total_tg|vldl_tg|\btg\b|lipid)/i,
  },
  {
    trigger: /(?:hypertens|blood pressure|sbp|dbp|401)/i,
    match: /(?:hypertens|systolic|diastolic|sbp|dbp|blood pressure|pulse pressure|401)/i,
  },
  {
    trigger: /(?:coronary|\bchd\b|\bcad\b|ischemic|ischaemic|myocardial)/i,
    match: /(?:coronary|chd|cad|myocardial|ischemic|ischaemic|ldl|apob|lipoprotein)/i,
  },
  {
    trigger: /(?:gout|urate|uric)/i,
    match: /(?:gout|urate|uric|\bua\b|274)/i,
  },
  {
    trigger: /(?:obesity|\bbmi\b|adiposity)/i,
    match: /(?:bmi|body mass|obesity|waist|weight|fat|278)/i,
  },
  {
    trigger: /(?:asthma)/i,
    match: /(?:asthma|eosinophil|fev1|fvc|ige|495)/i,
  },
  {
    trigger: /(?:atopic|dermatit|eczema)/i,
    match: /(?:atopic|dermatit|eczema|eosinophil|ige)/i,
  },
  {
    trigger: /(?:cholelith|gallstone)/i,
    match: /(?:cholelith|gallstone|bilirubin|ggt|alp|alt|ast|574)/i,
  },
  {
    trigger: /(?:rheumat|arthritis)/i,
    match: /(?:rheumat|arthritis|crp|c[-_ ]?reactive|714)/i,
  },
  {
    trigger: /(?:glaucoma)/i,
    match: /(?:glaucoma|intraocular|iop|365)/i,
  },
  {
    trigger: /(?:atrial|fibrill|flutter)/i,
    match: /(?:atrial|fibrill|flutter|ecg|heart rate|427)/i,
  },
  {
    trigger: /(?:prostate)/i,
    match: /(?:prostate|psa|185)/i,
  },
  {
    trigger: /(?:breast)/i,
    match: /(?:breast|174)/i,
  },
];

function createRepoJiti() {
  return createJiti(import.meta.url, {
    alias: {
      "server-only": path.join(ROOT, "node_modules/server-only/empty.js"),
      "@": path.join(ROOT, "src"),
    },
  });
}

function installReplayBundleIfRequested(opts) {
  if (!opts.recordBundle && !opts.replayBundle) return null;
  const jiti = createRepoJiti();
  const { installReplayFetch } = jiti(path.join(ROOT, "src/lib/pheweb/replay-bundle.ts"));
  if (opts.recordBundle) {
    return installReplayFetch({ mode: "record", bundlePath: opts.recordBundle });
  }
  return installReplayFetch({
    mode: "replay",
    bundlePath: opts.replayBundle,
    strictOffline: true,
  });
}

function loadAuditRuntimeModules() {
  const jiti = createRepoJiti();
  return {
    datasets: jiti(path.join(ROOT, "src/lib/datasets.ts")),
    localDataset: jiti(path.join(ROOT, "src/lib/pheweb/local-dataset.ts")),
    publicSource: jiti(path.join(ROOT, "src/lib/pheweb/public-source.ts")),
    tabix: jiti(path.join(ROOT, "src/lib/pheweb/tabix.ts")),
    catalog: jiti(path.join(ROOT, "src/lib/pheweb/catalog.ts")),
    provenance: jiti(path.join(ROOT, "src/lib/pheweb/provenance.ts")),
    compareQuery: jiti(path.join(ROOT, "src/features/global-variant-compare/query.ts")),
    compareServer: jiti(path.join(ROOT, "src/features/global-variant-compare/server.ts")),
    model: jiti(path.join(ROOT, "src/features/global-variant-compare/model.ts")),
    alleleAlignment: jiti(path.join(ROOT, "src/lib/genomics/allele-alignment.ts")),
    colocEligibility: jiti(path.join(ROOT, "src/lib/genomics/coloc-eligibility.ts")),
    coloc: jiti(path.join(ROOT, "src/lib/genomics/coloc.ts")),
    liftover: jiti(path.join(ROOT, "src/lib/genomics/liftover.ts")),
    normalMath: jiti(path.join(ROOT, "src/lib/genomics/normal-math.ts")),
    transferability: jiti(path.join(ROOT, "src/lib/genomics/transferability.ts")),
    ld: jiti(path.join(ROOT, "src/features/regional-page/ld.ts")),
    portal: jiti(path.join(ROOT, "src/features/regional-page/portal.ts")),
  };
}

function requireNextArg(argv, index, flag) {
  const val = argv[index + 1];
  if (val === undefined || val === "" || val.startsWith("--")) {
    throw new Error(`${flag} requires a value.`);
  }
  return val;
}

export function parseAuditArgs(argv) {
  const opts = {
    input: DEFAULT_INPUT,
    apiBase: null,
    outDir: DEFAULT_OUT_DIR,
    limit: null,
    concurrency: 2,
    regional: true,
    resume: false,
    dryRun: false,
    recordBundle: null,
    replayBundle: null,
    packBundle: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--regional") opts.regional = true;
    else if (arg === "--no-regional") opts.regional = false;
    else if (arg === "--resume") opts.resume = true;
    else if (arg === "--input" || arg === "--manifest") {
      opts.input = path.resolve(requireNextArg(argv, i, arg));
      i += 1;
    } else if (arg === "--api-base") {
      opts.apiBase = requireNextArg(argv, i, arg).replace(/\/+$/, "");
      i += 1;
    } else if (arg === "--out-dir" || arg === "--out") {
      opts.outDir = path.resolve(requireNextArg(argv, i, arg));
      i += 1;
    } else if (arg === "--limit") {
      opts.limit = Number(requireNextArg(argv, i, arg));
      i += 1;
    } else if (arg === "--concurrency") {
      opts.concurrency = Number(requireNextArg(argv, i, arg));
      i += 1;
    } else if (arg === "--record-bundle") {
      opts.recordBundle = path.resolve(requireNextArg(argv, i, arg));
      i += 1;
    } else if (arg === "--replay-bundle") {
      opts.replayBundle = path.resolve(requireNextArg(argv, i, arg));
      i += 1;
    } else if (arg === "--pack-bundle") {
      opts.packBundle = path.resolve(requireNextArg(argv, i, arg));
      i += 1;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  if (!opts.help) {
    if (opts.limit !== null && (!Number.isSafeInteger(opts.limit) || opts.limit < 1)) {
      throw new Error("--limit must be a positive integer.");
    }
    if (!Number.isSafeInteger(opts.concurrency) || opts.concurrency < 1 || opts.concurrency > 8) {
      throw new Error("--concurrency must be an integer between 1 and 8.");
    }
    if (opts.recordBundle && opts.replayBundle) {
      throw new Error("Cannot pass both --record-bundle and --replay-bundle.");
    }
    if (opts.packBundle && !opts.recordBundle) {
      throw new Error("--pack-bundle requires --record-bundle <dir>.");
    }
    if (opts.apiBase && (opts.recordBundle || opts.replayBundle)) {
      throw new Error("--record-bundle and --replay-bundle require direct in-process execution (omit --api-base).");
    }
  }
  return opts;
}

export function parseLocusManifestText(rawText, filename = "manifest.json") {
  if (filename.endsWith(".tsv") || filename.endsWith(".csv")) {
    const delim = filename.endsWith(".csv") ? "," : "\t";
    const lines = rawText.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) return [];
    const headers = lines[0].split(delim).map((h) => h.trim());
    return lines.slice(1).map((line) => {
      const cols = line.split(delim);
      const row = {};
      headers.forEach((h, idx) => {
        row[h] = cols[idx]?.trim() ?? "";
      });
      return {
        locusId: row.locusId || row.id || row.rsid,
        discoveryAncestry: row.discoveryAncestry || "European",
        gene: row.gene || null,
        rsid: row.rsid,
        chrom: row.chrom,
        pos38: Number(row.pos38),
        pos37: row.pos37 ? Number(row.pos37) : null,
        ref: row.ref,
        alt: row.alt,
        traitQuery: row.traitQuery || "",
        discoveryDataset: row.discoveryDataset || null,
        discoveryTrait: row.discoveryTrait || null,
        targetDataset: row.targetDataset || null,
        targetTrait: row.targetTrait || null,
      };
    });
  }
  const parsed = JSON.parse(rawText);
  const list = Array.isArray(parsed) ? parsed : parsed.loci;
  if (!Array.isArray(list)) {
    throw new Error("Locus manifest JSON must be an array or an object with a `loci` array.");
  }
  return list;
}

function medianNumber(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function makeEmptyPriorSensitivityCounts() {
  const sweep = {};
  for (const [key, p12] of SWEEP_P12_KEYS) {
    sweep[key] = { p12, ppH4Ge080: 0, ppH4Ge050: 0 };
  }
  return {
    priorRobustH4: 0,
    priorSensitiveH4: 0,
    sweep,
  };
}

/**
 * Summarize per-locus audit records into publication-grade counts and rates
 * for every harmonization, scale, overlap, coloc, prior-sensitivity, MIS
 * heterogeneity, and 5-state transferability failure mode.
 */
export function aggregateAuditRecords(records) {
  const totals = {
    lociAudited: records.length,
    eurLoci: 0,
    easLoci: 0,
    totalReadyCohortRows: 0,
    totalFlippedRows: 0,
    totalStrandRows: 0,
    totalPalindromicRows: 0,
    totalPalindromicAmbiguousRows: 0,
    totalStrandFlipSuspectedRows: 0,
    totalIncompatibleRows: 0,
    totalLiftoverRescues: 0,
    lociWithAnyFlip: 0,
    lociWithPalindromicTrap: 0,
    lociWithMixedScales: 0,
    lociWithUnconfirmedScaleRows: 0,
    lociWithSampleOverlap: 0,
    totalUnconfirmedScaleRows: 0,
    colocAttempted: 0,
    colocPassed: 0,
    colocHttpErrors: 0,
    colocH4Count: 0,
    colocH3Count: 0,
    colocCoverageGated: 0,
    colocHlaBlocked: 0,
    colocSpaDiscordant: 0,
    colocMultiSignal: 0,
    colocLdUnchecked: 0,
    ldUncheckedH4Count: 0,
    priorSensitivityCounts: makeEmptyPriorSensitivityCounts(),
    transferabilityCounts: {
      direct_replication: 0,
      ld_proxy_coloc_rescue: 0,
      power_limited_null: 0,
      ld_hitchhiking_distinct: 0,
      powered_ancestry_heterogeneous: 0,
    },
    nullReasonCounts: {
      target_variant_or_trait_absent: 0,
      scale_unconfirmed_or_mismatched: 0,
      underpowered: 0,
      missing_se: 0,
    },
    totalSourceReceipts: 0,
  };

  const i2WithinValues = [];
  const i2BetweenValues = [];
  const tau2Values = [];
  const eafShareValues = [];
  const betaShareValues = [];
  const csNarrowingValues = [];

  for (const rec of records) {
    if (rec.discoveryAncestry === "East Asian") totals.easLoci += 1;
    else totals.eurLoci += 1;

    const s = rec.compareSummary ?? {};
    totals.totalReadyCohortRows += s.visibleRowCount ?? 0;
    totals.totalFlippedRows += s.flippedCount ?? 0;
    totals.totalStrandRows += s.strandCount ?? 0;
    totals.totalPalindromicRows += s.palindromicCount ?? 0;
    totals.totalPalindromicAmbiguousRows += s.palindromicAmbiguousCount ?? 0;
    totals.totalStrandFlipSuspectedRows += s.strandFlipSuspectedCount ?? 0;
    totals.totalIncompatibleRows += s.incompatibleCount ?? 0;
    totals.totalUnconfirmedScaleRows += s.unplottedScaleCount ?? 0;
    totals.totalLiftoverRescues += rec.liftoverRescueCount ?? 0;

    if ((s.flippedCount ?? 0) > 0) totals.lociWithAnyFlip += 1;
    if ((s.palindromicAmbiguousCount ?? 0) + (s.strandFlipSuspectedCount ?? 0) > 0) {
      totals.lociWithPalindromicTrap += 1;
    }
    if (s.mixedScales) totals.lociWithMixedScales += 1;
    if ((s.unplottedScaleCount ?? 0) > 0) totals.lociWithUnconfirmedScaleRows += 1;
    if ((s.overlapCount ?? 0) > 0) totals.lociWithSampleOverlap += 1;
    totals.totalSourceReceipts += rec.sourceReceipts?.length ?? 0;

    if (Array.isArray(rec.misHeterogeneity)) {
      for (const het of rec.misHeterogeneity) {
        if (typeof het.i2Within === "number" && Number.isFinite(het.i2Within) && (het.dfWithin ?? 0) > 0) {
          i2WithinValues.push(het.i2Within * 100);
        }
        if (typeof het.i2Between === "number" && Number.isFinite(het.i2Between) && (het.dfBetween ?? 0) > 0) {
          i2BetweenValues.push(het.i2Between * 100);
        }
        if (typeof het.tau2PauleMandel === "number" && Number.isFinite(het.tau2PauleMandel)) {
          tau2Values.push(het.tau2PauleMandel);
        }
        if (het.eafVsBeta) {
          if (typeof het.eafVsBeta.eafDispersionShare === "number" && Number.isFinite(het.eafVsBeta.eafDispersionShare)) {
            eafShareValues.push(het.eafVsBeta.eafDispersionShare * 100);
          }
          if (typeof het.eafVsBeta.betaDispersionShare === "number" && Number.isFinite(het.eafVsBeta.betaDispersionShare)) {
            betaShareValues.push(het.eafVsBeta.betaDispersionShare * 100);
          }
        }
      }
    }

    if (rec.coloc) {
      totals.colocAttempted += 1;
      if (rec.coloc.status === "ok") {
        totals.colocPassed += 1;
        if (rec.coloc.verdict === "colocalized_h4") {
          totals.colocH4Count += 1;
          if (rec.coloc.priorRobustH4 === true) {
            totals.priorSensitivityCounts.priorRobustH4 += 1;
          } else if (rec.coloc.flags?.includes("PRIOR_SENSITIVE_H4") || rec.coloc.priorRobustH4 === false) {
            totals.priorSensitivityCounts.priorSensitiveH4 += 1;
          }
          if (rec.coloc.flags?.includes("LD_UNAVAILABLE_MULTI_SIGNAL_UNCHECKED")) {
            totals.ldUncheckedH4Count += 1;
          }
        }
        if (rec.coloc.verdict === "distinct_signals_h3") totals.colocH3Count += 1;
        if (Array.isArray(rec.coloc.priorSensitivity)) {
          for (const pt of rec.coloc.priorSensitivity) {
            if (!pt || typeof pt.p12 !== "number" || typeof pt.ppH4 !== "number" || !Number.isFinite(pt.ppH4)) {
              continue;
            }
            const matchedKey = SWEEP_P12_KEYS.find(([, target]) => Math.abs(pt.p12 - target) <= target * 1e-6);
            if (!matchedKey) continue;
            const bucket = totals.priorSensitivityCounts.sweep[matchedKey[0]];
            if (pt.ppH4 >= 0.8) bucket.ppH4Ge080 += 1;
            if (pt.ppH4 >= 0.5) bucket.ppH4Ge050 += 1;
          }
        }
        const narrowing = rec.coloc.csNarrowingFactor?.vsMinSingleCs;
        if (typeof narrowing === "number" && Number.isFinite(narrowing) && narrowing > 0) {
          csNarrowingValues.push(narrowing);
        }
      } else if (rec.coloc.status === "http_error") {
        totals.colocHttpErrors += 1;
      } else if (rec.coloc.status === "coverage_gate_failed") {
        totals.colocCoverageGated += 1;
      } else if (rec.coloc.blockCode === "HLA_EXCLUDED_BY_DEFAULT") {
        totals.colocHlaBlocked += 1;
      }
      if (rec.coloc.flags?.includes("SPA_DISCORDANCE")) totals.colocSpaDiscordant += 1;
      if (rec.coloc.flags?.includes("MULTI_SIGNAL_WARNING")) totals.colocMultiSignal += 1;
      if (rec.coloc.flags?.includes("LD_UNAVAILABLE_MULTI_SIGNAL_UNCHECKED")) totals.colocLdUnchecked += 1;
    }

    const state = rec.transferability?.state;
    if (state && state in totals.transferabilityCounts) {
      totals.transferabilityCounts[state] += 1;
    }
    const nullReason = rec.transferability?.nullReason;
    if (state === "power_limited_null" && nullReason && nullReason in totals.nullReasonCounts) {
      totals.nullReasonCounts[nullReason] += 1;
    }
  }

  const pct = (n, d) => (d > 0 ? Number(((n / d) * 100).toFixed(2)) : 0);
  const round2 = (v) => (v !== null ? Number(v.toFixed(2)) : null);
  const round4 = (v) => (v !== null ? Number(v.toFixed(4)) : null);
  return {
    ...totals,
    rates: {
      lociWithFlipPct: pct(totals.lociWithAnyFlip, totals.lociAudited),
      lociWithPalindromicTrapPct: pct(totals.lociWithPalindromicTrap, totals.lociAudited),
      lociWithMixedScalesPct: pct(totals.lociWithMixedScales, totals.lociAudited),
      lociWithSampleOverlapPct: pct(totals.lociWithSampleOverlap, totals.lociAudited),
      rowFlipRatePct: pct(totals.totalFlippedRows, totals.totalReadyCohortRows),
      rowUnconfirmedScaleRatePct: pct(totals.totalUnconfirmedScaleRows, totals.totalReadyCohortRows),
    },
    medians: {
      misI2WithinPct: round2(medianNumber(i2WithinValues)),
      misI2BetweenPct: round2(medianNumber(i2BetweenValues)),
      misTau2PauleMandel: round4(medianNumber(tau2Values)),
      misEafDispersionSharePct: round2(medianNumber(eafShareValues)),
      misBetaDispersionSharePct: round2(medianNumber(betaShareValues)),
      csNarrowingRatio: round2(medianNumber(csNarrowingValues)),
      misEvaluatedLoci: tau2Values.length,
      csNarrowingEvaluatedLoci: csNarrowingValues.length,
    },
  };
}

export function formatAuditMarkdown(summary, meta = {}) {
  const m = summary.medians ?? {};
  const nr = summary.nullReasonCounts ?? {};
  const ps = summary.priorSensitivityCounts ?? makeEmptyPriorSensitivityCounts();
  const lines = [
    "# PheMesh Federated Biobank Empirical Workload Summary",
    "",
    `- **Generated:** ${meta.generatedAt ?? new Date().toISOString()}`,
    `- **Loci evaluated:** ${summary.lociAudited} (${summary.eurLoci} European, ${summary.easLoci} East Asian)`,
    `- **Total archived SHA-256 source receipts:** ${summary.totalSourceReceipts}`,
    "",
    "## Harmonization, Scale & Overlap Contract Activation",
    "",
    "| Metric | Count | Rate (%) |",
    "| --- | ---: | ---: |",
    `| Loci with >=1 effect-allele reorientation | ${summary.lociWithAnyFlip} / ${summary.lociAudited} | ${summary.rates.lociWithFlipPct.toFixed(1)} |`,
    `| Loci with palindromic allele check (ambiguous or STRAND_FLIP_SUSPECTED) | ${summary.lociWithPalindromicTrap} / ${summary.lociAudited} | ${summary.rates.lociWithPalindromicTrapPct.toFixed(1)} |`,
    `| Loci with mixed regression scales (partitioned) | ${summary.lociWithMixedScales} / ${summary.lociAudited} | ${summary.rates.lociWithMixedScalesPct.toFixed(1)} |`,
    `| Loci with documented participant overlap | ${summary.lociWithSampleOverlap} / ${summary.lociAudited} | ${summary.rates.lociWithSampleOverlapPct.toFixed(1)} |`,
    `| Total cohort rows with REF/ALT flip | ${summary.totalFlippedRows} / ${summary.totalReadyCohortRows} | ${summary.rates.rowFlipRatePct.toFixed(1)} |`,
    `| Total cohort rows with STRAND_FLIP_SUSPECTED | ${summary.totalStrandFlipSuspectedRows} | — |`,
    `| Total reciprocal GRCh38↔GRCh37 liftover rescues | ${summary.totalLiftoverRescues} | — |`,
    `| Total unconfirmed-scale rows kept table-only | ${summary.totalUnconfirmedScaleRows} / ${summary.totalReadyCohortRows} | ${summary.rates.rowUnconfirmedScaleRatePct.toFixed(1)} |`,
    "",
    "## 500 kb Colocalization & 5-State Cross-Ancestry Transferability",
    "",
    "| Category | Count |",
    "| --- | ---: |",
    `| 500 kb coloc pairs attempted | ${summary.colocAttempted} |`,
    `| Colocalized (PP_H4 >= 0.80) | ${summary.colocH4Count} |`,
    `|   └─ Prior-robust H4 (all Wallace p12 >= 0.80) | ${ps.priorRobustH4 ?? 0} |`,
    `|   └─ Prior-sensitive H4 | ${ps.priorSensitiveH4 ?? 0} |`,
    `|   └─ LD-unchecked H4 (LD_UNAVAILABLE_MULTI_SIGNAL_UNCHECKED) | ${summary.ldUncheckedH4Count ?? 0} |`,
    `| Distinct causal signals (PP_H3 >= 0.80) | ${summary.colocH3Count} |`,
    `| Fail-closed coverage gate (<80% CS retained) | ${summary.colocCoverageGated} |`,
    `| Default HLA exclusions | ${summary.colocHlaBlocked} |`,
    `| SPA_DISCORDANCE flags | ${summary.colocSpaDiscordant} |`,
    `| MULTI_SIGNAL_WARNING flags | ${summary.colocMultiSignal} |`,
    `| Transferability: Direct replication | ${summary.transferabilityCounts.direct_replication} |`,
    `| Transferability: LD-proxy / coloc rescue | ${summary.transferabilityCounts.ld_proxy_coloc_rescue} |`,
    `| Transferability: Power-limited null | ${summary.transferabilityCounts.power_limited_null} |`,
    `|   └─ Null reason: Target variant or trait absent | ${nr.target_variant_or_trait_absent ?? 0} |`,
    `|   └─ Null reason: Scale unconfirmed or mismatched | ${nr.scale_unconfirmed_or_mismatched ?? 0} |`,
    `|   └─ Null reason: Underpowered | ${nr.underpowered ?? 0} |`,
    `|   └─ Null reason: Missing SE | ${nr.missing_se ?? 0} |`,
    `| Transferability: LD hitchhiking / distinct causal | ${summary.transferabilityCounts.ld_hitchhiking_distinct} |`,
    `| Transferability: Powered cohort-discordant | ${summary.transferabilityCounts.powered_ancestry_heterogeneous} |`,
    "",
    "## Zero-Overlap MIS Heterogeneity & Credible-Set Narrowing Medians",
    "",
    "| Aggregate Metric | Median |",
    "| --- | ---: |",
    `| MIS within-ancestry heterogeneity (I²_within) | ${m.misI2WithinPct != null ? `${m.misI2WithinPct.toFixed(1)}%` : "n/a"} |`,
    `| MIS between-ancestry heterogeneity (I²_between) | ${m.misI2BetweenPct != null ? `${m.misI2BetweenPct.toFixed(1)}%` : "n/a"} |`,
    `| MIS Paule–Mandel between-study variance (τ²) | ${m.misTau2PauleMandel != null ? m.misTau2PauleMandel.toFixed(4) : "n/a"} |`,
    `| MIS EAF-shift variance share | ${m.misEafDispersionSharePct != null ? `${m.misEafDispersionSharePct.toFixed(1)}%` : "n/a"} |`,
    `| MIS β-shift variance share | ${m.misBetaDispersionSharePct != null ? `${m.misBetaDispersionSharePct.toFixed(1)}%` : "n/a"} |`,
    `| Joint 95% credible-set narrowing ratio (vs smaller single CS) | ${m.csNarrowingRatio != null ? `${m.csNarrowingRatio.toFixed(2)}×` : "n/a"} |`,
  ];
  return `${lines.join("\n")}\n`;
}

function findTraitOverrideKey(cohorts, datasetId, phenocode) {
  if (!datasetId || !phenocode) return null;
  const cohort = (cohorts ?? []).find((c) => c.datasetId === datasetId && c.status === "ready");
  if (!cohort || !Array.isArray(cohort.associations)) return null;
  // Require strict exact phenocode equality — never silently substitute an unrelated phenotype.
  const exact = cohort.associations.find((a) => a.phenocode === phenocode);
  return exact?.key ?? null;
}

function resolveAuditVariantQuery(locus) {
  if (typeof locus.query === "string" && locus.query.trim()) return locus.query.trim();
  const rsid = typeof locus.rsid === "string" ? locus.rsid.trim() : "";
  if (/^rs\d+$/i.test(rsid)) return rsid;
  if (locus.chrom && locus.pos38 && locus.ref && locus.alt) {
    return `${locus.chrom}-${locus.pos38}-${locus.ref}-${locus.alt}`;
  }
  return rsid;
}

function defaultLdPopForDataset(dataset) {
  if (dataset.defaultLdPopulation) return dataset.defaultLdPopulation;
  if (dataset.ancestryGroup === "East Asian") return "EAS";
  if (dataset.ancestryGroup === "European") return "EUR";
  if (dataset.ancestryGroup === "African") return "AFR";
  if (dataset.ancestryGroup === "South Asian") return "SAS";
  if (dataset.ancestryGroup === "Admixed American") return "AMR";
  return "ALL";
}

function buildWindowAround(chrom, centerPos, windowKb = 500) {
  const spanBp = Math.min(500_000, Math.max(10_000, Math.round(windowKb * 1000)));
  const half = Math.floor(spanBp / 2);
  const start = Math.max(1, centerPos - half);
  const end = start + spanBp;
  return { chrom, start, end };
}

function normalizeChromCode(chrom) {
  return String(chrom).trim().replace(/^chr/i, "").toUpperCase();
}

function firstPositive(rows, pick) {
  for (const row of rows) {
    const v = pick(row);
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  }
  return null;
}

function findLeadSnp(snps, normalMath) {
  let best = null;
  let bestScore = -1;
  for (const s of snps) {
    if (s.beta === null || !Number.isFinite(s.beta)) continue;
    const zInfo = normalMath.zFromPvalOrMlogp(s.pval, s.mlogp);
    const hasPositiveSe = s.se !== null && Number.isFinite(s.se) && s.se > 0;
    if (!hasPositiveSe && (!zInfo || s.beta === 0)) continue;
    const score = zInfo ? zInfo.mlogp : normalMath.mlogpFromZ(Math.abs(s.beta / s.se));
    if (Number.isFinite(score) && score > bestScore) {
      bestScore = score;
      best = s;
    }
  }
  return best;
}

function joinSignedLdColumnsToSnps(snps, columns, lead, ldMod) {
  const { matches, matched, signedMatched } = ldMod.alignSignedLdColumns(snps, columns, lead);
  const out = snps.map((snp, idx) => {
    const match = matches[idx];
    if (!match) return snp;
    return {
      ...snp,
      r2ToLead: match.r2,
      rToLead: match.r,
    };
  });
  return { snps: out, matched, signedMatched };
}

function summarizeSingleCohortCs(cs) {
  if (!cs) return null;
  return {
    validSnpCount: cs.validSnpCount,
    csSize: cs.csSize,
    csMass: cs.csMass,
    retainedSnpsInIntersection: cs.retainedSnpsInIntersection,
    retainedMass: cs.retainedMass,
    retainedFraction: cs.retainedFraction,
    leadVariantId: cs.leadVariantId,
    leadPip: cs.leadPip,
    leadMlogp: cs.leadMlogp,
    activeSignalPosterior: cs.activeSignalPosterior ?? null,
    flatnessPosterior: cs.flatnessPosterior ?? null,
    maxDroppedMlogp: cs.maxDroppedMlogp ?? null,
    nullCohortCoverageExempt: cs.nullCohortCoverageExempt ?? false,
  };
}

function resolvePairOverlap(c1, c2, ds1, ds2, phase, runtime) {
  const warnings = [];
  if (ds1.id === ds2.id) {
    warnings.push({
      id: "same-dataset",
      label: "Same biobank sample overlap",
      datasetIds: [ds1.id],
      explanation: `Both cohorts originate from ${ds1.shortName} (${ds1.id}).`,
    });
  }
  const pair = [c1, c2];
  const bbjRow = pair.find((c) => c.datasetId === "bbj");
  const bbjExternalMeta = bbjRow
    ? runtime.model.isExternalAncestryMetaTrait(
        { datasetId: bbjRow.datasetId, ancestryGroup: bbjRow.ancestryGroup },
        { phenocode: bbjRow.phenocode, label: bbjRow.label ?? bbjRow.phenocode, category: bbjRow.category },
      )
    : false;
  const kogesRow = pair.find((c) => c.datasetId === "koges");
  let kogesBbjMeta;
  if (kogesRow) {
    const code = String(kogesRow.phenocode ?? "").trim();
    const cat = String(kogesRow.category ?? "").trim();
    const isMeta = /^META_/i.test(code) || /meta-analysis with bbj/i.test(cat);
    const isExplicitNative = /^KoGES_/i.test(code) && !isMeta;
    kogesBbjMeta = phase === "pre" ? isMeta : isExplicitNative ? false : true;
  }
  warnings.push(
    ...runtime.alleleAlignment.detectCohortOverlaps([c1.datasetId, c2.datasetId], {
      bbjExternalMeta,
      kogesBbjMeta,
    }),
  );
  return warnings;
}

async function loadCohortForColocInProcess({ dataset, trait, targetBuild, centerChrom, centerPosOnTarget, windowKb, runtime }) {
  const started = performance.now();
  const ldPopulation = defaultLdPopForDataset(dataset);
  const cohortBuild = dataset.genomeBuild;
  const emptyLeadLd = {
    ldStatus: "skipped",
    ldPopulation,
    ldPanel: null,
    ldMetric: null,
    leadVariantId: null,
    matchedSnps: 0,
    signedMatchedSnps: 0,
  };

  if (!cohortBuild) {
    return {
      meta: {
        datasetId: dataset.id,
        elapsedMs: Math.round(performance.now() - started),
        ldStatus: "skipped",
        ldMatchedSnps: 0,
        error: "Genome build unavailable.",
        phenocode: trait,
        label: trait,
        category: null,
        ancestryGroup: dataset.ancestryGroup,
      },
      leadLd: emptyLeadLd,
      colocInput: null,
    };
  }

  let fetchWindow;
  const needsLiftover = cohortBuild !== targetBuild;
  if (needsLiftover) {
    const liftedCenter = runtime.liftover.liftoverVariant(
      { chrom: centerChrom, pos: centerPosOnTarget, ref: "A", alt: "C" },
      targetBuild,
      cohortBuild,
    );
    if (!liftedCenter.ok) {
      return {
        meta: {
          datasetId: dataset.id,
          elapsedMs: Math.round(performance.now() - started),
          ldStatus: "skipped",
          ldMatchedSnps: 0,
          error: `Center coordinate liftover failed (${liftedCenter.reason}).`,
          phenocode: trait,
          label: trait,
          category: null,
          ancestryGroup: dataset.ancestryGroup,
        },
        leadLd: emptyLeadLd,
        colocInput: null,
      };
    }
    fetchWindow = buildWindowAround(liftedCenter.liftedVariant.chrom, liftedCenter.liftedVariant.pos, windowKb);
  } else {
    fetchWindow = buildWindowAround(centerChrom, centerPosOnTarget, windowKb);
  }

  let catalogMatch = { label: null, category: null, cases: null, controls: null, samples: null, oddsRatio: null };
  let rawSnps = [];

  try {
    if (dataset.source === "public") {
      const [catalog, regionalRows] = await Promise.all([
        runtime.publicSource.publicPhenotypes(dataset).catch(() => []),
        runtime.publicSource.publicRegion(dataset, trait, fetchWindow),
      ]);
      const phenoEntry = catalog.find((row) => row.phenocode === trait);
      const resolvedSamples =
        phenoEntry?.samples ??
        firstPositive(regionalRows, (r) => r.samples) ??
        DOCUMENTED_QUANT_PORTAL_FALLBACK_N[dataset.id] ??
        null;
      catalogMatch = {
        label: phenoEntry?.label ?? regionalRows[0]?.label ?? trait,
        category: phenoEntry?.category ?? regionalRows[0]?.category ?? null,
        cases: phenoEntry?.cases ?? firstPositive(regionalRows, (r) => r.cases),
        controls: phenoEntry?.controls ?? firstPositive(regionalRows, (r) => r.controls),
        samples: resolvedSamples,
        oddsRatio: phenoEntry?.oddsRatio ?? firstPositive(regionalRows, (r) => r.oddsRatio),
      };
      rawSnps = regionalRows.flatMap((row) => {
        if (!row.chrom || row.pos === null || !row.ref || !row.alt) return [];
        return [
          {
            chrom: row.chrom,
            pos: row.pos,
            ref: row.ref,
            alt: row.alt,
            beta: row.beta,
            se: row.se,
            pval: row.pval,
            mlogp: row.mlogp ?? null,
            af: row.af,
            maf: row.maf,
            n: row.samples ?? (row.cases !== null && row.controls !== null ? row.cases + row.controls : null),
            rsid: row.rsids?.split(/[,;]/)[0]?.trim() || null,
          },
        ];
      });
    } else {
      const cat = runtime.catalog.getCatalog();
      const seriesEntry = cat.series.find((s) => s.phenocode === trait || s.trait === trait);
      const localRows = await runtime.tabix.seriesRegion(
        seriesEntry?.trait ?? trait,
        seriesEntry?.ancestry ?? "all",
        fetchWindow.chrom,
        fetchWindow.start,
        fetchWindow.end,
      );
      if (!localRows) throw new Error(`Local regional series unavailable for trait ${trait}.`);
      catalogMatch = {
        label: seriesEntry?.traitLabel ?? trait,
        category: seriesEntry?.category ?? null,
        cases: seriesEntry?.numCases ?? null,
        controls: seriesEntry?.numControls ?? null,
        samples: seriesEntry?.numSamples ?? null,
        oddsRatio: null,
      };
      rawSnps = localRows.map((row) => ({
        chrom: row.chrom,
        pos: row.pos,
        ref: row.ref,
        alt: row.alt,
        beta: row.beta,
        se: row.se,
        pval: row.pval,
        mlogp: null,
        af: row.af,
        maf: row.af !== null ? Math.min(row.af, 1 - row.af) : null,
        n: catalogMatch.samples,
        rsid: row.rsids?.[0] ?? null,
      }));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      meta: {
        datasetId: dataset.id,
        elapsedMs: Math.round(performance.now() - started),
        ldStatus: "skipped",
        ldMatchedSnps: 0,
        error: message,
        phenocode: trait,
        label: catalogMatch.label ?? trait,
        category: catalogMatch.category,
        ancestryGroup: dataset.ancestryGroup,
      },
      leadLd: emptyLeadLd,
      colocInput: null,
    };
  }

  const eligibility = runtime.colocEligibility.classifyColocEligibility({
    datasetId: dataset.id,
    binaryEffectScale: dataset.binaryEffectScale,
    traitScalePolicy: dataset.traitScalePolicy,
    phenocode: trait,
    label: catalogMatch.label,
    category: catalogMatch.category,
    cases: catalogMatch.cases,
    controls: catalogMatch.controls,
    samples: catalogMatch.samples,
    oddsRatio: catalogMatch.oddsRatio,
  });

  if (!eligibility.eligible) {
    return {
      meta: {
        datasetId: dataset.id,
        elapsedMs: Math.round(performance.now() - started),
        ldStatus: "skipped",
        ldMatchedSnps: 0,
        eligibility,
        phenocode: trait,
        label: catalogMatch.label ?? trait,
        category: catalogMatch.category,
        ancestryGroup: dataset.ancestryGroup,
      },
      leadLd: emptyLeadLd,
      colocInput: null,
    };
  }

  // Fetch ancestry-matched 1000G signed LD in the cohort's native build BEFORE liftover.
  let snpsWithLd = rawSnps;
  let ldStatus = "skipped";
  let ldMatchedSnps = 0;
  let ldSignedMatchedSnps = 0;
  let ldPanel = null;
  let ldMetric = null;
  let leadVariantId = null;

  if (rawSnps.length >= 2) {
    const lead = findLeadSnp(rawSnps, runtime.normalMath);
    const panelVar = lead ? runtime.ld.toPanelVariant(`${lead.chrom}:${lead.pos}:${lead.ref}:${lead.alt}`) : null;
    if (lead) leadVariantId = `${normalizeChromCode(lead.chrom)}:${lead.pos}:${lead.ref.toUpperCase()}:${lead.alt.toUpperCase()}`;
    if (lead && panelVar) {
      const panelVariants =
        panelVar.ref.length === panelVar.alt.length
          ? [panelVar.panel, panelVar.swapped]
          : [panelVar.panel];
      const ldOutcome = await runtime.portal.portalLd({
        window: fetchWindow,
        pop: ldPopulation,
        panelVariants,
        build: cohortBuild,
      });
      if (ldOutcome.status === "ok") {
        const joined = joinSignedLdColumnsToSnps(
          rawSnps,
          ldOutcome.value.columns,
          { pos: lead.pos, ref: lead.ref, alt: lead.alt },
          runtime.ld,
        );
        snpsWithLd = joined.snps;
        ldMatchedSnps = joined.matched;
        ldSignedMatchedSnps = joined.signedMatched;
        ldPanel = ldOutcome.value.panel ?? null;
        ldMetric = ldOutcome.value.columns?.metric ?? null;
        ldStatus = "ok";
      } else if (ldOutcome.status === "empty") {
        ldStatus = "empty";
      } else {
        ldStatus = ldOutcome.reason === "disabled" ? "disabled" : "unavailable";
      }
    }
  }

  let finalSnps = snpsWithLd;
  if (needsLiftover) {
    const expectedChrom = normalizeChromCode(centerChrom);
    finalSnps = snpsWithLd.map((snp) => {
      const res = runtime.liftover.liftoverVariant(
        { chrom: snp.chrom, pos: snp.pos, ref: snp.ref, alt: snp.alt },
        cohortBuild,
        targetBuild,
      );
      if (!res.ok || normalizeChromCode(res.liftedVariant.chrom) !== expectedChrom) {
        return { ...snp, unmappedLiftover: true };
      }
      return {
        ...snp,
        chrom: res.liftedVariant.chrom,
        pos: res.liftedVariant.pos,
        ref: res.liftedVariant.ref,
        alt: res.liftedVariant.alt,
      };
    });
  }

  return {
    meta: {
      datasetId: dataset.id,
      elapsedMs: Math.round(performance.now() - started),
      ldStatus,
      ldMatchedSnps,
      ldSignedMatchedSnps,
      eligibility,
      phenocode: trait,
      label: catalogMatch.label ?? trait,
      category: catalogMatch.category,
      ancestryGroup: dataset.ancestryGroup,
    },
    leadLd: {
      ldStatus,
      ldPopulation,
      ldPanel,
      ldMetric,
      leadVariantId,
      matchedSnps: ldMatchedSnps,
      signedMatchedSnps: ldSignedMatchedSnps,
    },
    colocInput: {
      datasetId: dataset.id,
      shortName: dataset.shortName,
      phenocode: trait,
      label: catalogMatch.label ?? trait,
      ancestryGroup: dataset.ancestryGroup,
      genomeBuild: targetBuild,
      colocType: eligibility.colocType,
      n: eligibility.n,
      s: eligibility.s,
      snps: finalSnps,
    },
  };
}

async function runInProcessColocWithInputs(locus, runtime) {
  const locusId = locus.locusId ?? locus.id;
  const targetBuild = "GRCh38";
  const windowKb = 500;
  const targetWindow = buildWindowAround(locus.chrom, locus.pos38, windowKb);
  const ds1 = locus.discoveryDataset === "local"
    ? runtime.localDataset.getLocalDataset()
    : runtime.datasets.getDataset(locus.discoveryDataset);
  const ds2 = locus.targetDataset === "local"
    ? runtime.localDataset.getLocalDataset()
    : runtime.datasets.getDataset(locus.targetDataset);
  if (!ds1 || !ds2) {
    throw new Error(`Unknown coloc dataset for ${locusId}: ${!ds1 ? locus.discoveryDataset : locus.targetDataset}`);
  }

  const preOverlaps = resolvePairOverlap(
    { datasetId: ds1.id, ancestryGroup: ds1.ancestryGroup, phenocode: locus.discoveryTrait, label: locus.discoveryTrait, category: null },
    { datasetId: ds2.id, ancestryGroup: ds2.ancestryGroup, phenocode: locus.targetTrait, label: locus.targetTrait, category: null },
    ds1,
    ds2,
    "pre",
    runtime,
  );
  if (preOverlaps.length > 0) {
    const digest = runtime.provenance.scientificDigest({
      schema: "phemesh-global-coloc-v1",
      locusId,
      status: "blocked_overlap",
      overlaps: preOverlaps.map((o) => o.id),
    });
    return {
      colocJson: {
        status: "blocked_overlap",
        snapshotId: `coloc-v1-${digest.slice(0, 16)}`,
        targetBuild,
        window: { ...targetWindow, centerPos: locus.pos38, windowKb },
        cohort1: { datasetId: ds1.id, elapsedMs: 0, ldStatus: "skipped", ldMatchedSnps: 0 },
        cohort2: { datasetId: ds2.id, elapsedMs: 0, ldStatus: "skipped", ldMatchedSnps: 0 },
        coloc: {
          status: "blocked_overlap",
          verdict: "blocked_overlap",
          blockCode: "OVERLAP_FORBIDDEN",
          flags: ["OVERLAP_FORBIDDEN"],
          posteriors: null,
          priorSensitivity: [],
          priorRobustH4: false,
          cohort1Cs: null,
          cohort2Cs: null,
          jointCs: [],
          jointCsSize: 0,
          multiSignalWarnings: [],
        },
        sources: [],
      },
      cohort1LeadLd: null,
      cohort2LeadLd: null,
      colocInputRecord: {
        locusId,
        loc: locus,
        win: targetWindow,
        hlaBlocked: false,
        error: "OVERLAP_FORBIDDEN",
        c1: null,
        c2: null,
      },
    };
  }

  if (runtime.coloc.isHlaRegion(targetWindow.chrom, targetWindow.start, targetWindow.end, targetBuild)) {
    const blockedColoc = runtime.coloc.runColocAbf(
      { datasetId: ds1.id, ancestryGroup: ds1.ancestryGroup, genomeBuild: targetBuild, colocType: "cc", n: 1, snps: [] },
      { datasetId: ds2.id, ancestryGroup: ds2.ancestryGroup, genomeBuild: targetBuild, colocType: "cc", n: 1, snps: [] },
      {
        targetBuild,
        windowChrom: targetWindow.chrom,
        windowStart: targetWindow.start,
        windowEnd: targetWindow.end,
        allowHla: false,
      },
    );
    const digest = runtime.provenance.scientificDigest({
      schema: "phemesh-global-coloc-v1",
      locusId,
      targetBuild,
      status: "blocked",
      blockCode: blockedColoc.blockCode,
    });
    return {
      colocJson: {
        status: "blocked",
        snapshotId: `coloc-v1-${digest.slice(0, 16)}`,
        targetBuild,
        window: { ...targetWindow, centerPos: locus.pos38, windowKb },
        cohort1: { datasetId: ds1.id, elapsedMs: 0, ldStatus: "skipped", ldMatchedSnps: 0 },
        cohort2: { datasetId: ds2.id, elapsedMs: 0, ldStatus: "skipped", ldMatchedSnps: 0 },
        coloc: blockedColoc,
        sources: [],
      },
      cohort1LeadLd: null,
      cohort2LeadLd: null,
      colocInputRecord: {
        locusId,
        loc: locus,
        win: targetWindow,
        hlaBlocked: true,
        error: null,
        c1: null,
        c2: null,
      },
    };
  }

  const { value: loaded, receipts } = await runtime.provenance.withProvenanceCapture(async () => {
    const [c1, c2] = await Promise.all([
      loadCohortForColocInProcess({
        dataset: ds1,
        trait: locus.discoveryTrait,
        targetBuild,
        centerChrom: locus.chrom,
        centerPosOnTarget: locus.pos38,
        windowKb,
        runtime,
      }),
      loadCohortForColocInProcess({
        dataset: ds2,
        trait: locus.targetTrait,
        targetBuild,
        centerChrom: locus.chrom,
        centerPosOnTarget: locus.pos38,
        windowKb,
        runtime,
      }),
    ]);
    return { c1, c2 };
  });

  const { c1, c2 } = loaded;
  const postOverlaps = resolvePairOverlap(c1.meta, c2.meta, ds1, ds2, "post", runtime);
  if (postOverlaps.length > 0) {
    const digest = runtime.provenance.scientificDigest({
      schema: "phemesh-global-coloc-v1",
      locusId,
      status: "blocked_overlap",
      overlaps: postOverlaps.map((o) => o.id),
    });
    return {
      colocJson: {
        status: "blocked_overlap",
        snapshotId: `coloc-v1-${digest.slice(0, 16)}`,
        targetBuild,
        window: { ...targetWindow, centerPos: locus.pos38, windowKb },
        cohort1: c1.meta,
        cohort2: c2.meta,
        coloc: {
          status: "blocked_overlap",
          verdict: "blocked_overlap",
          blockCode: "OVERLAP_FORBIDDEN",
          flags: ["OVERLAP_FORBIDDEN"],
          posteriors: null,
          priorSensitivity: [],
          priorRobustH4: false,
          cohort1Cs: null,
          cohort2Cs: null,
          jointCs: [],
          jointCsSize: 0,
          multiSignalWarnings: [],
        },
        sources: receipts,
      },
      cohort1LeadLd: c1.leadLd,
      cohort2LeadLd: c2.leadLd,
      colocInputRecord: {
        locusId,
        loc: locus,
        win: targetWindow,
        hlaBlocked: false,
        error: "OVERLAP_FORBIDDEN",
        c1: c1.colocInput,
        c2: c2.colocInput,
      },
    };
  }

  if (!c1.colocInput || !c2.colocInput) {
    const hasError = Boolean(c1.meta.error || c2.meta.error);
    const status = hasError ? "error" : "ineligible";
    const errReasons = [
      c1.meta.error ?? (!c1.meta.eligibility?.eligible ? `${ds1.shortName}: ${c1.meta.eligibility?.reason}` : null),
      c2.meta.error ?? (!c2.meta.eligibility?.eligible ? `${ds2.shortName}: ${c2.meta.eligibility?.reason}` : null),
    ].filter(Boolean);
    const errMessage = errReasons.join(" ") || status;
    const digest = runtime.provenance.scientificDigest({
      schema: "phemesh-global-coloc-v1",
      locusId,
      targetBuild,
      status,
      errMessage,
    });
    return {
      colocJson: {
        status,
        snapshotId: `coloc-v1-${digest.slice(0, 16)}`,
        targetBuild,
        window: { ...targetWindow, centerPos: locus.pos38, windowKb },
        cohort1: c1.meta,
        cohort2: c2.meta,
        coloc: null,
        message: errMessage,
        sources: receipts,
      },
      cohort1LeadLd: c1.leadLd,
      cohort2LeadLd: c2.leadLd,
      colocInputRecord: {
        locusId,
        loc: locus,
        win: targetWindow,
        hlaBlocked: false,
        error: errMessage,
        c1: c1.colocInput,
        c2: c2.colocInput,
      },
    };
  }

  const colocResult = runtime.coloc.runColocAbf(c1.colocInput, c2.colocInput, {
    targetBuild,
    windowChrom: targetWindow.chrom,
    windowStart: targetWindow.start,
    windowEnd: targetWindow.end,
    allowHla: false,
  });

  const digest = runtime.provenance.scientificDigest({
    schema: "phemesh-global-coloc-v1",
    locusId,
    targetBuild,
    window: targetWindow,
    posteriors: colocResult.posteriors,
    jointCs: colocResult.jointCs.map((s) => ({ variantId: s.variantId, pip: Number(s.pip.toFixed(8)) })),
    status: colocResult.status,
    flags: colocResult.flags,
  });

  return {
    colocJson: {
      status: colocResult.status,
      snapshotId: `coloc-v1-${digest.slice(0, 16)}`,
      targetBuild,
      window: { ...targetWindow, centerPos: locus.pos38, windowKb },
      cohort1: c1.meta,
      cohort2: c2.meta,
      coloc: colocResult,
      message: colocResult.blockReason,
      sources: receipts,
    },
    cohort1LeadLd: c1.leadLd,
    cohort2LeadLd: c2.leadLd,
    colocInputRecord: {
      locusId,
      loc: locus,
      win: targetWindow,
      hlaBlocked: false,
      error: null,
      c1: c1.colocInput,
      c2: c2.colocInput,
    },
  };
}

function effectiveNOfAssociation(assoc) {
  if (
    assoc.cases !== null &&
    assoc.controls !== null &&
    assoc.cases > 0 &&
    assoc.controls > 0
  ) {
    return (4 * assoc.cases * assoc.controls) / (assoc.cases + assoc.controls);
  }
  if (assoc.samples !== null && Number.isFinite(assoc.samples) && assoc.samples > 0) {
    return assoc.samples;
  }
  return null;
}

function enrichMisHeterogeneity(misHeterogeneity, alignedRows) {
  if (!Array.isArray(misHeterogeneity) || misHeterogeneity.length === 0) return misHeterogeneity ?? [];
  const inputByScaleAndId = new Map();
  for (const row of alignedRows ?? []) {
    if (
      row.aligned.classification.sign === null ||
      row.aligned.alignedBeta === null ||
      row.aligned.alignedSe === null ||
      !(row.aligned.alignedSe > 0) ||
      (row.association.effectScale !== "log_odds" && row.association.effectScale !== "quantitative")
    ) {
      continue;
    }
    const effectiveN = effectiveNOfAssociation(row.association);
    const score =
      typeof effectiveN === "number" && Number.isFinite(effectiveN) && effectiveN > 0
        ? effectiveN
        : 1 / (row.aligned.alignedSe * row.aligned.alignedSe);
    const key = `${row.association.effectScale}\0${row.cohort.datasetId}`;
    const prev = inputByScaleAndId.get(key);
    if (!prev || score > prev.score) {
      inputByScaleAndId.set(key, {
        score,
        datasetId: row.cohort.datasetId,
        shortName: row.cohort.shortName,
        ancestryGroup: row.cohort.ancestryGroup,
        genomeBuild: row.cohort.genomeBuild,
        beta: row.aligned.alignedBeta,
        se: row.aligned.alignedSe,
        eaf: row.aligned.alignedAf,
        effectiveN,
        phenocode: row.association.phenocode,
      });
    }
  }

  return misHeterogeneity.map((het) => {
    const excluded = Array.isArray(het.mis?.excludedForOverlap)
      ? het.mis.excludedForOverlap.map((ex) => {
          const src = inputByScaleAndId.get(`${het.scale}\0${ex.datasetId}`);
          return {
            datasetId: ex.datasetId,
            shortName: ex.shortName,
            ancestryGroup: src?.ancestryGroup ?? null,
            build: src?.genomeBuild ?? null,
            genomeBuild: src?.genomeBuild ?? null,
            beta: src?.beta ?? null,
            se: src?.se ?? null,
            eaf: src?.eaf ?? null,
            effectiveN: src?.effectiveN ?? null,
            phenocode: src?.phenocode ?? null,
            conflictsWith: ex.conflictsWith,
            reason: ex.reason,
          };
        })
      : [];
    return {
      ...het,
      mis: {
        ...het.mis,
        excludedForOverlap: excluded,
      },
    };
  });
}

function collectLabMatchedAssociations(cohort, traitQuery, orientation, runtime) {
  if (!cohort.variant || !Array.isArray(cohort.associations) || cohort.associations.length === 0) {
    return [];
  }
  const traitMatches = runtime.model.filterCohortAssociations(cohort.associations, traitQuery ?? "", cohort);
  const labPatterns = LAB_CORRELATE_PATTERNS
    .filter((entry) => entry.trigger.test(traitQuery ?? ""))
    .map((entry) => entry.match);

  const byKey = new Map();
  for (const assoc of traitMatches.slice(0, 6)) {
    byKey.set(assoc.key, { assoc, matchKind: "trait" });
  }
  if (labPatterns.length > 0) {
    for (const assoc of cohort.associations) {
      if (byKey.has(assoc.key)) continue;
      const hay = `${assoc.phenocode ?? ""} ${assoc.label ?? ""} ${assoc.category ?? ""}`;
      if (labPatterns.some((re) => re.test(hay))) {
        byKey.set(assoc.key, { assoc, matchKind: "lab" });
        if (byKey.size >= 10) break;
      }
    }
  }

  const out = [];
  for (const { assoc, matchKind } of byKey.values()) {
    const aligned = runtime.alleleAlignment.alignAssociationStats(
      orientation,
      { ref: cohort.variant.ref, alt: cohort.variant.alt },
      {
        pval: assoc.pval,
        beta: assoc.beta,
        se: assoc.se,
        af: assoc.af,
        caseAf: assoc.caseAf,
        controlAf: assoc.controlAf,
        maf: assoc.maf,
        effectScale: assoc.effectScale,
      },
    );
    out.push({
      matchKind,
      phenocode: assoc.phenocode,
      label: assoc.label,
      effectScale: assoc.effectScale,
      alignmentStatus: aligned.classification.status,
      alignmentSign: aligned.classification.sign,
      rawBeta: assoc.beta,
      alignedBeta: aligned.alignedBeta,
      se: aligned.alignedSe ?? assoc.se,
      pval: assoc.pval,
      af: assoc.af,
      alignedAf: aligned.alignedAf,
      maf: assoc.maf,
    });
  }
  return out;
}

function buildVariantLookupDiagnostics(cohorts, alignedRows, orientation, locus, discRow, runtime) {
  const visibleByDataset = new Map();
  for (const row of alignedRows) {
    if (!visibleByDataset.has(row.cohort.datasetId)) {
      visibleByDataset.set(row.cohort.datasetId, row);
    }
  }

  const discoveryMeta = {
    discoveryDataset: locus.discoveryDataset ?? null,
    discoveryPhenocode: discRow?.association.phenocode ?? locus.discoveryTrait ?? null,
    discoveryBeta: discRow?.aligned.alignedBeta ?? null,
    discoverySe: discRow?.aligned.alignedSe ?? null,
    discoveryScale: discRow?.association.effectScale ?? null,
  };

  const visibleFlippedRows = alignedRows
    .filter((r) => r.aligned.classification.status !== "aligned")
    .map((r) => ({
      datasetId: r.cohort.datasetId,
      shortName: r.cohort.shortName,
      ancestryGroup: r.cohort.ancestryGroup,
      genomeBuild: r.cohort.genomeBuild,
      resolutionMethod: r.cohort.resolutionMethod ?? null,
      ref: r.cohort.variant?.ref ?? null,
      alt: r.cohort.variant?.alt ?? null,
      targetRef: orientation.ref,
      targetAlt: orientation.alt,
      phenocode: r.association.phenocode,
      label: r.association.label,
      effectScale: r.association.effectScale,
      alignmentStatus: r.aligned.classification.status,
      alignmentSign: r.aligned.classification.sign,
      rawBeta: r.association.beta,
      alignedBeta: r.aligned.alignedBeta,
      se: r.aligned.alignedSe ?? r.association.se,
      targetPval: r.association.pval,
      pval: r.association.pval,
      rawAf: r.association.af,
      alignedAf: r.aligned.alignedAf,
      maf: r.association.maf,
      ...discoveryMeta,
    }));

  const rawVariantLookup = [];
  for (const c of cohorts) {
    if (c.status !== "ready" || !c.variant) continue;
    const varCls = runtime.alleleAlignment.classifyAlleleAlignment(orientation, {
      ref: c.variant.ref,
      alt: c.variant.alt,
    });
    const vis = visibleByDataset.get(c.datasetId);
    let chosenAssoc = vis?.association ?? null;
    let chosenAligned = vis?.aligned ?? null;
    if (!chosenAssoc && Array.isArray(c.associations) && c.associations.length > 0) {
      chosenAssoc = c.associations[0];
      chosenAligned = runtime.alleleAlignment.alignAssociationStats(
        orientation,
        { ref: c.variant.ref, alt: c.variant.alt },
        {
          pval: chosenAssoc.pval,
          beta: chosenAssoc.beta,
          se: chosenAssoc.se,
          af: chosenAssoc.af,
          caseAf: chosenAssoc.caseAf,
          controlAf: chosenAssoc.controlAf,
          maf: chosenAssoc.maf,
          effectScale: chosenAssoc.effectScale,
        },
      );
    }

    const entry = {
      datasetId: c.datasetId,
      shortName: c.shortName ?? c.datasetId,
      ancestryGroup: c.ancestryGroup ?? null,
      genomeBuild: c.genomeBuild ?? null,
      resolutionMethod: c.resolutionMethod ?? null,
      ref: c.variant.ref,
      alt: c.variant.alt,
      targetRef: orientation.ref,
      targetAlt: orientation.alt,
      variantAlignmentStatus: varCls.status,
      variantAlignmentSign: varCls.sign,
      inVisibleRows: Boolean(vis),
      phenocode: chosenAssoc?.phenocode ?? null,
      label: chosenAssoc?.label ?? null,
      effectScale: chosenAssoc?.effectScale ?? null,
      alignmentStatus: chosenAligned?.classification.status ?? varCls.status,
      alignmentSign: chosenAligned?.classification.sign ?? varCls.sign,
      rawBeta: chosenAssoc?.beta ?? null,
      alignedBeta: chosenAligned?.alignedBeta ?? null,
      se: chosenAligned?.alignedSe ?? chosenAssoc?.se ?? null,
      pval: chosenAssoc?.pval ?? null,
      af: chosenAssoc?.af ?? null,
      alignedAf: chosenAligned?.alignedAf ?? null,
      maf: chosenAssoc?.maf ?? null,
      ...discoveryMeta,
    };

    if (c.datasetId === "mgi-biovu" || c.datasetId === "ckb") {
      entry.matchedAssociations = collectLabMatchedAssociations(c, locus.traitQuery, orientation, runtime);
    }

    rawVariantLookup.push(entry);
  }

  return { visibleFlippedRows, rawVariantLookup };
}

async function auditSingleLocus(locus, opts, runtime) {
  const locusId = locus.locusId ?? locus.id;
  const variantQuery = resolveAuditVariantQuery(locus);
  let compareJson;

  if (opts.apiBase) {
    const compareUrl = `${opts.apiBase}/api/variants/compare?q=${encodeURIComponent(variantQuery)}`;
    let compareRes = await fetch(compareUrl, { headers: { Accept: "application/json" } });
    if (!compareRes.ok && compareRes.status >= 500) {
      await new Promise((r) => setTimeout(r, 1_500));
      compareRes = await fetch(compareUrl, { headers: { Accept: "application/json" } });
    }
    if (!compareRes.ok) {
      throw new Error(`Compare API failed for ${variantQuery} with HTTP ${compareRes.status}`);
    }
    compareJson = await compareRes.json();
  } else {
    const parsedQuery = runtime.compareQuery.parseCompareQuery(variantQuery, "GRCh38");
    if (!parsedQuery.ok) {
      throw new Error(`Invalid variant query for ${locusId} (${variantQuery}): ${parsedQuery.message}`);
    }
    compareJson = await runtime.compareServer.runGlobalVariantCompare({
      query: parsedQuery.query,
      traitFilter: locus.traitQuery ?? "",
      ...(opts.excludeDatasetIds?.length ? { excludeDatasetIds: opts.excludeDatasetIds } : {}),
    });
  }

  const cohorts = compareJson.cohorts ?? [];
  const orientation = compareJson.defaultOrientation ?? { ref: locus.ref, alt: locus.alt };

  // Pin discovery & target cohorts to their EXACT declared phenocodes when present
  // so single-SNP transferability and 500 kb coloc always evaluate the exact same trait.
  const overrides = {};
  const discKey = findTraitOverrideKey(cohorts, locus.discoveryDataset, locus.discoveryTrait);
  if (discKey && locus.discoveryDataset) overrides[locus.discoveryDataset] = discKey;
  const targKey = findTraitOverrideKey(cohorts, locus.targetDataset, locus.targetTrait);
  if (targKey && locus.targetDataset) overrides[locus.targetDataset] = targKey;

  const aligned = runtime.model.buildAlignedCompareModel(
    cohorts,
    orientation,
    { ...runtime.model.DEFAULT_COMPARE_FILTERS, traitFilter: locus.traitQuery ?? "", overrides },
  );

  const cohortTelemetry = cohorts.map((c) => ({
    datasetId: c.datasetId,
    status: c.status,
    elapsedMs: typeof c.elapsedMs === "number" ? c.elapsedMs : null,
    error: c.message ?? null,
  }));

  const liftoverRescueCount = cohorts.filter(
    (c) => c.resolutionMethod === "lifted_coordinate",
  ).length;
  const receipts = [...(compareJson.sources ?? [])];

  let colocSummary = null;
  let colocInputRecord = null;
  let bestLdProxy = null;

  if (opts.regional && locus.discoveryDataset && locus.discoveryTrait && locus.targetDataset && locus.targetTrait) {
    let colocJson = null;
    let cohort1LeadLd = null;
    let cohort2LeadLd = null;

    if (opts.apiBase) {
      const colocParams = new URLSearchParams({
        dataset1: locus.discoveryDataset,
        trait1: locus.discoveryTrait,
        dataset2: locus.targetDataset,
        trait2: locus.targetTrait,
        chrom: locus.chrom,
        pos: String(locus.pos38),
        build: "GRCh38",
        windowKb: "500",
      });
      const colocRes = await fetch(`${opts.apiBase}/api/variants/coloc?${colocParams.toString()}`, {
        headers: { Accept: "application/json" },
      });
      if (colocRes.ok) {
        colocJson = await colocRes.json();
      } else {
        let errMessage = `HTTP ${colocRes.status}`;
        try {
          const errBody = await colocRes.json();
          if (errBody?.message) errMessage = errBody.message;
        } catch {
          // Ignore unparseable error body.
        }
        colocSummary = {
          status: "http_error",
          httpStatus: colocRes.status,
          message: errMessage,
          flags: [],
          posteriors: null,
          priorSensitivity: [],
          jointCs: [],
        };
      }
    } else {
      const inProc = await runInProcessColocWithInputs(locus, runtime);
      colocJson = inProc.colocJson;
      cohort1LeadLd = inProc.cohort1LeadLd;
      cohort2LeadLd = inProc.cohort2LeadLd;
      colocInputRecord = inProc.colocInputRecord;
    }

    if (colocJson) {
      if (Array.isArray(colocJson.sources)) receipts.push(...colocJson.sources);
      const c1Size = colocJson.coloc?.cohort1Cs?.csSize ?? null;
      const c2Size = colocJson.coloc?.cohort2Cs?.csSize ?? null;
      const minSingleCsSize =
        typeof c1Size === "number" && c1Size > 0 && typeof c2Size === "number" && c2Size > 0
          ? Math.min(c1Size, c2Size)
          : typeof c1Size === "number" && c1Size > 0
            ? c1Size
            : typeof c2Size === "number" && c2Size > 0
              ? c2Size
              : null;
      const jointCs = Array.isArray(colocJson.coloc?.jointCs)
        ? colocJson.coloc.jointCs.map((snp) => ({
            variantId: snp.variantId,
            chrom: snp.chrom,
            pos: snp.pos,
            ref: snp.ref,
            alt: snp.alt,
            rsid: snp.rsid ?? null,
            pip: snp.pip,
            cumPip: snp.cumPip,
          }))
        : [];
      if (colocJson.status === "ok" && Array.isArray(colocJson.coloc?.intersectionSeries)) {
        bestLdProxy = runtime.transferability.findBestLdProxyFromColoc(
          colocJson.coloc.intersectionSeries,
          {
            excludeVariantId: `${locus.chrom}:${locus.pos38}:${locus.ref}:${locus.alt}`,
          },
        );
      }
      colocSummary = {
        status: colocJson.status,
        snapshotId: colocJson.snapshotId,
        targetBuild: colocJson.targetBuild ?? "GRCh38",
        window: colocJson.window ?? null,
        verdict: colocJson.coloc?.verdict ?? null,
        blockCode: colocJson.coloc?.blockCode ?? null,
        flags: colocJson.coloc?.flags ?? [],
        posteriors: colocJson.coloc?.posteriors ?? null,
        priorSensitivity: colocJson.coloc?.priorSensitivity ?? [],
        priorRobustH4: colocJson.coloc?.priorRobustH4 ?? false,
        cohort1SdY: colocJson.coloc?.cohort1SdY ?? null,
        cohort2SdY: colocJson.coloc?.cohort2SdY ?? null,
        cohort1CsSize: c1Size,
        cohort2CsSize: c2Size,
        minSingleCsSize,
        cohort1ActivePp: colocJson.coloc?.cohort1Cs?.activeSignalPosterior ?? null,
        cohort2ActivePp: colocJson.coloc?.cohort2Cs?.activeSignalPosterior ?? null,
        nullCohortCoverageExempt: Boolean(
          colocJson.coloc?.cohort1Cs?.nullCohortCoverageExempt ||
            colocJson.coloc?.cohort2Cs?.nullCohortCoverageExempt,
        ),
        cohort1Cs: summarizeSingleCohortCs(colocJson.coloc?.cohort1Cs ?? null),
        cohort2Cs: summarizeSingleCohortCs(colocJson.coloc?.cohort2Cs ?? null),
        cohort1LeadLd,
        cohort2LeadLd,
        multiSignalWarnings: colocJson.coloc?.multiSignalWarnings ?? [],
        jointCsSize: colocJson.coloc?.jointCsSize ?? null,
        jointCsTopVariant: jointCs[0] ?? null,
        jointCs,
        csNarrowingFactor: colocJson.coloc?.csNarrowingFactor ?? null,
        bestLdProxy,
        telemetry: [
          colocJson.cohort1
            ? {
                datasetId: colocJson.cohort1.datasetId,
                elapsedMs: colocJson.cohort1.elapsedMs ?? null,
                ldStatus: colocJson.cohort1.ldStatus ?? null,
                ldMatchedSnps: colocJson.cohort1.ldMatchedSnps ?? 0,
                ldSignedMatchedSnps: colocJson.cohort1.ldSignedMatchedSnps ?? null,
              }
            : null,
          colocJson.cohort2
            ? {
                datasetId: colocJson.cohort2.datasetId,
                elapsedMs: colocJson.cohort2.elapsedMs ?? null,
                ldStatus: colocJson.cohort2.ldStatus ?? null,
                ldMatchedSnps: colocJson.cohort2.ldMatchedSnps ?? 0,
                ldSignedMatchedSnps: colocJson.cohort2.ldSignedMatchedSnps ?? null,
              }
            : null,
        ].filter(Boolean),
      };
    }
  }

  // Require EXACT phenocode match for both discovery and target cohorts — never silently
  // substitute an unrelated phenotype (e.g., DM_RETINOPATHY for T2D or T2D_EAS_Suzuki2024 for BrC).
  const discRow = locus.discoveryDataset
    ? aligned.rows.find(
        (r) =>
          r.cohort.datasetId === locus.discoveryDataset &&
          (!locus.discoveryTrait || r.association.phenocode === locus.discoveryTrait),
      ) ?? null
    : null;
  const targRow = locus.targetDataset
    ? aligned.rows.find(
        (r) =>
          r.cohort.datasetId === locus.targetDataset &&
          (!locus.targetTrait || r.association.phenocode === locus.targetTrait),
      ) ?? null
    : null;

  let transfer = null;
  if (locus.discoveryDataset && locus.targetDataset) {
    if (discRow && discRow.aligned.alignedBeta !== null && discRow.aligned.alignedSe !== null) {
      transfer = runtime.transferability.classifyCrossAncestryTransferability({
        discoveryBeta: discRow.aligned.alignedBeta,
        discoverySe: discRow.aligned.alignedSe,
        discoveryPval: discRow.association.pval,
        discoveryScale: discRow.association.effectScale,
        discoverySdY: colocSummary?.cohort1SdY ?? null,
        targetBeta: targRow?.aligned.alignedBeta ?? null,
        targetSe: targRow?.aligned.alignedSe ?? null,
        targetPval: targRow?.association.pval ?? null,
        targetAbsent: !targRow,
        targetScale: targRow?.association.effectScale ?? null,
        targetSdY: colocSummary?.cohort2SdY ?? null,
        bestProxyR2: bestLdProxy?.r2 ?? null,
        bestProxyPval: bestLdProxy?.targetPval ?? null,
        colocPpH3: colocSummary?.status === "ok" ? (colocSummary.posteriors?.ppH3 ?? null) : null,
        colocPpH4: colocSummary?.status === "ok" ? (colocSummary.posteriors?.ppH4 ?? null) : null,
      });
    }
  }

  const enrichedMis = enrichMisHeterogeneity(aligned.misHeterogeneity, aligned.rows);
  const { visibleFlippedRows, rawVariantLookup } = buildVariantLookupDiagnostics(
    cohorts,
    aligned.rows,
    orientation,
    locus,
    discRow,
    runtime,
  );

  const record = {
    locusId,
    discoveryAncestry: locus.discoveryAncestry,
    discoveryDataset: locus.discoveryDataset ?? null,
    discoveryTrait: locus.discoveryTrait ?? null,
    targetDataset: locus.targetDataset ?? null,
    targetTrait: locus.targetTrait ?? null,
    gene: locus.gene ?? null,
    rsid: locus.rsid,
    traitQuery: locus.traitQuery,
    auditedAt: new Date().toISOString(),
    compareSnapshotId: compareJson.snapshotId ?? null,
    defaultOrientation: { ref: orientation.ref, alt: orientation.alt },
    liftoverRescueCount,
    cohortTelemetry,
    compareSummary: {
      readyCount: aligned.summary.readyCount,
      visibleRowCount: aligned.summary.visibleRowCount,
      plottedRowCount: aligned.summary.plottedRowCount,
      alignedCount: aligned.summary.alignedCount,
      flippedCount: aligned.summary.flippedCount,
      strandCount: aligned.summary.strandCount,
      palindromicCount: aligned.summary.palindromicCount,
      palindromicAmbiguousCount: aligned.summary.palindromicAmbiguousCount,
      strandFlipSuspectedCount: aligned.summary.strandFlipSuspectedCount,
      incompatibleCount: aligned.summary.incompatibleCount,
      unplottedScaleCount: aligned.summary.unplottedScaleCount,
      mixedScales: aligned.summary.mixedScales,
      overlapCount: aligned.summary.overlaps.length,
    },
    visibleFlippedRows,
    rawVariantLookup,
    misHeterogeneity: enrichedMis,
    coloc: colocSummary,
    transferability: transfer,
    sourceReceipts: receipts,
  };

  return { record, colocInputRecord };
}

async function streamNdjsonLines(filePath, onLine) {
  const src = filePath.endsWith(".gz")
    ? fs.createReadStream(filePath).pipe(zlib.createGunzip())
    : fs.createReadStream(filePath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: src, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    onLine(line);
  }
}

async function finalizeColocInputsArchive(outDir, stagingPath, orderedLocusIds, resume) {
  const finalGzPath = path.join(outDir, "coloc-inputs-500.ndjson.gz");
  const linesById = new Map();

  if (resume && fs.existsSync(finalGzPath)) {
    await streamNdjsonLines(finalGzPath, (line) => {
      const parsed = JSON.parse(line);
      if (parsed?.locusId) linesById.set(parsed.locusId, line);
    });
  }
  if (fs.existsSync(stagingPath)) {
    await streamNdjsonLines(stagingPath, (line) => {
      const parsed = JSON.parse(line);
      if (parsed?.locusId) linesById.set(parsed.locusId, line);
    });
  }

  if (linesById.size === 0) {
    if (fs.existsSync(stagingPath)) await fsp.rm(stagingPath, { force: true });
    return 0;
  }

  const orderedLines = [];
  const emitted = new Set();
  for (const id of orderedLocusIds) {
    const line = linesById.get(id);
    if (line) {
      orderedLines.push(line);
      emitted.add(id);
    }
  }
  for (const [id, line] of linesById.entries()) {
    if (!emitted.has(id)) orderedLines.push(line);
  }

  const tmpGzPath = `${finalGzPath}.${process.pid}.tmp`;
  await new Promise((resolve, reject) => {
    const gzip = zlib.createGzip({ level: 6 });
    const out = fs.createWriteStream(tmpGzPath);
    gzip.on("error", reject);
    out.on("error", reject);
    out.on("finish", resolve);
    gzip.pipe(out);
    (async () => {
      for (const line of orderedLines) {
        if (!gzip.write(`${line}\n`)) {
          await new Promise((r) => gzip.once("drain", r));
        }
      }
      gzip.end();
    })().catch(reject);
  });
  await fsp.rename(tmpGzPath, finalGzPath);
  if (fs.existsSync(stagingPath)) await fsp.rm(stagingPath, { force: true });
  return orderedLines.length;
}

async function main() {
  const opts = parseAuditArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      "Usage:\n" +
        "  node scripts/audit-500-loci.mjs [--manifest|--input <path>] [--out|--out-dir <dir>] [--concurrency 2] [--limit N] [--regional|--no-regional] [--resume] [--record-bundle <dir>] [--replay-bundle <path>] [--pack-bundle <out.tar.gz>] [--api-base <url>] [--dry-run]\n",
    );
    return;
  }

  const rawText = await fsp.readFile(opts.input, "utf8");
  let loci = parseLocusManifestText(rawText, opts.input);
  if (opts.limit !== null) loci = loci.slice(0, opts.limit);

  if (opts.dryRun) {
    console.log(
      JSON.stringify(
        {
          mode: "dry-run",
          executionMode: opts.apiBase ? "http-api" : "in-process",
          input: opts.input,
          outDir: opts.outDir,
          apiBase: opts.apiBase,
          regional: opts.regional,
          concurrency: opts.concurrency,
          recordBundle: opts.recordBundle,
          replayBundle: opts.replayBundle,
          packBundle: opts.packBundle,
          lociCount: loci.length,
          eurCount: loci.filter((l) => l.discoveryAncestry === "European").length,
          easCount: loci.filter((l) => l.discoveryAncestry === "East Asian").length,
          sampleLoci: loci.slice(0, 3),
        },
        null,
        2,
      ),
    );
    return;
  }

  // Install replay fetch BEFORE loading/calling any live fetchers!
  const replayHandle = installReplayBundleIfRequested(opts);
  if (replayHandle && opts.replayBundle) {
    // Exclude local releases and public GWAS-SSF sources absent from a frozen historical bundle
    // (e.g. v1.0.0 18-source bundle predating helios-sg) so strict-offline replay stays 0-miss.
    const excluded = new Set(["local"]);
    try {
      const indexText = fs.readFileSync(path.join(replayHandle.resolvedDir, "index.ndjson"), "utf8");
      if (!indexText.includes("ebi.ac.uk")) {
        excluded.add("helios-sg");
      }
    } catch {
      // Ignore missing index; replay integrity check already ran on load.
    }
    opts.excludeDatasetIds = [...excluded];
  }

  try {
    await fsp.mkdir(opts.outDir, { recursive: true });
    const ndjsonPath = path.join(opts.outDir, "audit-records.ndjson");
    const colocStagingPath = path.join(opts.outDir, ".coloc-inputs-500.staging.ndjson");
    const completedIds = new Set();
    const existingRecords = [];

    if (opts.resume) {
      try {
        const prev = await fsp.readFile(ndjsonPath, "utf8");
        for (const line of prev.split(/\r?\n/)) {
          if (!line.trim()) continue;
          const rec = JSON.parse(line);
          existingRecords.push(rec);
          if (rec.locusId) completedIds.add(rec.locusId);
        }
      } catch {
        // Fresh output file.
      }
    } else {
      await fsp.writeFile(ndjsonPath, "", "utf8");
      if (fs.existsSync(colocStagingPath)) {
        await fsp.rm(colocStagingPath, { force: true });
      }
    }

    const pending = loci.filter((l) => !completedIds.has(l.locusId ?? l.id));
    const runtime = loadAuditRuntimeModules();
    const newRecords = [];
    let cursor = 0;
    let completedNow = 0;
    const startedAt = Date.now();

    async function worker() {
      while (cursor < pending.length) {
        const locus = pending[cursor++];
        const { record, colocInputRecord } = await auditSingleLocus(locus, opts, runtime);
        newRecords.push(record);
        fs.appendFileSync(ndjsonPath, `${JSON.stringify(record)}\n`, "utf8");
        if (colocInputRecord) {
          fs.appendFileSync(colocStagingPath, `${JSON.stringify(colocInputRecord)}\n`, "utf8");
        }
        completedNow += 1;
        if (completedNow % 25 === 0 || completedNow === pending.length) {
          const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
          process.stderr.write(
            `[audit-500-loci] ${existingRecords.length + completedNow}/${loci.length} done (${completedNow} this run in ${elapsedSec}s)\n`,
          );
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(opts.concurrency, Math.max(1, pending.length)) }, worker));

    if (opts.regional && !opts.apiBase) {
      const writtenInputs = await finalizeColocInputsArchive(
        opts.outDir,
        colocStagingPath,
        loci.map((l) => l.locusId ?? l.id),
        opts.resume,
      );
      process.stderr.write(
        `[audit-500-loci] wrote ${writtenInputs} loci to ${path.join(opts.outDir, "coloc-inputs-500.ndjson.gz")}\n`,
      );
    }

    const allRecords = [...existingRecords, ...newRecords];
    const summary = aggregateAuditRecords(allRecords);
    const md = formatAuditMarkdown(summary);
    await fsp.writeFile(path.join(opts.outDir, "audit-summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
    await fsp.writeFile(path.join(opts.outDir, "audit-summary.md"), md);
    console.log(md);

    if (replayHandle) {
      const st = replayHandle.stats();
      process.stderr.write(
        `[audit-500-loci] replay(${st.mode}): total=${st.totalRequests} recorded=${st.recordedCount} hits=${st.replayHits} misses=${st.replayMisses} entries=${st.entryCount} blobs=${st.uniqueBlobCount}\n`,
      );
      if (opts.packBundle && opts.recordBundle) {
        const packed = replayHandle.packToTarGz(opts.packBundle);
        process.stderr.write(
          `[audit-500-loci] packed replay bundle to ${packed.outPath} (${packed.byteLength} bytes, sha256=${packed.sha256})\n`,
        );
      }
    }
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

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) await main();
