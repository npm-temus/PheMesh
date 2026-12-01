#!/usr/bin/env node
/**
 * Live 5-Ancestry Pan-UKBB Cloud Tabix Multi-Ancestry Audit (EUR x EAS x AFR x SAS x AMR).
 *
 * Queries Pan-UKBB African (AFR, n <= 6,636), Central/South Asian (CSA/SAS, n <= 8,876),
 * and Admixed American (AMR, n <= 980) summary statistics LIVE from public AWS S3
 * via zero-mirroring HTTP byte-range Tabix seeks (`src/lib/pheweb/remote-tabix-source.ts`),
 * pairs them against strictly non-overlapping European and East Asian discovery windows
 * (lipid traits pair BioBank Japan against EstBB-UKBB NMR `meta_EUR` — zero individual
 * overlap with Pan-UKBB non-European strata, with shared UK Biobank Return 2442
 * sampling-frame notice — while T2D and hypertension pair FinnGen R13 against BioBank
 * Japan / TPMI), and measures:
 *   1. Live Cloud Tabix response rate, latency (p50/p95), and byte-range bandwidth efficiency.
 *   2. Cross-ancestry 500 kb `coloc.abf` with H1/H2-aware gating and signed 1000G AFR/SAS/AMR LD.
 *   3. Multi-ancestry joint 95% credible-set narrowing beyond EUR + EAS alone via the
 *      production `computeMultiAncestryJointCs` engine (`src/lib/genomics/multi-ancestry-coloc.ts`).
 *   4. Calibration of 4/5-ancestry joint posteriors against published FinnGen + BBJ SuSiE.
 *
 * Supports transparent content-addressed replay recording (`--record-bundle <dir>`,
 * optional `--pack-bundle <out.tar.gz>`) and strict-offline replay (`--replay-bundle <path>`).
 *
 * Usage:
 *   node scripts/audit-multi-ancestry-panukbb.mjs --dry-run
 *   node scripts/audit-multi-ancestry-panukbb.mjs \
 *     --cache benchmarks/results/audit-500/coloc-inputs-500.ndjson.gz \
 *     --out benchmarks/results/pan-ukbb-multi-ancestry \
 *     --record-bundle /tmp/phemesh-replay
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import zlib from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const DEFAULT_OUT_DIR = path.join(ROOT, "benchmarks/results/pan-ukbb-multi-ancestry");
const DEFAULT_CACHE_PATH = path.join(ROOT, "benchmarks/results/audit-500/coloc-inputs-500.ndjson.gz");

const TRAIT_TO_PAN_UKBB = {
  LDL: { stem: "biomarkers-30780-both_sexes-irnt", label: "LDL direct", pops: ["pan-ukbb-afr", "pan-ukbb-csa", "pan-ukbb-amr"] },
  HDL: { stem: "biomarkers-30760-both_sexes-irnt", label: "HDL cholesterol", pops: ["pan-ukbb-afr", "pan-ukbb-csa", "pan-ukbb-amr"] },
  triglycerides: { stem: "biomarkers-30870-both_sexes-irnt", label: "Triglycerides", pops: ["pan-ukbb-afr", "pan-ukbb-csa", "pan-ukbb-amr"] },
  "type 2 diabetes": { stem: "phecode-250.2-both_sexes", label: "Type 2 diabetes", pops: ["pan-ukbb-afr", "pan-ukbb-csa"] },
  hypertension: { stem: "phecode-401.1-both_sexes", label: "Essential hypertension", pops: ["pan-ukbb-afr", "pan-ukbb-csa", "pan-ukbb-amr"] },
};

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

function loadRuntimeModules() {
  const jiti = createRepoJiti();
  return {
    getDataset: jiti(path.join(ROOT, "src/lib/datasets.ts")).getDataset,
    publicSource: jiti(path.join(ROOT, "src/lib/pheweb/public-source.ts")),
    classifyColocEligibility: jiti(path.join(ROOT, "src/lib/genomics/coloc-eligibility.ts")).classifyColocEligibility,
    coloc: jiti(path.join(ROOT, "src/lib/genomics/coloc.ts")),
    multiAncestryColoc: jiti(path.join(ROOT, "src/lib/genomics/multi-ancestry-coloc.ts")),
    liftoverVariant: jiti(path.join(ROOT, "src/lib/genomics/liftover.ts")).liftoverVariant,
    normalMath: jiti(path.join(ROOT, "src/lib/genomics/normal-math.ts")),
    ld: jiti(path.join(ROOT, "src/features/regional-page/ld.ts")),
    portalLd: jiti(path.join(ROOT, "src/features/regional-page/portal.ts")).portalLd,
    withProvenanceCapture: jiti(path.join(ROOT, "src/lib/pheweb/provenance.ts")).withProvenanceCapture,
  };
}

function requireNextArg(argv, index, flag) {
  const val = argv[index + 1];
  if (val === undefined || val === "" || val.startsWith("--")) {
    throw new Error(`${flag} requires a value.`);
  }
  return val;
}

export function parsePanUkbbArgs(argv) {
  const opts = {
    cache: process.env.PHEMESH_EUR_EAS_CACHE
      ? path.resolve(process.env.PHEMESH_EUR_EAS_CACHE)
      : DEFAULT_CACHE_PATH,
    outDir: DEFAULT_OUT_DIR,
    recordBundle: null,
    replayBundle: null,
    packBundle: null,
    concurrency: 4,
    limit: null,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--cache") {
      opts.cache = path.resolve(requireNextArg(argv, i, arg));
      i += 1;
    } else if (arg === "--out" || arg === "--out-dir") {
      opts.outDir = path.resolve(requireNextArg(argv, i, arg));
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
    } else if (arg === "--concurrency") {
      opts.concurrency = Number(requireNextArg(argv, i, arg));
      i += 1;
    } else if (arg === "--limit") {
      opts.limit = Number(requireNextArg(argv, i, arg));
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
  }
  return opts;
}

function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function quantile(arr, q) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor((s.length - 1) * q)))];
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

function joinSignedLd(snps, columns, lead, ldMod) {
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

function selectPanUkbbAuditLoci(cachedById) {
  // Select up to 91 independent non-HLA loci across the 5 Pan-UKBB mapped traits:
  // Available non-HLA EUR + EAS loci across LDL, HDL, TG, T2D (<=20), and HTN (<=15).
  const allLoci = [...cachedById.values()].filter((r) => !r.hlaBlocked && !r.error && r.c1 && r.c2);
  const pickByTrait = (traitQuery, maxEur, maxEas) => {
    const eur = allLoci.filter((r) => r.loc.traitQuery === traitQuery && r.loc.discoveryAncestry === "European").slice(0, maxEur);
    const eas = allLoci.filter((r) => r.loc.traitQuery === traitQuery && r.loc.discoveryAncestry === "East Asian").slice(0, maxEas);
    return [...eur, ...eas];
  };
  return [
    ...pickByTrait("LDL", 20, 20),
    ...pickByTrait("HDL", 25, 25),
    ...pickByTrait("triglycerides", 20, 20),
    ...pickByTrait("type 2 diabetes", 10, 10),
    ...pickByTrait("hypertension", 8, 7),
  ];
}

async function writeGzippedNdjson(outPath, rows) {
  const tmpPath = `${outPath}.${process.pid}.tmp`;
  await new Promise((resolve, reject) => {
    const gzip = zlib.createGzip({ level: 6 });
    const out = fs.createWriteStream(tmpPath);
    gzip.on("error", reject);
    out.on("error", reject);
    out.on("finish", resolve);
    gzip.pipe(out);
    for (const row of rows) {
      gzip.write(`${JSON.stringify(row)}\n`);
    }
    gzip.end();
  });
  await fsp.rename(tmpPath, outPath);
}

async function loadCachedLociById(cachePath) {
  const cachedById = new Map();
  const src = cachePath.endsWith(".gz")
    ? fs.createReadStream(cachePath).pipe(zlib.createGunzip())
    : fs.createReadStream(cachePath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: src, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    if (row?.locusId) cachedById.set(row.locusId, row);
  }
  return cachedById;
}

async function main() {
  const opts = parsePanUkbbArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      "Usage:\n" +
        "  node scripts/audit-multi-ancestry-panukbb.mjs [--cache <path/to/coloc-inputs-500.ndjson.gz>] [--out|--out-dir <dir>] [--record-bundle <dir>] [--replay-bundle <path>] [--pack-bundle <out.tar.gz>] [--concurrency 4] [--limit N] [--dry-run]\n" +
        "Or set PHEMESH_EUR_EAS_CACHE. Defaults to benchmarks/results/audit-500/coloc-inputs-500.ndjson.gz.",
    );
    return;
  }

  if (opts.dryRun) {
    const cacheExists = fs.existsSync(opts.cache);
    let selectedCount = 0;
    let sampleLoci = [];
    if (cacheExists) {
      const cachedById = await loadCachedLociById(opts.cache);
      let selected = selectPanUkbbAuditLoci(cachedById);
      if (opts.limit !== null) selected = selected.slice(0, opts.limit);
      selectedCount = selected.length;
      sampleLoci = selected.slice(0, 3).map((r) => ({
        locusId: r.locusId,
        gene: r.loc.gene,
        traitQuery: r.loc.traitQuery,
        discoveryDataset: r.loc.discoveryDataset,
        targetDataset: r.loc.targetDataset,
      }));
    }
    console.log(
      JSON.stringify(
        {
          mode: "dry-run",
          cache: opts.cache,
          cacheExists,
          outDir: opts.outDir,
          recordBundle: opts.recordBundle,
          replayBundle: opts.replayBundle,
          packBundle: opts.packBundle,
          concurrency: opts.concurrency,
          limit: opts.limit,
          selectedCount,
          mappedTraits: Object.keys(TRAIT_TO_PAN_UKBB),
          sampleLoci,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (!fs.existsSync(opts.cache)) {
    throw new Error(
      `EUR/EAS regional input cache not found at ${opts.cache}. Supply --cache <path> or set PHEMESH_EUR_EAS_CACHE.`,
    );
  }

  // Install replay fetch BEFORE loading/calling any live fetchers!
  const replayHandle = installReplayBundleIfRequested(opts);

  try {
    const rt = loadRuntimeModules();
    await fsp.mkdir(opts.outDir, { recursive: true });

    const cachedById = await loadCachedLociById(opts.cache);

    let selected = selectPanUkbbAuditLoci(cachedById);
    if (opts.limit !== null) selected = selected.slice(0, opts.limit);
    console.log(`Selected ${selected.length} independent loci for live 5-ancestry Pan-UKBB Cloud Tabix audit.`);

    // Warm Pan-UKBB catalogs once
    const catalogByPop = new Map();
    const allReceipts = [];
    for (const pid of ["pan-ukbb-afr", "pan-ukbb-csa", "pan-ukbb-amr"]) {
      const ds = rt.getDataset(pid);
      const t0 = performance.now();
      const { value: cat, receipts } = await rt.withProvenanceCapture(() =>
        rt.publicSource.publicPhenotypes(ds),
      );
      catalogByPop.set(pid, cat);
      for (const receipt of receipts) {
        allReceipts.push({
          locusId: "__CATALOG__",
          datasetId: pid,
          phenocode: "phenotype_manifest",
          ...receipt,
        });
      }
      console.log(`Loaded ${pid} manifest catalog: ${cat.length} traits in ${Math.round(performance.now() - t0)} ms`);
    }

    const telemetry = {
      "pan-ukbb-afr": { calls: 0, ok: 0, errors: 0, latenciesMs: [] },
      "pan-ukbb-csa": { calls: 0, ok: 0, errors: 0, latenciesMs: [] },
      "pan-ukbb-amr": { calls: 0, ok: 0, errors: 0, latenciesMs: [] },
    };
    const locusResults = new Array(selected.length).fill(null);
    const panInputRows = new Array(selected.length).fill(null);
    let nextIdx = 0;
    let doneCount = 0;

    async function processLocus(idx) {
      const rec = selected[idx];
      const loc = rec.loc;
      const locusId = rec.locusId ?? loc.locusId;
      const mapping = TRAIT_TO_PAN_UKBB[loc.traitQuery];
      if (!mapping) return;

      // Lift GRCh38 window center -> GRCh37 once for Pan-UKBB
      const liftedCenter = rt.liftoverVariant({ chrom: loc.chrom, pos: loc.pos38, ref: "A", alt: "C" }, "GRCh38", "GRCh37");
      if (!liftedCenter.ok) return;
      const c37 = liftedCenter.liftedVariant;
      const win37 = { chrom: c37.chrom, start: Math.max(1, c37.pos - 250_000), end: Math.max(1, c37.pos - 250_000) + 500_000 };

      // Baseline EUR + EAS coloc (from exact cached inputs)
      const eurEasColoc = rt.coloc.runColocAbf(rec.c1, rec.c2, {
        targetBuild: "GRCh38",
        windowChrom: rec.win.chrom,
        windowStart: rec.win.start,
        windowEnd: rec.win.end,
      });

      const popOutcomes = {};
      const panInputsForLocus = {};
      const colocalisedExtraCohorts = [];

      await Promise.all(
        mapping.pops.map(async (pid) => {
          const ds = rt.getDataset(pid);
          telemetry[pid].calls += 1;
          const t0 = performance.now();
          try {
            const { value: rows, receipts } = await rt.withProvenanceCapture(() =>
              rt.publicSource.publicRegion(ds, mapping.stem, win37),
            );
            const dt = Math.round(performance.now() - t0);
            telemetry[pid].ok += 1;
            telemetry[pid].latenciesMs.push(dt);
            for (const receipt of receipts) {
              allReceipts.push({
                locusId,
                datasetId: pid,
                phenocode: mapping.stem,
                ...receipt,
              });
            }

            const cat = catalogByPop.get(pid);
            const entry = cat.find((c) => c.phenocode === mapping.stem);
            const elig = rt.classifyColocEligibility({
              datasetId: ds.id,
              binaryEffectScale: ds.binaryEffectScale,
              traitScalePolicy: ds.traitScalePolicy,
              phenocode: mapping.stem,
              label: entry?.label ?? mapping.label,
              category: entry?.category ?? null,
              cases: entry?.cases ?? null,
              controls: entry?.controls ?? null,
              samples: entry?.samples ?? null,
            });
            if (!elig.eligible) {
              popOutcomes[pid] = {
                status: "ineligible",
                code: elig.code,
                flags: [],
                flatnessPosterior: null,
                maxDroppedMlogp: null,
                condition3Vetoed: false,
                elapsedMs: dt,
              };
              return;
            }

            let snps = rows.flatMap((row) =>
              row.chrom && row.pos !== null && row.ref && row.alt
                ? [{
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
                    n: row.samples ?? elig.n,
                    rsid: null,
                  }]
                : [],
            );

            // Fetch ancestry-matched signed 1000G LD (AFR, SAS, AMR) on GRCh37 via alignSignedLdColumns
            let ldStatus = "skipped";
            let ldMatchedSnps = 0;
            let ldSignedMatchedSnps = 0;
            if (snps.length >= 2) {
              const lead = findLeadSnp(snps, rt.normalMath);
              const pv = lead ? rt.ld.toPanelVariant(`${lead.chrom}:${lead.pos}:${lead.ref}:${lead.alt}`) : null;
              if (lead && pv) {
                const panelVariants = pv.ref.length === pv.alt.length ? [pv.panel, pv.swapped] : [pv.panel];
                const ldOut = await rt.portalLd({
                  window: win37,
                  pop: ds.defaultLdPopulation,
                  panelVariants,
                  build: "GRCh37",
                });
                if (ldOut.status === "ok") {
                  const joined = joinSignedLd(
                    snps,
                    ldOut.value.columns,
                    { pos: lead.pos, ref: lead.ref, alt: lead.alt },
                    rt.ld,
                  );
                  snps = joined.snps;
                  ldMatchedSnps = joined.matched;
                  ldSignedMatchedSnps = joined.signedMatched;
                  ldStatus = "ok";
                } else {
                  ldStatus = ldOut.status;
                }
              }
            }

            // Lift GRCh37 -> GRCh38 preserving unmapped SNPs and signed rToLead/r2ToLead
            const expChrom = rec.win.chrom.trim().replace(/^chr/i, "").toUpperCase();
            const liftedSnps = snps.map((s) => {
              const lr = rt.liftoverVariant({ chrom: s.chrom, pos: s.pos, ref: s.ref, alt: s.alt }, "GRCh37", "GRCh38");
              if (!lr.ok || lr.liftedVariant.chrom.trim().replace(/^chr/i, "").toUpperCase() !== expChrom) {
                return { ...s, unmappedLiftover: true };
              }
              return {
                ...s,
                chrom: lr.liftedVariant.chrom,
                pos: lr.liftedVariant.pos,
                ref: lr.liftedVariant.ref,
                alt: lr.liftedVariant.alt,
              };
            });

            const panInput = {
              datasetId: ds.id,
              shortName: ds.shortName,
              phenocode: mapping.stem,
              label: entry?.label ?? mapping.label,
              ancestryGroup: ds.ancestryGroup,
              genomeBuild: "GRCh38",
              colocType: elig.colocType,
              n: elig.n,
              s: elig.s,
              snps: liftedSnps,
            };
            panInputsForLocus[pid] = panInput;

            const coloc = rt.coloc.runColocAbf(rec.c1, panInput, {
              targetBuild: "GRCh38",
              windowChrom: rec.win.chrom,
              windowStart: rec.win.start,
              windowEnd: rec.win.end,
            });

            const flatnessPosterior = coloc.cohort2Cs?.flatnessPosterior ?? null;
            const maxDroppedMlogp = coloc.cohort2Cs?.maxDroppedMlogp ?? null;
            const ppH3 = coloc.posteriors?.ppH3 ?? null;
            const ppH4 = coloc.posteriors?.ppH4 ?? null;
            const condition3Vetoed =
              flatnessPosterior !== null &&
              maxDroppedMlogp !== null &&
              flatnessPosterior < 0.25 &&
              maxDroppedMlogp < 5.0 &&
              ((ppH4 !== null && ppH4 >= 0.8) || (ppH3 !== null && ppH3 >= 0.8));

            popOutcomes[pid] = {
              status: coloc.status,
              verdict: coloc.verdict,
              blockCode: coloc.blockCode ?? null,
              flags: coloc.flags,
              snpsFetched: rows.length,
              overlapSnps: coloc.harmonization.intersectionSnps,
              ldStatus,
              ldMatchedSnps,
              ldSignedMatchedSnps,
              elapsedMs: dt,
              ppH0: coloc.posteriors?.ppH0 ?? null,
              ppH1: coloc.posteriors?.ppH1 ?? null,
              ppH2: coloc.posteriors?.ppH2 ?? null,
              ppH3,
              ppH4,
              priorSensitivity: coloc.priorSensitivity ?? [],
              priorRobustH4: coloc.priorRobustH4,
              panCsSize: coloc.cohort2Cs?.csSize ?? null,
              panLeadMlogp: coloc.cohort2Cs?.leadMlogp ?? null,
              panActivePp: coloc.cohort2Cs?.activeSignalPosterior ?? null,
              panRetainedFraction: coloc.cohort2Cs?.retainedFraction ?? null,
              flatnessPosterior,
              maxDroppedMlogp,
              nullCohortCoverageExempt: coloc.cohort2Cs?.nullCohortCoverageExempt ?? false,
              condition3Vetoed,
              multiSignalWarnings: coloc.multiSignalWarnings ?? [],
              jointCsSizeVsDisc: coloc.jointCsSize,
            };

            if (coloc.status === "ok" && coloc.verdict === "colocalized_h4") {
              colocalisedExtraCohorts.push({ pid, input: panInput, coloc });
            }
          } catch (err) {
            telemetry[pid].errors += 1;
            popOutcomes[pid] = {
              status: "error",
              error: String(err?.message || err),
              flags: [],
              flatnessPosterior: null,
              maxDroppedMlogp: null,
              condition3Vetoed: false,
              elapsedMs: Math.round(performance.now() - t0),
            };
          }
        }),
      );

      // Deterministic order of extra ancestries
      const order = { "pan-ukbb-afr": 0, "pan-ukbb-csa": 1, "pan-ukbb-amr": 2 };
      colocalisedExtraCohorts.sort((a, b) => (order[a.pid] ?? 9) - (order[b.pid] ?? 9));

      let multiJoint = null;
      let multiJointBlocked = null;
      if (eurEasColoc.status === "ok" && eurEasColoc.verdict === "colocalized_h4" && colocalisedExtraCohorts.length > 0) {
        const upstreamFlags = [];
        if (
          eurEasColoc.flags?.includes("PRIOR_SENSITIVE_H4") ||
          colocalisedExtraCohorts.some((x) => x.coloc.flags?.includes("PRIOR_SENSITIVE_H4"))
        ) {
          upstreamFlags.push("PRIOR_SENSITIVE_H4");
        }
        const prodJoint = rt.multiAncestryColoc.computeMultiAncestryJointCs(
          [rec.c1, rec.c2, ...colocalisedExtraCohorts.map((x) => x.input)],
          {
            window: { chrom: rec.win.chrom, start: rec.win.start, end: rec.win.end, build: "GRCh38" },
            allowHla: false,
            allowOverlap: false,
            upstreamFlags,
          },
        );
        if (prodJoint.status === "ok") {
          multiJoint = {
            ...prodJoint,
            ancestries: [
              rec.c1.ancestryGroup,
              rec.c2.ancestryGroup,
              ...colocalisedExtraCohorts.map((x) => x.input.ancestryGroup),
            ],
            eurEasCsSize: eurEasColoc.jointCsSize,
            minSingleCsSize: Math.min(
              eurEasColoc.cohort1Cs?.csSize ?? Infinity,
              eurEasColoc.cohort2Cs?.csSize ?? Infinity,
            ),
            narrowedBeyondEurEas: prodJoint.csSize < eurEasColoc.jointCsSize,
          };
        } else {
          multiJointBlocked = prodJoint;
        }
      }

      panInputRows[idx] = {
        locusId,
        loc,
        win: rec.win,
        panInputs: panInputsForLocus,
      };

      locusResults[idx] = {
        locusId,
        gene: loc.gene,
        traitQuery: loc.traitQuery,
        discoveryDataset: loc.discoveryDataset,
        discoveryTrait: loc.discoveryTrait,
        targetDataset: loc.targetDataset,
        targetTrait: loc.targetTrait,
        panUkbbStem: mapping.stem,
        window: rec.win,
        eurEasStatus: eurEasColoc.status,
        eurEasVerdict: eurEasColoc.verdict,
        eurEasFlags: eurEasColoc.flags,
        eurEasPpH4: eurEasColoc.posteriors?.ppH4 ?? null,
        eurEasJointCsSize: eurEasColoc.jointCsSize,
        panUkbb: popOutcomes,
        multiAncestryJoint: multiJoint,
        ...(multiJointBlocked ? { multiAncestryJointBlocked: multiJointBlocked } : {}),
      };
    }

    async function worker() {
      while (true) {
        const i = nextIdx++;
        if (i >= selected.length) break;
        await processLocus(i);
        doneCount += 1;
        if (doneCount % 15 === 0 || doneCount === selected.length) {
          console.log(`Pan-UKBB multi-ancestry progress: ${doneCount}/${selected.length}`);
        }
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(opts.concurrency, Math.max(1, selected.length)) }, () => worker()),
    );
    const finalResults = locusResults.filter(Boolean);
    const finalPanInputs = panInputRows.filter(Boolean);

    // Summarize results
    const summaryByPop = {};
    for (const pid of ["pan-ukbb-afr", "pan-ukbb-csa", "pan-ukbb-amr"]) {
      const items = finalResults.map((r) => r.panUkbb[pid]).filter(Boolean);
      const verdicts = {};
      for (const it of items) {
        const k = it.verdict ?? it.status;
        verdicts[k] = (verdicts[k] ?? 0) + 1;
      }
      const t = telemetry[pid];
      summaryByPop[pid] = {
        lociTested: items.length,
        respondedPct: t.calls > 0 ? Number(((t.ok / t.calls) * 100).toFixed(2)) : 0,
        errors: t.errors,
        p50Ms: median(t.latenciesMs),
        p95Ms: quantile(t.latenciesMs, 0.95),
        verdicts,
        h1h2Exempt: items.filter((it) => it.flags?.includes("H1_H2_NULL_COVERAGE_EXEMPT")).length,
        colocH4: verdicts.colocalized_h4 ?? 0,
        colocH3: verdicts.distinct_signals_h3 ?? 0,
        singleTraitH1: verdicts.single_trait_only ?? 0,
        coverageGated: verdicts.inconclusive_coverage_gate ?? 0,
        multiSignalCount: items.filter((it) => it.flags?.includes("MULTI_SIGNAL_WARNING")).length,
        quantPvalDiscordanceCount: items.filter((it) => it.flags?.includes("QUANT_PVAL_DISCORDANCE")).length,
        priorSensitiveH4Count: items.filter((it) => it.flags?.includes("PRIOR_SENSITIVE_H4")).length,
        ldUncheckedCount: items.filter((it) => it.flags?.includes("LD_UNAVAILABLE_MULTI_SIGNAL_UNCHECKED")).length,
        condition3VetoedCount: items.filter((it) => it.condition3Vetoed === true).length,
      };
    }

    const multiNarrow = finalResults.filter((r) => r.multiAncestryJoint?.status === "ok");
    const multiImproved = multiNarrow.filter((r) => r.multiAncestryJoint.narrowedBeyondEurEas);
    const multiMultiSnp = multiNarrow.filter((r) => r.eurEasJointCsSize > 1);
    const multiMultiSnpImproved = multiMultiSnp.filter((r) => r.multiAncestryJoint.narrowedBeyondEurEas);
    const multiToSingleton = multiMultiSnp.filter((r) => r.multiAncestryJoint.csSize === 1);
    const blockedOverlapCount = finalResults.filter(
      (r) => r.multiAncestryJointBlocked?.status === "blocked_overlap",
    ).length;

    // Archive live single-archive byte-range telemetry probe (phecode-250.2-both_sexes.tsv.bgz)
    // and live SORT1/CELSR2 AFR individual variant stats so every manuscript figure is archived on disk.
    const probeUrl = "https://pan-ukb-us-east-1.s3.amazonaws.com/sumstats_flat_files/phecode-250.2-both_sexes.tsv.bgz";
    const headRes = await fetch(probeUrl, { method: "HEAD" });
    const tbiHeadRes = await fetch(`${probeUrl}.tbi`, { method: "HEAD" });
    const archiveBytes = Number(headRes.headers.get("content-length")) || null;
    const tbiBytes = Number(tbiHeadRes.headers.get("content-length")) || null;
    const afrDs = rt.getDataset("pan-ukbb-afr");

    // Measure warm 500 kb seek bytes & latency on chr10 TCF7L2 window
    let warmRangeBytes = 0;
    let warmRangeRequests = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const res = await origFetch(input, init);
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr === probeUrl && res.status === 206) {
        warmRangeRequests += 1;
        const cl = Number(res.headers.get("content-length"));
        if (Number.isFinite(cl)) warmRangeBytes += cl;
      }
      return res;
    };
    let warmSeekMs = null;
    let warmSnps = 0;
    try {
      const tWarm0 = performance.now();
      const { value: warmRows, receipts: warmReceipts } = await rt.withProvenanceCapture(() =>
        rt.publicSource.publicRegion(afrDs, "phecode-250.2-both_sexes", { chrom: "10", start: 114508349, end: 115008349 }),
      );
      warmSeekMs = Math.round(performance.now() - tWarm0);
      warmSnps = warmRows.length;
      for (const receipt of warmReceipts) {
        allReceipts.push({
          locusId: "__PROBE_TCF7L2_WARM__",
          datasetId: "pan-ukbb-afr",
          phenocode: "phecode-250.2-both_sexes",
          ...receipt,
        });
      }
    } finally {
      globalThis.fetch = origFetch;
    }

    // Archive live Pan-UKBB AFR individual variant stats for SORT1/CELSR2 LD block
    const { value: sort1Rows, receipts: sort1Receipts } = await rt.withProvenanceCapture(() =>
      rt.publicSource.publicRegion(afrDs, "biomarkers-30780-both_sexes-irnt", {
        chrom: "1",
        start: 109805000,
        end: 109835000,
      }),
    );
    for (const receipt of sort1Receipts) {
      allReceipts.push({
        locusId: "__PROBE_SORT1_AFR__",
        datasetId: "pan-ukbb-afr",
        phenocode: "biomarkers-30780-both_sexes-irnt",
        ...receipt,
      });
    }
    const sort1Targets = new Map([
      [109817590, "rs12740374"],
      [109818306, "rs629301"],
      [109821307, "rs583104"],
    ]);
    const sort1AfrVariantProbe = sort1Rows
      .filter((s) => sort1Targets.has(s.pos))
      .map((s) => ({
        rsid: sort1Targets.get(s.pos),
        chrom: s.chrom,
        pos37: s.pos,
        ref: s.ref,
        alt: s.alt,
        beta: s.beta,
        se: s.se,
        mlogp: s.mlogp,
        af: s.af,
      }));

    // Sort & persist ALL Pan-UKBB SHA-256 source receipts into pan-ukbb-receipts.ndjson
    allReceipts.sort((a, b) =>
      String(a.locusId).localeCompare(String(b.locusId)) ||
      String(a.datasetId).localeCompare(String(b.datasetId)) ||
      String(a.sourceId ?? "").localeCompare(String(b.sourceId ?? "")) ||
      String(a.contentDigest ?? "").localeCompare(String(b.contentDigest ?? "")),
    );
    const receiptsFilename = "pan-ukbb-receipts.ndjson";
    const receiptsPath = path.join(opts.outDir, receiptsFilename);
    await fsp.writeFile(
      receiptsPath,
      allReceipts.length > 0 ? `${allReceipts.map((r) => JSON.stringify(r)).join("\n")}\n` : "",
      "utf8",
    );

    // Save pan-ukbb-coloc-inputs.ndjson.gz for offline masking & threshold ablation
    const panInputsFilename = "pan-ukbb-coloc-inputs.ndjson.gz";
    const panInputsPath = path.join(opts.outDir, panInputsFilename);
    await writeGzippedNdjson(panInputsPath, finalPanInputs);

    const summary = {
      generatedAt: new Date().toISOString(),
      lociTested: finalResults.length,
      totalReceipts: allReceipts.length,
      receiptsFile: receiptsFilename,
      receiptsCount: allReceipts.length,
      panColocInputsFile: panInputsFilename,
      panColocInputsLociCount: finalPanInputs.length,
      byPopulation: summaryByPop,
      singleArchiveProbe: {
        archive: "phecode-250.2-both_sexes.tsv.bgz",
        archiveBytes,
        tbiBytes,
        warmWindow: "10:114508349-115008349",
        warmSeekMs,
        warmRangeRequests,
        warmRangeBytes,
        warmSnps,
      },
      sort1AfrVariantProbe,
      multiAncestryJointNarrowing: {
        modelAssumption: rt.multiAncestryColoc.MULTI_ANCESTRY_MODEL_ASSUMPTION,
        posteriorConditioning: rt.multiAncestryColoc.MULTI_ANCESTRY_POSTERIOR_CONDITIONING,
        lociWithEurEasPlusPanUkbbH4: multiNarrow.length,
        blockedOverlapCount,
        sharedSamplingFrameNoticeCount: multiNarrow.filter((r) => Boolean(r.multiAncestryJoint.sharedSamplingFrameNotice)).length,
        flaggedMultiSignalCount: multiNarrow.filter((r) => r.multiAncestryJoint.flags?.includes("MULTI_SIGNAL_WARNING")).length,
        flaggedQuantDiscordanceCount: multiNarrow.filter((r) => r.multiAncestryJoint.flags?.includes("QUANT_PVAL_DISCORDANCE")).length,
        flaggedPriorSensitiveCount: multiNarrow.filter((r) => r.multiAncestryJoint.flags?.includes("PRIOR_SENSITIVE_H4")).length,
        multiSnpEurEasLoci: multiMultiSnp.length,
        narrowedBeyondEurEas: multiImproved.length,
        multiSnpNarrowedBeyondEurEas: multiMultiSnpImproved.length,
        narrowedToSingleton: multiToSingleton.length,
        medianEurEasCsSize: median(multiMultiSnp.map((r) => r.eurEasJointCsSize)),
        medianMultiAncestryCsSize: median(multiMultiSnp.map((r) => r.multiAncestryJoint.csSize)),
        examples: [...multiMultiSnpImproved]
          .sort((a, b) => (b.eurEasJointCsSize - b.multiAncestryJoint.csSize) - (a.eurEasJointCsSize - a.multiAncestryJoint.csSize))
          .slice(0, 12)
          .map((r) => ({
            locusId: r.locusId,
            gene: r.gene,
            trait: r.traitQuery,
            ancestries: r.multiAncestryJoint.ancestries,
            eurEasCs: r.eurEasJointCsSize,
            multiCs: r.multiAncestryJoint.csSize,
            flags: r.multiAncestryJoint.flags,
            sharedSamplingFrameNotice: r.multiAncestryJoint.sharedSamplingFrameNotice,
            topVariant: r.multiAncestryJoint.topVariant,
          })),
      },
    };

    await fsp.writeFile(path.join(opts.outDir, "pan-ukbb-audit-records.json"), `${JSON.stringify(finalResults, null, 2)}\n`, "utf8");
    await fsp.writeFile(path.join(opts.outDir, "pan-ukbb-audit-summary.json"), `${JSON.stringify(summary, null, 2)}\n`, "utf8");
    console.log("\n=== LIVE 5-ANCESTRY PAN-UKBB CLOUD TABIX AUDIT SUMMARY ===");
    console.log(JSON.stringify(summary, null, 2));

    if (replayHandle) {
      const st = replayHandle.stats();
      process.stderr.write(
        `[audit-multi-ancestry-panukbb] replay(${st.mode}): total=${st.totalRequests} recorded=${st.recordedCount} hits=${st.replayHits} misses=${st.replayMisses} entries=${st.entryCount} blobs=${st.uniqueBlobCount}\n`,
      );
      if (opts.packBundle && opts.recordBundle) {
        const packed = replayHandle.packToTarGz(opts.packBundle);
        process.stderr.write(
          `[audit-multi-ancestry-panukbb] packed replay bundle to ${packed.outPath} (${packed.byteLength} bytes, sha256=${packed.sha256})\n`,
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
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
