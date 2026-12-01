#!/usr/bin/env node
/**
 * Display-Filtered Endpoint (p <= 0.05) Census & Counterfactual Sensitivity Check
 * over the frozen 500-locus EUR-EAS colocalization inputs (`audit-500`).
 *
 * Offline, zero network access, deterministic. Quantifies:
 *  1. Portal-level p <= 0.05 regional display-filtering rates across all 4 primary REST portals
 *     (`finngen-r13`, `bbj`, `estbb-ukb-nmr`, `tpmi`) in `coloc-inputs-500.ndjson.gz`.
 *  2. Portal-pair breakdown of `H1_H2_NULL_COVERAGE_EXEMPT` (53 exempted windows) and
 *     diffuse gated `PP_H1 >= 0.80` windows.
 *  3. Exact counterfactual p <= 0.05 filtering sensitivity via production `runColocAbf`
 *     across all full-tail binary (`bbj`, `tpmi`) and quantitative (`bbj`, `estbb-ukb-nmr`)
 *     cohorts: active `PP_H4`/`PP_H3` stability, `PP_H1` retention under target filtering,
 *     coverage-gate sensitivity (e.g., `EUR-188`), and `sdY.est` ratio stability at large N.
 *
 * Usage:
 *   node scripts/audit-truncation-sensitivity.mjs [--out benchmarks/results/truncation-sensitivity]
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const DEFAULT_AUDIT_DIR = path.join(ROOT, "benchmarks/results/audit-500");
const DEFAULT_OUT_DIR = path.join(ROOT, "benchmarks/results/truncation-sensitivity");

function createRepoJiti() {
  return createJiti(import.meta.url, {
    alias: {
      "server-only": path.join(ROOT, "node_modules/server-only/empty.js"),
      "@": path.join(ROOT, "src"),
    },
  });
}

function quantile(values, q) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.floor(s.length * q)));
  return s[idx];
}

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function parseArgs(argv) {
  const opts = { auditDir: DEFAULT_AUDIT_DIR, outDir: DEFAULT_OUT_DIR, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--audit-dir") opts.auditDir = path.resolve(argv[++i]);
    else if (arg === "--out" || arg === "--out-dir") opts.outDir = path.resolve(argv[++i]);
    else throw new Error(`Unknown option: ${arg}`);
  }
  return opts;
}

function summarizeCounterfactual(rows, whichSdY) {
  const baseOk = rows.filter((x) => x.base.status === "ok");
  const buckets = {
    colocalized_h4: baseOk.filter((x) => x.base.verdict === "colocalized_h4"),
    distinct_signals_h3: baseOk.filter((x) => x.base.verdict === "distinct_signals_h3"),
    single_trait_only: baseOk.filter((x) => x.base.verdict === "single_trait_only"),
    ambiguous: baseOk.filter((x) => x.base.verdict === "ambiguous"),
  };

  const bucketSummaries = {};
  for (const [name, arr] of Object.entries(buckets)) {
    const trVerdicts = {};
    const dH4 = [];
    const dH3 = [];
    let csExact = 0;
    let csChanged = 0;
    for (const { base, tr } of arr) {
      trVerdicts[tr.verdict] = (trVerdicts[tr.verdict] ?? 0) + 1;
      if (tr.status === "ok" && base.posteriors && tr.posteriors) {
        dH4.push(Math.abs(tr.posteriors.ppH4 - base.posteriors.ppH4));
        dH3.push(Math.abs(tr.posteriors.ppH3 - base.posteriors.ppH3));
        if (tr.verdict === base.verdict) {
          if (tr.jointCsSize === base.jointCsSize) csExact += 1;
          else csChanged += 1;
        }
      }
    }
    bucketSummaries[name] = {
      baselineCount: arr.length,
      retainedOkCount: dH4.length,
      truncatedVerdicts: trVerdicts,
      medianAbsDeltaH4: median(dH4),
      maxAbsDeltaH4: dH4.length ? Math.max(...dH4) : null,
      medianAbsDeltaH3: median(dH3),
      maxAbsDeltaH3: dH3.length ? Math.max(...dH3) : null,
      exactJointCsCount: csExact,
      changedJointCsCount: csChanged,
    };
  }

  let sdYShift = null;
  if (whichSdY) {
    const ratios = [];
    let unestimable = 0;
    for (const { base, tr } of rows) {
      const bSd = whichSdY === 1 ? base.cohort1SdY : base.cohort2SdY;
      const tSd = whichSdY === 1 ? tr.cohort1SdY : tr.cohort2SdY;
      if (typeof bSd === "number" && typeof tSd === "number" && bSd > 0) {
        ratios.push(tSd / bSd);
      } else if (typeof bSd === "number" && (tSd === null || tSd === undefined)) {
        unestimable += 1;
      }
    }
    sdYShift = {
      n: ratios.length,
      unestimable,
      min: ratios.length ? Math.min(...ratios) : null,
      p10: quantile(ratios, 0.1),
      median: median(ratios),
      p90: quantile(ratios, 0.9),
      max: ratios.length ? Math.max(...ratios) : null,
    };
  }

  const newlyEmittedH4 = rows
    .filter((x) => x.base.verdict !== "colocalized_h4" && x.tr.verdict === "colocalized_h4")
    .map((x) => ({
      locusId: x.lid,
      gene: x.gene,
      pair: x.pair,
      baselineVerdict: x.base.verdict,
      baselinePpH4: x.base.posteriors?.ppH4 ?? null,
      truncatedPpH4: x.tr.posteriors?.ppH4 ?? null,
      baselineC1Retained: x.base.cohort1Cs?.retainedFraction ?? null,
      baselineC2Retained: x.base.cohort2Cs?.retainedFraction ?? null,
      baselineC2CsSize: x.base.cohort2Cs?.csSize ?? null,
      truncatedC1Retained: x.tr.cohort1Cs?.retainedFraction ?? null,
      truncatedC2Retained: x.tr.cohort2Cs?.retainedFraction ?? null,
      truncatedC2CsSize: x.tr.cohort2Cs?.csSize ?? null,
    }));

  const newlyEmittedH3 = rows
    .filter((x) => x.base.verdict !== "distinct_signals_h3" && x.tr.verdict === "distinct_signals_h3")
    .map((x) => ({
      locusId: x.lid,
      gene: x.gene,
      pair: x.pair,
      baselineVerdict: x.base.verdict,
      truncatedPpH3: x.tr.posteriors?.ppH3 ?? null,
    }));

  return {
    totalWindows: rows.length,
    buckets: bucketSummaries,
    sdYShift,
    newlyEmittedH4,
    newlyEmittedH3,
  };
}

export function formatTruncationMarkdown(report) {
  const lines = [
    "# Upstream P-Value Truncation Census & Counterfactual Sensitivity Audit (`audit-500`)",
    "",
    `- **Generated:** ${report.generatedAt}`,
    `- **Input archive:** \`benchmarks/results/audit-500/coloc-inputs-500.ndjson.gz\``,
    "",
    "## 1. Portal-Level Regional P-Value Truncation Census",
    "",
    "| Portal | Scale | Windows | Truncated (`n >= 50`, `max p <= 0.055`) | Median SNPs | `max(p)` (min / med / max) |",
    "| --- | --- | ---: | ---: | ---: | --- |",
  ];

  for (const row of report.portalCensus) {
    lines.push(
      `| \`${row.datasetId}\` | \`${row.colocType}\` | ${row.totalWindows} | ${row.truncatedWindows} (${(row.truncatedFraction * 100).toFixed(1)}%) | ${row.medianSnps} | ${row.minMaxPval.toFixed(4)} / ${row.medianMaxPval.toFixed(4)} / ${row.maxMaxPval.toFixed(4)} |`,
    );
  }

  lines.push(
    "",
    "## 2. Downstream Directional Verdict Asymmetry (`audit-500`)",
    "",
    "| Direction (`C1 -> C2`) | n | `PP_H4` | `PP_H3` | `PP_H1` | `coverage_gate_failed` | `H1/H2` Exempt (`C2`) |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
  );

  for (const row of report.directionalBreakdown) {
    lines.push(
      `| \`${row.pair}\` | ${row.total} | ${row.verdicts.colocalized_h4 ?? 0} | ${row.verdicts.distinct_signals_h3 ?? 0} | ${row.verdicts.single_trait_only ?? 0} | ${row.verdicts.inconclusive_coverage_gate ?? 0} | ${row.exemptCount} |`,
    );
  }

  lines.push(
    "",
    "## 3. Exact Counterfactual `p <= 0.05` Truncation Sensitivity (Production `runColocAbf`)",
    "",
    "| Counterfactual Arm | Baseline `PP_H4` Retained (`med |dH4|`, max, Exact CS) | Baseline `PP_H3` Retained | Baseline `PP_H1` Retained | Newly Emitted `H4` / `H3` |",
    "| --- | --- | --- | --- | --- |",
  );

  for (const [label, arm] of Object.entries(report.counterfactuals)) {
    const h4 = arm.buckets.colocalized_h4;
    const h3 = arm.buckets.distinct_signals_h3;
    const h1 = arm.buckets.single_trait_only;
    const h4Txt = h4.baselineCount
      ? `${h4.truncatedVerdicts.colocalized_h4 ?? 0}/${h4.baselineCount} (${(h4.medianAbsDeltaH4 ?? 0).toFixed(4)}, max ${(h4.maxAbsDeltaH4 ?? 0).toFixed(4)}, ${h4.exactJointCsCount}/${h4.exactJointCsCount + h4.changedJointCsCount})`
      : "n/a";
    const h3Txt = h3.baselineCount
      ? `${h3.truncatedVerdicts.distinct_signals_h3 ?? 0}/${h3.baselineCount} (med ${(h3.medianAbsDeltaH3 ?? 0).toFixed(4)})`
      : "n/a";
    const h1Txt = h1.baselineCount
      ? `${h1.truncatedVerdicts.single_trait_only ?? 0}/${h1.baselineCount} (${JSON.stringify(h1.truncatedVerdicts)})`
      : "n/a";
    lines.push(
      `| ${label} | ${h4Txt} | ${h3Txt} | ${h1Txt} | ${arm.newlyEmittedH4.length} / ${arm.newlyEmittedH3.length} |`,
    );
  }

  const leaks = report.counterfactuals.binary_c2_bbj_tpmi.newlyEmittedH4;
  if (leaks.length) {
    lines.push("", "### Coverage-Gate Bypass Leaks Under `p <= 0.05` Truncation", "");
    for (const leak of leaks) {
      lines.push(
        `- \`${leak.locusId}\` (\`${leak.pair}\`): \`${leak.baselineVerdict}\` (C2 CS = ${leak.baselineC2CsSize}, retained = ${leak.baselineC2Retained?.toFixed(3)}) -> \`colocalized_h4\` (PP_H4 = ${leak.truncatedPpH4?.toFixed(4)}, C2 CS = ${leak.truncatedC2CsSize}, retained = ${leak.truncatedC2Retained?.toFixed(3)}).`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log("Usage: node scripts/audit-truncation-sensitivity.mjs [--audit-dir <dir>] [--out <dir>]");
    return;
  }

  const jiti = createRepoJiti();
  const { runColocAbf, detectPvalTruncation } = jiti(path.join(ROOT, "src/lib/genomics/coloc.ts"));

  const recById = new Map();
  const auditRecordsPath = path.join(opts.auditDir, "audit-records.ndjson");
  for (const line of fs.readFileSync(auditRecordsPath, "utf8").trim().split("\n")) {
    const r = JSON.parse(line);
    recById.set(r.locusId, r);
  }

  const portalAgg = new Map();
  const pairAgg = new Map();
  const exemptBreakdown = {};
  const ccC1 = [];
  const ccC2 = [];
  const quantC1 = [];
  const quantC2 = [];

  const mlogpLe05Floor = -Math.log10(0.05);
  const pLe05 = (s) =>
    s.pval !== null && s.pval !== undefined
      ? s.pval <= 0.05
      : s.mlogp !== null && s.mlogp !== undefined && s.mlogp >= mlogpLe05Floor;
  const runPair = (inp, mod1, mod2) =>
    runColocAbf(
      { ...inp.c1, snps: mod1 ? inp.c1.snps.filter(mod1) : inp.c1.snps },
      { ...inp.c2, snps: mod2 ? inp.c2.snps.filter(mod2) : inp.c2.snps },
      {
        targetBuild: "GRCh38",
        windowChrom: inp.win.chrom,
        windowStart: inp.win.start,
        windowEnd: inp.win.end,
        allowPvalTruncated: true,
      },
    );

  const inputsPath = path.join(opts.auditDir, "coloc-inputs-500.ndjson.gz");
  const rl = readline.createInterface({
    input: fs.createReadStream(inputsPath).pipe(zlib.createGunzip()),
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    if (!line.trim()) continue;
    const inp = JSON.parse(line);
    const pair = `${inp.loc.discoveryDataset} -> ${inp.loc.targetDataset}`;
    const r = recById.get(inp.locusId);
    const col = r?.coloc;

    const pEntry = pairAgg.get(pair) ?? { pair, total: 0, verdicts: {}, exemptCount: 0, exemptVerdicts: {} };
    pEntry.total += 1;
    const verdict = col?.verdict ?? col?.status ?? "none";
    pEntry.verdicts[verdict] = (pEntry.verdicts[verdict] ?? 0) + 1;
    if ((col?.flags ?? []).includes("H1_H2_NULL_COVERAGE_EXEMPT")) {
      pEntry.exemptCount += 1;
      pEntry.exemptVerdicts[verdict] = (pEntry.exemptVerdicts[verdict] ?? 0) + 1;
      const k = `${pair} | ${verdict}`;
      exemptBreakdown[k] = (exemptBreakdown[k] ?? 0) + 1;
    }
    pairAgg.set(pair, pEntry);

    for (const c of [inp.c1, inp.c2]) {
      if (!c?.snps?.length) continue;
      const trunc = detectPvalTruncation(c.snps);
      const key = `${c.datasetId}|${c.colocType}`;
      const agg = portalAgg.get(key) ?? {
        datasetId: c.datasetId,
        colocType: c.colocType,
        totalWindows: 0,
        truncatedWindows: 0,
        snpCounts: [],
        maxPvals: [],
      };
      agg.totalWindows += 1;
      if (trunc.truncated) agg.truncatedWindows += 1;
      agg.snpCounts.push(trunc.validSnpCount);
      if (trunc.maxPval !== null) agg.maxPvals.push(trunc.maxPval);
      portalAgg.set(key, agg);
    }

    if (inp.hlaBlocked || inp.error || !inp.c1 || !inp.c2) continue;
    const base = runPair(inp, null, null);
    const t1 = detectPvalTruncation(inp.c1.snps);
    const t2 = detectPvalTruncation(inp.c2.snps);

    if (!t1.truncated && inp.c1.colocType === "cc") {
      ccC1.push({ lid: inp.locusId, gene: inp.loc.gene, pair, base, tr: runPair(inp, pLe05, null) });
    }
    if (!t2.truncated && inp.c2.colocType === "cc") {
      ccC2.push({ lid: inp.locusId, gene: inp.loc.gene, pair, base, tr: runPair(inp, null, pLe05) });
    }
    if (!t1.truncated && inp.c1.colocType === "quant") {
      quantC1.push({ lid: inp.locusId, gene: inp.loc.gene, pair, base, tr: runPair(inp, pLe05, null) });
    }
    if (!t2.truncated && inp.c2.colocType === "quant") {
      quantC2.push({ lid: inp.locusId, gene: inp.loc.gene, pair, base, tr: runPair(inp, null, pLe05) });
    }
  }

  const portalCensus = [...portalAgg.values()]
    .sort((a, b) => `${a.datasetId}:${a.colocType}`.localeCompare(`${b.datasetId}:${b.colocType}`))
    .map((a) => ({
      datasetId: a.datasetId,
      colocType: a.colocType,
      totalWindows: a.totalWindows,
      truncatedWindows: a.truncatedWindows,
      truncatedFraction: a.totalWindows ? a.truncatedWindows / a.totalWindows : 0,
      medianSnps: Math.round(median(a.snpCounts) ?? 0),
      minMaxPval: Math.min(...a.maxPvals),
      medianMaxPval: median(a.maxPvals),
      maxMaxPval: Math.max(...a.maxPvals),
    }));

  const directionalBreakdown = [...pairAgg.values()].sort((a, b) => a.pair.localeCompare(b.pair));

  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    portalCensus,
    directionalBreakdown,
    exemptBreakdown,
    counterfactuals: {
      binary_c1_bbj: summarizeCounterfactual(ccC1, null),
      binary_c2_bbj_tpmi: summarizeCounterfactual(ccC2, null),
      quant_c1_bbj: summarizeCounterfactual(quantC1, 1),
      quant_c2_estbb_ukb_nmr: summarizeCounterfactual(quantC2, 2),
    },
  };

  await fsp.mkdir(opts.outDir, { recursive: true });
  await fsp.writeFile(
    path.join(opts.outDir, "truncation-sensitivity-summary.json"),
    `${JSON.stringify(report, null, 2)}\n`,
    "utf8",
  );
  const md = formatTruncationMarkdown(report);
  await fsp.writeFile(path.join(opts.outDir, "truncation-sensitivity-summary.md"), md, "utf8");
  console.log(md);
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  await main();
}
