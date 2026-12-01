#!/usr/bin/env node
/**
 * SuSiE Fine-Mapping Reference Comparison Harness.
 *
 * Benchmarks PheMesh's live EUR-EAS joint `SNP.PP_H4` 95% credible sets,
 * H1/H2 null-cohort coverage exemptions, fail-closed coverage gates, Wallace
 * prior-sensitivity strata, and signed conditional-Z multi-signal triage against
 * published in-sample FinnGen R13 (`*.SUSIE.cred.summary.tsv` +
 * `finngen_R13_16traits.SUSIE.snp.filter.tsv`) and BioBank Japan
 * (`bbj_hum0197v5_14traits.SUSIE.grch38.tsv`) SuSiE credible-set tables.
 *
 * Usage:
 *   node scripts/calibrate-susie.mjs --audit-dir benchmarks/results/audit-500 \
 *     [--inputs benchmarks/results/audit-500/coloc-inputs-500.ndjson.gz] \
 *     [--out-dir benchmarks/results/audit-500]
 *   node scripts/calibrate-susie.mjs --coloc-results benchmarks/results/audit-500/audit-records.ndjson \
 *     --finngen-cs benchmarks/results/finngen-r13-susie/finngen_R13_16traits.SUSIE.snp.filter.tsv \
 *     --bbj-cs benchmarks/results/bbj-susie/bbj_hum0197v5_14traits.SUSIE.grch38.tsv \
 *     --out benchmarks/results/audit-500/susie-calibration-combined.md \
 *     --json-out benchmarks/results/audit-500/susie-calibration-combined.json
 *   node scripts/calibrate-susie.mjs --dry-run
 */
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import zlib from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const DEFAULT_AUDIT_DIR = path.join(ROOT, "benchmarks/results/audit-500");
const DEFAULT_FINNGEN_DIR = path.join(ROOT, "benchmarks/results/finngen-r13-susie");
const DEFAULT_FINNGEN_SNP_TSV = path.join(DEFAULT_FINNGEN_DIR, "finngen_R13_16traits.SUSIE.snp.filter.tsv");
const DEFAULT_BBJ_TSV = path.join(ROOT, "benchmarks/results/bbj-susie/bbj_hum0197v5_14traits.SUSIE.grch38.tsv");

const VARIANT_PARTS_RE = /^(?:chr)?([0-9XYM]+|MT)[:_-](\d+)[:_-]([ACGTacgt]+)[:_-]([ACGTacgt]+)$/;
const WALLACE_SWEEP_DESC = [5e-5, 1e-5, 5e-6, 1e-6];
const NULL_FLATNESS_MAX_PP = 0.25;
const NULL_MAX_DROPPED_MLOGP = 5.0;
const DEFAULT_MIN_CS_COVERAGE = 0.80;

const LN_2 = Math.LN2;
const LN_10 = Math.LN10;
const HALF_LN_2PI = 0.5 * Math.log(2 * Math.PI);
const SQRT_2 = Math.SQRT2;
const SQRT_PI = Math.sqrt(Math.PI);

function normalizeChrom(chrom) {
  if (!chrom) return null;
  return String(chrom).trim().replace(/^chr/i, "").toUpperCase() || null;
}

function normScope(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim().toLowerCase();
  return s.length > 0 ? s : null;
}

function parseMaybeInfNumber(raw) {
  if (raw === null || raw === undefined) return Number.NaN;
  const trimmed = String(raw).trim();
  if (!trimmed || trimmed === "NA" || trimmed === "NaN" || trimmed === "nan") return Number.NaN;
  const lower = trimmed.toLowerCase();
  if (lower === "inf" || lower === "+inf" || lower === "infinity" || lower === "+infinity") {
    return Number.POSITIVE_INFINITY;
  }
  if (lower === "-inf" || lower === "-infinity") {
    return Number.NEGATIVE_INFINITY;
  }
  return Number(trimmed);
}

/** Exact two-sided `-log10(p)` from `|z|` without floating-point underflow. */
function mlogpFromZ(zAbs) {
  const z = Math.abs(zAbs);
  if (!Number.isFinite(z)) return Number.POSITIVE_INFINITY;
  if (z === 0) return 0;
  let logSf;
  if (z <= 3.5) {
    // Kummer series for erf(z / sqrt(2))
    const x = z / SQRT_2;
    const twoX2 = 2 * x * x;
    let term = x;
    let sum = term;
    for (let n = 1; n <= 120; n += 1) {
      term *= twoX2 / (2 * n + 1);
      sum += term;
      if (term <= sum * 1e-16) break;
    }
    const erfcVal = Math.max(1e-300, 1 - (2 / SQRT_PI) * Math.exp(-x * x) * sum);
    logSf = Math.log(0.5 * erfcVal);
  } else {
    // Lentz continued fraction for Mills ratio R(z) = (1 - Phi(z)) / phi(z).
    const TINY = 1e-300;
    let f = z;
    let c = f;
    let d = 0;
    for (let n = 1; n <= 400; n += 1) {
      d = z + n * d;
      if (Math.abs(d) < TINY) d = TINY;
      c = z + n / c;
      if (Math.abs(c) < TINY) c = TINY;
      d = 1 / d;
      const delta = c * d;
      f *= delta;
      if (Math.abs(delta - 1) < 1e-15) break;
    }
    const mills = 1 / f;
    logSf = -0.5 * z * z - HALF_LN_2PI + Math.log(mills);
  }
  return Math.max(0, -(LN_2 + logSf) / LN_10);
}

/** Approximate two-sided `|Z|` from `mlogp = -log10(p)` (accurate for ranking & >38 tails). */
function zFromMlogp(mlogp) {
  if (!Number.isFinite(mlogp) || mlogp <= 0) return 0;
  // Asymptotic / Newton refinement on mlogpFromZ(z) = mlogp.
  const target = -mlogp * LN_10 - LN_2;
  const neg2t = Math.max(1e-6, -2 * target);
  let z =
    mlogp < 2
      ? Math.sqrt(neg2t) * 0.7
      : Math.sqrt(Math.max(1, neg2t - Math.log(Math.max(1, 2 * Math.PI * neg2t))));
  for (let iter = 0; iter < 16; iter += 1) {
    const cur = mlogpFromZ(z);
    const diff = cur - mlogp;
    if (Math.abs(diff) < 1e-10) break;
    const h = Math.max(1e-5, z * 1e-5);
    const deriv = (mlogpFromZ(z + h) - cur) / h;
    if (!(deriv > 0)) break;
    z = Math.max(1e-6, z - diff / deriv);
  }
  return z;
}

function deriveMarginalStrength(pval, mlogp, beta, se) {
  const validBeta = typeof beta === "number" && Number.isFinite(beta);
  const validSe = typeof se === "number" && Number.isFinite(se) && se > 0;
  const waldZ = validBeta && validSe ? Math.abs(beta / se) : null;
  const validMlogp = typeof mlogp === "number" && Number.isFinite(mlogp) && mlogp >= 0 ? mlogp : null;
  const validPval = typeof pval === "number" && Number.isFinite(pval) && pval >= 0 && pval <= 1 ? pval : null;

  let effMlogp = null;
  if (validMlogp !== null) {
    effMlogp = validMlogp;
  } else if (validPval !== null && validPval > 0) {
    effMlogp = Math.max(0, -Math.log10(validPval));
  } else if (waldZ !== null) {
    effMlogp = mlogpFromZ(waldZ);
  }

  let effAbsZ = null;
  if (waldZ !== null) {
    effAbsZ = waldZ;
  } else if (effMlogp !== null) {
    effAbsZ = zFromMlogp(effMlogp);
  }

  return {
    pval: validPval,
    mlogp: effMlogp,
    absZ: effAbsZ,
  };
}

function parseCanonicalVariant(rawVariantId, chrom, pos, ref, alt) {
  const normChrom = normalizeChrom(chrom);
  const normRef = ref ? String(ref).trim().toUpperCase() : null;
  const normAlt = alt ? String(alt).trim().toUpperCase() : null;
  if (normChrom && Number.isSafeInteger(pos) && normRef && normAlt) {
    return {
      variantId: `${normChrom}:${pos}:${normRef}:${normAlt}`,
      chrom: normChrom,
      pos,
      ref: normRef,
      alt: normAlt,
    };
  }
  const trimmed = rawVariantId ? String(rawVariantId).trim() : "";
  const match = VARIANT_PARTS_RE.exec(trimmed);
  if (match) {
    const c = normalizeChrom(match[1]);
    const p = Number(match[2]);
    const r = match[3].toUpperCase();
    const a = match[4].toUpperCase();
    return {
      variantId: `${c}:${p}:${r}:${a}`,
      chrom: c,
      pos: Number.isSafeInteger(p) ? p : null,
      ref: r,
      alt: a,
    };
  }
  return {
    variantId: trimmed || null,
    chrom: normChrom,
    pos: Number.isSafeInteger(pos) ? pos : null,
    ref: normRef,
    alt: normAlt,
  };
}

function swappedSnvVariantId(variantId) {
  const match = VARIANT_PARTS_RE.exec(String(variantId ?? "").trim());
  if (!match) return null;
  const [, rawC, rawP, rawR, rawA] = match;
  if (rawR.length !== rawA.length) return null;
  return `${normalizeChrom(rawC)}:${rawP}:${rawA.toUpperCase()}:${rawR.toUpperCase()}`;
}

export function parseSusieCredibleSets(rawText, format = "tsv") {
  if (format === "json") {
    const parsed = JSON.parse(rawText);
    const entries = Array.isArray(parsed) ? parsed : (parsed.entries ?? []);
    return entries.map((e) => {
      const parsedVar = parseCanonicalVariant(e.variantId, e.chrom, e.pos, e.ref, e.alt);
      const strength = deriveMarginalStrength(e.pval ?? e.p ?? null, e.mlogp ?? null, e.beta ?? null, e.se ?? null);
      return {
        ...e,
        variantId: parsedVar.variantId ?? e.variantId,
        chrom: parsedVar.chrom,
        pos: parsedVar.pos,
        ref: parsedVar.ref,
        alt: parsedVar.alt,
        region: e.region ?? null,
        pval: strength.pval,
        mlogp: strength.mlogp,
        absZ: strength.absZ,
      };
    });
  }
  const lines = rawText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const header = lines[0].split("\t").map((h) => h.trim().toLowerCase());
  const idx = (names) => names.map((n) => header.indexOf(n)).find((i) => i !== -1) ?? -1;

  const traitIdx = idx(["trait", "phenocode", "phenotype", "locus_id"]);
  const regionIdx = idx(["region", "cs_id"]);
  const rawRegionColIdx = idx(["region"]);
  const locusIdx = traitIdx !== -1 ? traitIdx : regionIdx;
  const varIdx = idx(["variant_id", "v", "variant", "rsid"]);
  const chromIdx = idx(["chrom", "chr", "chromosome"]);
  const posIdx = idx(["pos", "position"]);
  const refIdx = idx(["ref", "allele1"]);
  const altIdx = idx(["alt", "allele2"]);
  const pipIdx = idx(["pip", "prob", "cs_specific_prob", "posterior_prob"]);
  const csSizeIdx = idx(["cs_size", "size"]);
  const csIdIdx = idx(["cs", "cs_id"]);
  const betaIdx = idx(["beta"]);
  const seIdx = idx(["se", "sebeta"]);
  const pIdx = idx(["p", "pval", "p_value"]);
  const mlogpIdx = idx(["mlogp"]);

  const out = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i].split("\t");
    const pip = pipIdx !== -1 ? Number(cols[pipIdx]) : Number.NaN;
    if (!Number.isFinite(pip)) continue;
    const rawChrom = chromIdx !== -1 ? cols[chromIdx] : null;
    const rawPos = posIdx !== -1 ? Number(cols[posIdx]) : null;
    const rawRef = refIdx !== -1 ? cols[refIdx] : null;
    const rawAlt = altIdx !== -1 ? cols[altIdx] : null;
    const rawVar = varIdx !== -1 ? cols[varIdx] : null;
    const parsedVar = parseCanonicalVariant(rawVar, rawChrom, rawPos, rawRef, rawAlt);
    if (!parsedVar.variantId) continue;
    const rawCs = csIdIdx !== -1 ? cols[csIdIdx]?.trim() : null;
    const parsedCs = rawCs && rawCs !== "NA" && Number.isFinite(Number(rawCs)) ? Math.trunc(Number(rawCs)) : null;
    const beta = betaIdx !== -1 ? parseMaybeInfNumber(cols[betaIdx]) : Number.NaN;
    const se = seIdx !== -1 ? parseMaybeInfNumber(cols[seIdx]) : Number.NaN;
    const pval = pIdx !== -1 ? parseMaybeInfNumber(cols[pIdx]) : Number.NaN;
    const mlogp = mlogpIdx !== -1 ? parseMaybeInfNumber(cols[mlogpIdx]) : Number.NaN;
    const strength = deriveMarginalStrength(
      Number.isFinite(pval) ? pval : null,
      Number.isFinite(mlogp) ? mlogp : null,
      Number.isFinite(beta) ? beta : null,
      Number.isFinite(se) && se > 0 ? se : null,
    );
    out.push({
      locusKey: locusIdx !== -1 ? cols[locusIdx]?.trim() : null,
      trait: traitIdx !== -1 ? cols[traitIdx]?.trim() : null,
      region: rawRegionColIdx !== -1 ? (cols[rawRegionColIdx]?.trim() || null) : null,
      variantId: parsedVar.variantId,
      chrom: parsedVar.chrom,
      pos: parsedVar.pos,
      ref: parsedVar.ref,
      alt: parsedVar.alt,
      pip,
      cs: parsedCs,
      csSize: csSizeIdx !== -1 && Number.isFinite(Number(cols[csSizeIdx])) ? Number(cols[csSizeIdx]) : null,
      beta: Number.isFinite(beta) ? beta : null,
      se: Number.isFinite(se) && se > 0 ? se : null,
      pval: strength.pval,
      mlogp: strength.mlogp,
      absZ: strength.absZ,
    });
  }
  return out;
}

/**
 * Parse a FinnGen R13 `*.SUSIE.cred.summary.tsv` file into per-(trait, region, cs)
 * summary records including `cs_log10bf`, `cs_avg_r2`, `cs_min_r2`, `lead_r2`, and lead marginal `p`.
 */
export function parseFinngenCredSummary(rawText) {
  const lines = rawText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const header = lines[0].split("\t").map((h) => h.trim().toLowerCase());
  const idx = (names) => names.map((n) => header.indexOf(n)).find((i) => i !== -1) ?? -1;

  const traitIdx = idx(["trait", "phenocode"]);
  const regionIdx = idx(["region"]);
  const csIdx = idx(["cs"]);
  const bfIdx = idx(["cs_log10bf"]);
  const avgR2Idx = idx(["cs_avg_r2"]);
  const minR2Idx = idx(["cs_min_r2"]);
  const leadR2Idx = idx(["lead_r2", "cs_avg_r2"]);
  const lowPurityIdx = idx(["low_purity"]);
  const csSizeIdx = idx(["cs_size"]);
  const goodCsIdx = idx(["good_cs"]);
  const vIdx = idx(["v", "variant", "variant_id"]);
  const pIdx = idx(["p", "pval"]);
  const betaIdx = idx(["beta"]);
  const sdIdx = idx(["sd", "se"]);
  const probIdx = idx(["prob", "pip"]);
  const csSpecificProbIdx = idx(["cs_specific_prob"]);

  const out = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i].split("\t");
    const trait = traitIdx !== -1 ? cols[traitIdx]?.trim() : null;
    const region = regionIdx !== -1 ? cols[regionIdx]?.trim() : null;
    const cs = csIdx !== -1 ? Math.trunc(Number(cols[csIdx])) : Number.NaN;
    if (!trait || !region || !Number.isFinite(cs) || cs < 1) continue;
    const parsedVar = vIdx !== -1 ? parseCanonicalVariant(cols[vIdx], null, null, null, null) : { variantId: null };
    const csLog10Bf = bfIdx !== -1 ? parseMaybeInfNumber(cols[bfIdx]) : Number.NaN;
    const leadP = pIdx !== -1 ? parseMaybeInfNumber(cols[pIdx]) : Number.NaN;
    const avgR2 = avgR2Idx !== -1 ? parseMaybeInfNumber(cols[avgR2Idx]) : Number.NaN;
    const minR2 = minR2Idx !== -1 ? parseMaybeInfNumber(cols[minR2Idx]) : Number.NaN;
    const leadR2 = leadR2Idx !== -1 ? parseMaybeInfNumber(cols[leadR2Idx]) : Number.NaN;
    const csSize = csSizeIdx !== -1 ? Number(cols[csSizeIdx]) : Number.NaN;
    const beta = betaIdx !== -1 ? parseMaybeInfNumber(cols[betaIdx]) : Number.NaN;
    const sd = sdIdx !== -1 ? parseMaybeInfNumber(cols[sdIdx]) : Number.NaN;
    const prob = probIdx !== -1 ? parseMaybeInfNumber(cols[probIdx]) : Number.NaN;
    const csSpecificProb = csSpecificProbIdx !== -1 ? parseMaybeInfNumber(cols[csSpecificProbIdx]) : Number.NaN;

    out.push({
      trait,
      traitLower: normScope(trait),
      region,
      cs,
      csLog10Bf: Number.isNaN(csLog10Bf) ? null : csLog10Bf,
      csAvgR2: Number.isFinite(avgR2) ? avgR2 : null,
      csMinR2: Number.isFinite(minR2) ? minR2 : null,
      leadR2: Number.isFinite(leadR2) ? leadR2 : null,
      lowPurity: lowPurityIdx !== -1 ? String(cols[lowPurityIdx]).trim().toLowerCase() === "true" : null,
      goodCs: goodCsIdx !== -1 ? String(cols[goodCsIdx]).trim().toLowerCase() === "true" : null,
      csSize: Number.isFinite(csSize) ? csSize : null,
      leadVariantId: parsedVar.variantId,
      leadP: Number.isFinite(leadP) && leadP >= 0 ? leadP : null,
      beta: Number.isFinite(beta) ? beta : null,
      sd: Number.isFinite(sd) ? sd : null,
      prob: Number.isFinite(prob) ? prob : null,
      csSpecificProb: Number.isFinite(csSpecificProb) ? csSpecificProb : null,
    });
  }
  return out;
}

/**
 * Load all `*.SUSIE.cred.summary.tsv` files in a FinnGen SuSiE directory.
 */
export async function loadFinngenCredSummaries(dirPath) {
  if (!dirPath || !fsSync.existsSync(dirPath)) return { filesLoaded: 0, summaries: [] };
  const entries = await fs.readdir(dirPath);
  const files = entries.filter((f) => f.endsWith(".SUSIE.cred.summary.tsv")).sort();
  const summaries = [];
  for (const file of files) {
    const raw = await fs.readFile(path.join(dirPath, file), "utf8");
    summaries.push(...parseFinngenCredSummary(raw));
  }
  return { filesLoaded: files.length, summaries };
}

/**
 * Extract compact per-locus, per-cohort marginal SNP strength maps (`mlogp`, `absZ`, `pval`)
 * from `coloc-inputs-500.ndjson.gz` (or plain `.ndjson`) so BBJ (and any FinnGen) SuSiE CSs
 * can be ranked by exact window marginal `max(|Z|)` / `min(p)`.
 */
export async function loadColocInputsMarginalMap(inputsPath) {
  if (!inputsPath || !fsSync.existsSync(inputsPath)) return null;
  const byLocus = new Map();
  let lociLoaded = 0;

  const indexCohort = (cohort) => {
    if (!cohort || !Array.isArray(cohort.snps)) return null;
    const map = new Map();
    for (const s of cohort.snps) {
      if (!s || !s.chrom || !Number.isSafeInteger(s.pos) || !s.ref || !s.alt) continue;
      const vid = `${normalizeChrom(s.chrom)}:${s.pos}:${String(s.ref).trim().toUpperCase()}:${String(s.alt).trim().toUpperCase()}`;
      const strength = deriveMarginalStrength(s.pval, s.mlogp, s.beta, s.se);
      if (strength.mlogp !== null || strength.absZ !== null) {
        map.set(vid, strength);
      }
    }
    return map;
  };

  const src = inputsPath.endsWith(".gz")
    ? fsSync.createReadStream(inputsPath).pipe(zlib.createGunzip())
    : fsSync.createReadStream(inputsPath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: src, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    if (!row.locusId) continue;
    lociLoaded += 1;
    const byDataset = new Map();
    if (row.c1?.datasetId) {
      const m1 = indexCohort(row.c1);
      if (m1) byDataset.set(row.c1.datasetId, m1);
    }
    if (row.c2?.datasetId) {
      const m2 = indexCohort(row.c2);
      if (m2) byDataset.set(row.c2.datasetId, m2);
    }
    byLocus.set(row.locusId, {
      locusId: row.locusId,
      c1DatasetId: row.c1?.datasetId ?? row.loc?.discoveryDataset ?? null,
      c2DatasetId: row.c2?.datasetId ?? row.loc?.targetDataset ?? null,
      byDataset,
    });
  }
  return { lociLoaded, byLocus };
}

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function pearsonCorrelation(xs, ys) {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return null;
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i += 1) {
    const vx = xs[i] - meanX;
    const vy = ys[i] - meanY;
    num += vx * vy;
    dx += vx * vx;
    dy += vy * vy;
  }
  if (!(dx > 0) || !(dy > 0)) return null;
  return num / Math.sqrt(dx * dy);
}

function rankArray(values) {
  const indexed = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const ranks = new Array(values.length);
  let i = 0;
  while (i < indexed.length) {
    let j = i;
    while (j + 1 < indexed.length && indexed[j + 1].v === indexed[i].v) j += 1;
    const avgRank = 0.5 * (i + j) + 1;
    for (let k = i; k <= j; k += 1) ranks[indexed[k].i] = avgRank;
    i = j + 1;
  }
  return ranks;
}

function roundOrNull(val, digits = 4) {
  return typeof val === "number" && Number.isFinite(val) ? Number(val.toFixed(digits)) : null;
}

function wilsonCi95(captured, total) {
  if (!Number.isFinite(total) || total <= 0) return null;
  const z = 1.959963984540054;
  const p = captured / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total)) / denom;
  const lowPct = Number(Math.max(0, (center - half) * 100).toFixed(1));
  const highPct = Number(Math.min(100, (center + half) * 100).toFixed(1));
  return { lowPct, highPct, label: `${lowPct.toFixed(1)}%–${highPct.toFixed(1)}%` };
}

function formatRatioBucket(captured, total) {
  const ci = wilsonCi95(captured, total);
  return {
    captured,
    total,
    ratePct: total > 0 ? Number(((captured / total) * 100).toFixed(2)) : null,
    ratio: `${captured}/${total}`,
    wilsonCi95Pct: ci,
  };
}

function extractRecordMeta(rawLocus) {
  const loc = rawLocus.loc && typeof rawLocus.loc === "object" ? rawLocus.loc : {};
  const colocBlock = rawLocus.coloc && typeof rawLocus.coloc === "object" ? rawLocus.coloc : rawLocus;
  const discoveryDataset =
    loc.discoveryDataset ??
    rawLocus.discoveryDataset ??
    colocBlock.telemetry?.[0]?.datasetId ??
    null;
  const targetDataset =
    loc.targetDataset ??
    rawLocus.targetDataset ??
    colocBlock.telemetry?.[1]?.datasetId ??
    null;
  const discoveryTrait = loc.discoveryTrait ?? rawLocus.discoveryTrait ?? null;
  const targetTrait = loc.targetTrait ?? rawLocus.targetTrait ?? null;
  const discoveryAncestry = loc.discoveryAncestry ?? rawLocus.discoveryAncestry ?? null;
  const gene = loc.gene ?? rawLocus.gene ?? null;
  const traitQuery = loc.traitQuery ?? rawLocus.traitQuery ?? null;
  const win = colocBlock.window ?? rawLocus.window ?? null;
  const winChrom = normalizeChrom(win?.chrom ?? colocBlock.jointCs?.[0]?.chrom ?? loc.chrom ?? rawLocus.chrom);
  const winStart = typeof win?.start === "number" ? win.start : null;
  const winEnd = typeof win?.end === "number" ? win.end : null;
  const centerPos =
    typeof win?.centerPos === "number"
      ? win.centerPos
      : winStart !== null && winEnd !== null
        ? Math.round(0.5 * (winStart + winEnd))
        : (loc.pos38 ?? rawLocus.pos38 ?? null);
  return {
    locusId: rawLocus.locusId ?? loc.locusId ?? null,
    discoveryAncestry,
    discoveryDataset,
    targetDataset,
    discoveryTrait,
    targetTrait,
    gene,
    traitQuery,
    colocBlock,
    winChrom,
    winStart,
    winEnd,
    centerPos,
    flags: Array.isArray(colocBlock.flags) ? colocBlock.flags : [],
  };
}

function sourceToDatasetId(source) {
  const s = String(source ?? "").toLowerCase();
  if (s === "finngen" || s === "finngen-r13") return "finngen-r13";
  if (s === "bbj") return "bbj";
  return null;
}

function datasetIdToSource(datasetId) {
  if (datasetId === "finngen-r13") return "FinnGen";
  if (datasetId === "bbj") return "BBJ";
  return null;
}

function reweightPpH4AtP12(colocBlock, targetP12) {
  if (Array.isArray(colocBlock.priorSensitivity)) {
    const exact = colocBlock.priorSensitivity.find(
      (pt) => typeof pt.p12 === "number" && Math.abs(pt.p12 - targetP12) <= 1e-12 * Math.max(1, targetP12),
    );
    if (exact && typeof exact.ppH4 === "number" && Number.isFinite(exact.ppH4)) {
      return exact.ppH4;
    }
  }
  const post = colocBlock.posteriors;
  if (!post || typeof post.ppH4 !== "number" || !Number.isFinite(post.ppH4)) return null;
  const baseP12 = colocBlock.priors?.p12 ?? 1e-5;
  const ratio = targetP12 / baseP12;
  const h4 = post.ppH4;
  const nonH4 = Math.max(0, (post.ppH0 ?? 0) + (post.ppH1 ?? 0) + (post.ppH2 ?? 0) + (post.ppH3 ?? 0));
  const denom = nonH4 + ratio * h4;
  if (!(denom > 0)) return h4;
  return (ratio * h4) / denom;
}

function isPriorRobustH4Record(colocBlock) {
  if (typeof colocBlock.priorRobustH4 === "boolean") return colocBlock.priorRobustH4;
  return WALLACE_SWEEP_DESC.every((p12) => {
    const h4 = reweightPpH4AtP12(colocBlock, p12);
    return h4 !== null && h4 >= 0.8;
  });
}

function compareFinngenCredCs(a, b) {
  // Lower lead p is stronger (0 is strongest). Null/NaN treated as Infinity.
  const ap = a.cred?.leadP ?? Number.POSITIVE_INFINITY;
  const bp = b.cred?.leadP ?? Number.POSITIVE_INFINITY;
  if (ap !== bp) return ap - bp;
  // Tie-break by cs_log10bf descending (Infinity > finite).
  const abf = a.cred?.csLog10Bf ?? Number.NEGATIVE_INFINITY;
  const bbf = b.cred?.csLog10Bf ?? Number.NEGATIVE_INFINITY;
  if (abf !== bbf) return bbf > abf ? 1 : -1;
  // Tie-break by window max |Z| descending.
  const az = a.winMaxAbsZ ?? Number.NEGATIVE_INFINITY;
  const bz = b.winMaxAbsZ ?? Number.NEGATIVE_INFINITY;
  if (az !== bz) return bz - az;
  // Tie-break by max PIP descending, then cs ascending.
  if (a.maxPip !== b.maxPip) return b.maxPip - a.maxPip;
  return a.cs - b.cs;
}

function compareWindowMinPCs(a, b) {
  // Larger window max mlogp (= smaller min p, without underflow) is stronger.
  const am = a.winMaxMlogp ?? Number.NEGATIVE_INFINITY;
  const bm = b.winMaxMlogp ?? Number.NEGATIVE_INFINITY;
  if (am !== bm) return bm > am ? 1 : -1;
  const az = a.winMaxAbsZ ?? Number.NEGATIVE_INFINITY;
  const bz = b.winMaxAbsZ ?? Number.NEGATIVE_INFINITY;
  if (az !== bz) return bz > az ? 1 : -1;
  const abf = a.cred?.csLog10Bf ?? Number.NEGATIVE_INFINITY;
  const bbf = b.cred?.csLog10Bf ?? Number.NEGATIVE_INFINITY;
  if (abf !== bbf) return bbf > abf ? 1 : -1;
  if (a.maxPip !== b.maxPip) return b.maxPip - a.maxPip;
  return a.cs - b.cs;
}

function compareBbjStrengthCs(a, b) {
  // Prefer window marginal max |Z| / max mlogp (min p) from coloc-inputs; fall back to max PIP.
  const aHasMarg = a.winMaxMlogp !== null || a.winMaxAbsZ !== null;
  const bHasMarg = b.winMaxMlogp !== null || b.winMaxAbsZ !== null;
  if (aHasMarg && bHasMarg) {
    const am = a.winMaxMlogp ?? Number.NEGATIVE_INFINITY;
    const bm = b.winMaxMlogp ?? Number.NEGATIVE_INFINITY;
    if (am !== bm) return bm > am ? 1 : -1;
    const az = a.winMaxAbsZ ?? Number.NEGATIVE_INFINITY;
    const bz = b.winMaxAbsZ ?? Number.NEGATIVE_INFINITY;
    if (az !== bz) return bz > az ? 1 : -1;
  } else if (aHasMarg !== bHasMarg) {
    return aHasMarg ? -1 : 1;
  }
  if (a.maxPip !== b.maxPip) return b.maxPip - a.maxPip;
  return a.cs - b.cs;
}

function variantSetHas(set, variantId) {
  if (!variantId) return false;
  if (set.has(variantId)) return true;
  const sw = swappedSnvVariantId(variantId);
  return sw !== null && set.has(sw);
}

function setsOverlap(listA, listB) {
  const s = new Set();
  for (const e of listA) {
    s.add(e.variantId);
    const sw = swappedSnvVariantId(e.variantId);
    if (sw) s.add(sw);
  }
  return listB.some((e) => s.has(e.variantId));
}

/**
 * Evaluate PheMesh joint `SNP.PP_H4` 95% credible sets, multi-signal triage,
 * H1/H2 null-cohort exemption, coverage gating, and Wallace prior sensitivity
 * against in-sample SuSiE credible-set benchmarks (FinnGen R13 / BBJ).
 */
export function evaluateSusieCalibration(colocLoci, susieEntries, options = {}) {
  const allowUnscoped = options.allowUnscoped === true;
  const finngenCredSummaries = Array.isArray(options.finngenCredSummaries) ? options.finngenCredSummaries : [];
  const marginalMap = options.marginalStrengthByLocus ?? null; // from loadColocInputsMarginalMap

  // Index FinnGen cred.summary.tsv by `${traitLower}\0${region}\0${cs}`
  const credByKey = new Map();
  for (const row of finngenCredSummaries) {
    const k = `${row.traitLower}\0${row.region}\0${row.cs}`;
    credByKey.set(k, row);
  }

  const susieByVariant = new Map();
  const susieByScopeVariant = new Map();
  const susieByChrom = new Map();
  const susieBySourceChrom = new Map();
  const traitsBySource = new Map();
  let hasStrictTraitScopes = false;

  for (const rawEntry of susieEntries) {
    const parsedVar = parseCanonicalVariant(
      rawEntry.variantId,
      rawEntry.chrom,
      rawEntry.pos,
      rawEntry.ref,
      rawEntry.alt,
    );
    const explicitTraitScope = normScope(rawEntry.trait);
    const scopeKey = explicitTraitScope ?? normScope(rawEntry.locusKey);
    if (explicitTraitScope) hasStrictTraitScopes = true;
    const source = rawEntry.source ?? "default";
    const entry = {
      ...rawEntry,
      source,
      variantId: parsedVar.variantId ?? rawEntry.variantId,
      chrom: parsedVar.chrom,
      pos: parsedVar.pos,
      ref: parsedVar.ref,
      alt: parsedVar.alt,
      region: rawEntry.region ?? null,
      scopeKey,
      hasStrictScope: Boolean(explicitTraitScope),
    };
    const prev = susieByVariant.get(entry.variantId);
    if (!prev || entry.pip > prev.pip) {
      susieByVariant.set(entry.variantId, entry);
    }
    if (entry.scopeKey) {
      const composite = `${entry.scopeKey}\0${entry.variantId}`;
      const prevScoped = susieByScopeVariant.get(composite);
      if (!prevScoped || entry.pip > prevScoped.pip) {
        susieByScopeVariant.set(composite, entry);
      }
      if (!traitsBySource.has(source)) traitsBySource.set(source, new Set());
      traitsBySource.get(source).add(entry.scopeKey);
    }
    if (entry.chrom && Number.isSafeInteger(entry.pos)) {
      const list = susieByChrom.get(entry.chrom);
      if (list) list.push(entry);
      else susieByChrom.set(entry.chrom, [entry]);

      const scKey = `${source}\0${entry.chrom}`;
      const scList = susieBySourceChrom.get(scKey);
      if (scList) scList.push(entry);
      else susieBySourceChrom.set(scKey, [entry]);
    }
  }

  let unscopedFallbackBlocked = 0;

  const lookupSusie = (variantId, scopes = []) => {
    const parsed = parseCanonicalVariant(variantId, null, null, null, null);
    const id = parsed.variantId ?? variantId;
    if (!id) return null;
    const swapped = swappedSnvVariantId(id);

    for (const scope of scopes) {
      const scopedDirect = susieByScopeVariant.get(`${scope}\0${id}`);
      if (scopedDirect) return scopedDirect;
      if (swapped) {
        const scopedSwap = susieByScopeVariant.get(`${scope}\0${swapped}`);
        if (scopedSwap) return scopedSwap;
      }
    }

    if (hasStrictTraitScopes && scopes.length > 0 && !allowUnscoped) {
      if (susieByVariant.has(id) || (swapped && susieByVariant.has(swapped))) {
        unscopedFallbackBlocked += 1;
      }
      return null;
    }

    const direct = susieByVariant.get(id);
    if (direct) return direct;
    return swapped ? (susieByVariant.get(swapped) ?? null) : null;
  };

  // Helper to get marginal strength from coloc-inputs-500 for a (locusId, source, variantId)
  const lookupMarginalFromInputs = (locusId, source, variantId) => {
    if (!marginalMap || !locusId || !variantId) return null;
    const locusData = marginalMap.byLocus.get(locusId);
    if (!locusData) return null;
    const dsId = sourceToDatasetId(source);
    const dsMap = dsId ? locusData.byDataset.get(dsId) : null;
    if (!dsMap) return null;
    const direct = dsMap.get(variantId);
    if (direct) return direct;
    const sw = swappedSnvVariantId(variantId);
    return sw ? (dsMap.get(sw) ?? null) : null;
  };

  // Helper to get scoped SuSiE entries in a 500 kb window for a record.
  const getWindowSusiePool = (rawLocus, meta) => {
    const scopes = [
      normScope(meta.locusId),
      normScope(rawLocus.trait),
      normScope(meta.discoveryTrait),
      normScope(meta.targetTrait),
    ].filter(Boolean);
    if (!meta.winChrom || meta.winStart === null || meta.winEnd === null) {
      return { winPool: [], scopes };
    }
    const cands = (susieByChrom.get(meta.winChrom) ?? []).filter(
      (c) => c.pos >= meta.winStart && c.pos <= meta.winEnd,
    );
    const hasCohortIds = Boolean(meta.discoveryDataset || meta.targetDataset);
    const allowedSourceTrait = new Set();
    if (meta.discoveryDataset && meta.discoveryTrait) {
      const src = datasetIdToSource(meta.discoveryDataset);
      if (src) allowedSourceTrait.add(`${src}\0${normScope(meta.discoveryTrait)}`);
    }
    if (meta.targetDataset && meta.targetTrait) {
      const src = datasetIdToSource(meta.targetDataset);
      if (src) allowedSourceTrait.add(`${src}\0${normScope(meta.targetTrait)}`);
    }

    let winPool;
    if (hasCohortIds && allowedSourceTrait.size > 0 && hasStrictTraitScopes) {
      winPool = cands.filter((c) => c.scopeKey && allowedSourceTrait.has(`${c.source}\0${c.scopeKey}`));
    } else if (scopes.length > 0) {
      winPool = cands.filter((c) => c.scopeKey && scopes.includes(c.scopeKey));
    } else {
      winPool = cands;
    }
    return { winPool, scopes };
  };

  // Helper to get exact cohort SuSiE CS (`cs >= 1`) entries if that cohort has a loaded SuSiE file for its trait.
  const getCohortSusieCsEntries = (datasetId, trait, winChrom, winStart, winEnd) => {
    const src = datasetIdToSource(datasetId);
    const t = normScope(trait);
    if (!src || !t || !winChrom || winStart === null || winEnd === null) return null;
    const loadedTraits = traitsBySource.get(src);
    if (!loadedTraits || !loadedTraits.has(t)) return null;
    const list = susieBySourceChrom.get(`${src}\0${winChrom}`) ?? [];
    return list.filter((e) => e.scopeKey === t && typeof e.cs === "number" && e.cs >= 1 && e.pos >= winStart && e.pos <= winEnd);
  };

  // ── 1. Top-level overall evaluation (preserves 100% backward compatibility with unit tests) ──
  const narrowingRatios = [];
  const jointCsSizes = [];
  const singleCsSizes = [];
  const phemeshPips = [];
  const susiePips = [];
  let highConfSusieTotal = 0;
  let highConfSusieCaptured = 0;
  let veryHighConfSusieTotal = 0;
  let veryHighConfSusieCaptured = 0;
  let lociEvaluated = 0;

  for (const rawLocus of colocLoci) {
    const colocBlock = rawLocus.coloc && typeof rawLocus.coloc === "object" ? rawLocus.coloc : rawLocus;
    if (colocBlock.status && colocBlock.status !== "ok") continue;
    const jointCs = Array.isArray(colocBlock.jointCs) ? colocBlock.jointCs : [];
    if (jointCs.length === 0) continue;

    const scopes = [
      normScope(rawLocus.locusId ?? rawLocus.loc?.locusId),
      normScope(rawLocus.trait),
      normScope(rawLocus.discoveryTrait ?? rawLocus.loc?.discoveryTrait),
      normScope(rawLocus.targetTrait ?? rawLocus.loc?.targetTrait),
    ].filter(Boolean);

    lociEvaluated += 1;
    jointCsSizes.push(jointCs.length);

    let minSingleCsSize =
      typeof colocBlock.minSingleCsSize === "number" && colocBlock.minSingleCsSize > 0
        ? colocBlock.minSingleCsSize
        : null;
    if (minSingleCsSize === null) {
      const c1 = colocBlock.cohort1CsSize ?? colocBlock.cohort1Cs?.csSize;
      const c2 = colocBlock.cohort2CsSize ?? colocBlock.cohort2Cs?.csSize;
      if (typeof c1 === "number" && c1 > 0 && typeof c2 === "number" && c2 > 0) {
        minSingleCsSize = Math.min(c1, c2);
      } else if (typeof c1 === "number" && c1 > 0) {
        minSingleCsSize = c1;
      } else if (typeof c2 === "number" && c2 > 0) {
        minSingleCsSize = c2;
      }
    }
    if (minSingleCsSize !== null) {
      singleCsSizes.push(minSingleCsSize);
      narrowingRatios.push(minSingleCsSize / jointCs.length);
    }

    const jointIds = new Set();
    for (const snp of jointCs) {
      const parsed = parseCanonicalVariant(snp.variantId, snp.chrom, snp.pos, snp.ref, snp.alt);
      const id = parsed.variantId ?? snp.variantId;
      if (id) {
        jointIds.add(id);
        const swapped = swappedSnvVariantId(id);
        if (swapped) jointIds.add(swapped);
      }
      const ref = lookupSusie(id, scopes);
      if (ref) {
        phemeshPips.push(snp.pip);
        susiePips.push(ref.pip);
      }
    }

    let locusSusieTop = rawLocus.referenceSusieTopVariantId
      ? lookupSusie(rawLocus.referenceSusieTopVariantId, scopes)
      : colocBlock.referenceSusieTopVariantId
        ? lookupSusie(colocBlock.referenceSusieTopVariantId, scopes)
        : null;

    if (!locusSusieTop) {
      const win = colocBlock.window ?? rawLocus.window ?? null;
      const winChrom = normalizeChrom(win?.chrom ?? jointCs[0]?.chrom);
      const winStart = typeof win?.start === "number" ? win.start : null;
      const winEnd = typeof win?.end === "number" ? win.end : null;
      if (winChrom && winStart !== null && winEnd !== null) {
        const candidates = (susieByChrom.get(winChrom) ?? []).filter(
          (cand) => cand.pos >= winStart && cand.pos <= winEnd,
        );
        const scopedCandidates =
          scopes.length > 0
            ? candidates.filter((cand) => cand.scopeKey && scopes.includes(cand.scopeKey))
            : [];
        const blockCrossTrait = hasStrictTraitScopes && scopes.length > 0 && !allowUnscoped;
        if (blockCrossTrait && scopedCandidates.length === 0 && candidates.length > 0) {
          unscopedFallbackBlocked += 1;
        }
        const pool =
          scopedCandidates.length > 0 ? scopedCandidates : blockCrossTrait ? [] : candidates;
        for (const cand of pool) {
          if (!locusSusieTop || cand.pip > locusSusieTop.pip) {
            locusSusieTop = cand;
          }
        }
      }
    }

    if (locusSusieTop) {
      const captured = jointIds.has(locusSusieTop.variantId);
      if (locusSusieTop.pip >= 0.5) {
        highConfSusieTotal += 1;
        if (captured) highConfSusieCaptured += 1;
      }
      if (locusSusieTop.pip >= 0.9) {
        veryHighConfSusieTotal += 1;
        if (captured) veryHighConfSusieCaptured += 1;
      }
    }
  }

  const pearsonR = pearsonCorrelation(phemeshPips, susiePips);
  const spearmanRho =
    phemeshPips.length >= 2
      ? pearsonCorrelation(rankArray(phemeshPips), rankArray(susiePips))
      : null;

  // ── 2. Stratified evaluation with ALL THREE primary-CS definitions & deduplication ──
  const DEFINITION_NAMES = ["primaryByStrength", "primaryByWindowMinP", "primaryByRawCs1"];

  const evalStratum = (records) => {
    // Legacy backward-compatible counters
    const cs1All90 = [0, 0];
    const csGt1All90 = [0, 0];
    const cs1Top90 = [0, 0];
    const csGt1Top90 = [0, 0];
    const cs1Top50 = [0, 0];
    const csGt1Top50 = [0, 0];

    const allX = [];
    const allY = [];
    const noNeg1X = [];
    const noNeg1Y = [];
    const bySourcePips = {
      FinnGen: { x: [], y: [] },
      BBJ: { x: [], y: [], noNeg1X: [], noNeg1Y: [] },
    };

    let tp = 0;
    let fp = 0;
    let fn = 0;
    let tn = 0;
    let ldUncheckedInStratum = 0;
    let bbjMarginalMatchedCs = 0;
    let bbjPipFallbackCs = 0;

    // Collect variant-level and locus-top observations for all 3 primary definitions
    const obsByDef = Object.fromEntries(
      DEFINITION_NAMES.map((name) => [name, { variantRows: [], locusTopRows: [] }]),
    );

    for (const rawLocus of records) {
      const meta = extractRecordMeta(rawLocus);
      const colocBlock = meta.colocBlock;
      if (meta.flags.includes("LD_UNAVAILABLE_MULTI_SIGNAL_UNCHECKED")) {
        ldUncheckedInStratum += 1;
      }
      const { winPool, scopes } = getWindowSusiePool(rawLocus, meta);

      if (winPool.length > 0) {
        const bySourceCs = new Map();
        for (const e of winPool) {
          if (typeof e.cs === "number" && e.cs >= 1) {
            const k = `${e.source}\0${e.scopeKey ?? "default"}`;
            if (!bySourceCs.has(k)) bySourceCs.set(k, new Set());
            bySourceCs.get(k).add(`${e.region ?? "win"}\0${e.cs}`);
          }
        }
        const isMultiTruth = [...bySourceCs.values()].some((s) => s.size >= 2);
        const flagged = meta.flags.includes("MULTI_SIGNAL_WARNING");
        if (isMultiTruth && flagged) tp += 1;
        else if (!isMultiTruth && flagged) fp += 1;
        else if (isMultiTruth && !flagged) fn += 1;
        else tn += 1;
      }

      if (colocBlock.status && colocBlock.status !== "ok") continue;
      const jointCs = Array.isArray(colocBlock.jointCs) ? colocBlock.jointCs : [];
      if (jointCs.length === 0) continue;

      const jointIds = new Set();
      for (const snp of jointCs) {
        const parsed = parseCanonicalVariant(snp.variantId, snp.chrom, snp.pos, snp.ref, snp.alt);
        const id = parsed.variantId ?? snp.variantId;
        if (id) {
          jointIds.add(id);
          const swapped = swappedSnvVariantId(id);
          if (swapped) jointIds.add(swapped);
        }
        const ref = lookupSusie(id, scopes);
        if (ref) {
          allX.push(ref.pip);
          allY.push(snp.pip);
          if (ref.cs !== -1) {
            noNeg1X.push(ref.pip);
            noNeg1Y.push(snp.pip);
          }
          if (ref.source === "FinnGen") {
            bySourcePips.FinnGen.x.push(ref.pip);
            bySourcePips.FinnGen.y.push(snp.pip);
          } else if (ref.source === "BBJ") {
            bySourcePips.BBJ.x.push(ref.pip);
            bySourcePips.BBJ.y.push(snp.pip);
            if (ref.cs !== -1) {
              bySourcePips.BBJ.noNeg1X.push(ref.pip);
              bySourcePips.BBJ.noNeg1Y.push(snp.pip);
            }
          }
        }
      }

      // Legacy byVar calculation (for backward-compatible fields)
      const byVar = new Map();
      for (const e of winPool) {
        if (typeof e.cs !== "number" || e.cs < 1) continue;
        const prev = byVar.get(e.variantId);
        if (!prev || e.pip > prev.pip) byVar.set(e.variantId, e);
      }
      let topEntry = null;
      for (const e of byVar.values()) {
        if (!topEntry || e.pip > topEntry.pip) topEntry = e;
        if (e.pip >= 0.9) {
          const arr = e.cs === 1 ? cs1All90 : csGt1All90;
          arr[1] += 1;
          if (jointIds.has(e.variantId)) arr[0] += 1;
        }
      }
      if (topEntry) {
        if (topEntry.pip >= 0.9) {
          const arr = topEntry.cs === 1 ? cs1Top90 : csGt1Top90;
          arr[1] += 1;
          if (jointIds.has(topEntry.variantId)) arr[0] += 1;
        }
        if (topEntry.pip >= 0.5) {
          const arr = topEntry.cs === 1 ? cs1Top50 : csGt1Top50;
          arr[1] += 1;
          if (jointIds.has(topEntry.variantId)) arr[0] += 1;
        }
      }

      // Build CS groups per (source, trait) within this 500 kb window for all 3 primary definitions
      const groupsBySourceTrait = new Map();
      for (const e of winPool) {
        if (typeof e.cs !== "number" || e.cs < 1) continue;
        const stKey = `${e.source}\0${e.scopeKey ?? "default"}`;
        if (!groupsBySourceTrait.has(stKey)) groupsBySourceTrait.set(stKey, new Map());
        const csMap = groupsBySourceTrait.get(stKey);
        const csKey = `${e.region ?? "win"}\0${e.cs}`;
        let g = csMap.get(csKey);
        if (!g) {
          const cred =
            e.source === "FinnGen" && e.scopeKey && e.region
              ? (credByKey.get(`${e.scopeKey}\0${e.region}\0${e.cs}`) ?? null)
              : null;
          g = {
            source: e.source,
            trait: e.scopeKey ?? "default",
            region: e.region ?? "win",
            cs: e.cs,
            csKey,
            cred,
            winMaxMlogp: null,
            winMaxAbsZ: null,
            maxPip: e.pip,
            entries: [],
          };
          csMap.set(csKey, g);
        }
        g.entries.push(e);
        if (e.pip > g.maxPip) g.maxPip = e.pip;

        // Gather marginal strength for this SNP inside the 500 kb window
        let snpMlogp = typeof e.mlogp === "number" && Number.isFinite(e.mlogp) ? e.mlogp : null;
        let snpAbsZ = typeof e.absZ === "number" && Number.isFinite(e.absZ) ? e.absZ : null;
        if (snpMlogp === null || snpAbsZ === null) {
          const fromInputs = lookupMarginalFromInputs(meta.locusId, e.source, e.variantId);
          if (fromInputs) {
            if (snpMlogp === null) snpMlogp = fromInputs.mlogp;
            if (snpAbsZ === null) snpAbsZ = fromInputs.absZ;
          }
        }
        if (snpMlogp !== null && (g.winMaxMlogp === null || snpMlogp > g.winMaxMlogp)) {
          g.winMaxMlogp = snpMlogp;
        }
        if (snpAbsZ !== null && (g.winMaxAbsZ === null || snpAbsZ > g.winMaxAbsZ)) {
          g.winMaxAbsZ = snpAbsZ;
        }
      }

      // Determine primary CS key under each of the 3 definitions per (source, trait)
      const primaryKeyByDef = {
        primaryByStrength: new Map(),
        primaryByWindowMinP: new Map(),
        primaryByRawCs1: new Map(),
      };

      for (const [stKey, csMap] of groupsBySourceTrait.entries()) {
        const list = [...csMap.values()];
        if (list.length === 0) continue;
        const src = list[0].source;
        if (src === "BBJ") {
          for (const g of list) {
            if (g.winMaxMlogp !== null || g.winMaxAbsZ !== null) bbjMarginalMatchedCs += 1;
            else bbjPipFallbackCs += 1;
          }
        }
        const sortedStrength = [...list].sort(
          src === "FinnGen" ? compareFinngenCredCs : compareBbjStrengthCs,
        );
        const sortedMinP = [...list].sort(
          src === "FinnGen" ? compareWindowMinPCs : compareBbjStrengthCs,
        );
        primaryKeyByDef.primaryByStrength.set(stKey, sortedStrength[0].csKey);
        primaryKeyByDef.primaryByWindowMinP.set(stKey, sortedMinP[0].csKey);
      }

      // For each definition, collapse entries in this window per (source, trait, variantId)
      for (const defName of DEFINITION_NAMES) {
        const byStVar = new Map();
        for (const [stKey, csMap] of groupsBySourceTrait.entries()) {
          const primCsKey = primaryKeyByDef[defName].get(stKey) ?? null;
          for (const g of csMap.values()) {
            const isPrimary = defName === "primaryByRawCs1" ? g.cs === 1 : g.csKey === primCsKey;
            for (const e of g.entries) {
              const stvKey = `${e.source}\0${e.scopeKey ?? "default"}\0${e.variantId}`;
              const prev = byStVar.get(stvKey);
              if (!prev || e.pip > prev.pip || (e.pip === prev.pip && isPrimary && !prev.isPrimary)) {
                byStVar.set(stvKey, {
                  stvKey,
                  source: e.source,
                  trait: e.scopeKey ?? "default",
                  variantId: e.variantId,
                  pip: e.pip,
                  cs: e.cs,
                  isPrimary,
                  captured: variantSetHas(jointIds, e.variantId),
                  locusId: meta.locusId,
                  discoveryAncestry: meta.discoveryAncestry,
                });
              }
            }
          }
        }

        // Push all variant rows in window, and per-window top variant (by highest PIP across window)
        let windowTop = null;
        for (const obs of byStVar.values()) {
          obsByDef[defName].variantRows.push(obs);
          if (!windowTop || obs.pip > windowTop.pip) {
            windowTop = obs;
          }
        }
        if (windowTop) {
          obsByDef[defName].locusTopRows.push(windowTop);
        }
      }
    }

    // Aggregate all-window rows & deduplicated unique (source, trait, variant) counts per definition
    const summarizeObsList = (rows) => {
      const p90 = [0, 0];
      const s90 = [0, 0];
      const p50 = [0, 0];
      const s50 = [0, 0];
      for (const r of rows) {
        if (r.pip >= 0.9) {
          const arr = r.isPrimary ? p90 : s90;
          arr[1] += 1;
          if (r.captured) arr[0] += 1;
        }
        if (r.pip >= 0.5) {
          const arr = r.isPrimary ? p50 : s50;
          arr[1] += 1;
          if (r.captured) arr[0] += 1;
        }
      }
      return {
        pipGe09: { primary: formatRatioBucket(p90[0], p90[1]), secondary: formatRatioBucket(s90[0], s90[1]) },
        pipGe05: { primary: formatRatioBucket(p50[0], p50[1]), secondary: formatRatioBucket(s50[0], s50[1]) },
      };
    };

    const deduplicateByStv = (rows) => {
      const grouped = new Map();
      for (const r of rows) {
        if (!grouped.has(r.stvKey)) grouped.set(r.stvKey, []);
        grouped.get(r.stvKey).push(r);
      }
      const uniqueRows = [];
      let bidirectionalEurEasKeys = 0;
      let duplicateRowsRemoved = 0;
      let pipGe09DupRemoved = 0;
      let pipGe05DupRemoved = 0;
      let captureDiscordantKeys = 0;
      let primaryDiscordantKeys = 0;

      for (const list of grouped.values()) {
        if (list.length > 1) {
          duplicateRowsRemoved += list.length - 1;
          if (list[0].pip >= 0.9) pipGe09DupRemoved += list.length - 1;
          if (list[0].pip >= 0.5) pipGe05DupRemoved += list.length - 1;
          const ancestries = new Set(list.map((x) => x.discoveryAncestry).filter(Boolean));
          if (ancestries.has("European") && ancestries.has("East Asian")) {
            bidirectionalEurEasKeys += 1;
          }
          if (new Set(list.map((x) => x.captured)).size > 1) captureDiscordantKeys += 1;
          if (new Set(list.map((x) => x.isPrimary)).size > 1) primaryDiscordantKeys += 1;
        }
        // Canonical representative: prefer discovery ancestry matching source (EUR->FinnGen, EAS->BBJ),
        // then deterministic locusId ascending.
        const sorted = [...list].sort((a, b) => {
          const aMatch =
            (a.source === "FinnGen" && a.discoveryAncestry === "European") ||
            (a.source === "BBJ" && a.discoveryAncestry === "East Asian")
              ? 0
              : 1;
          const bMatch =
            (b.source === "FinnGen" && b.discoveryAncestry === "European") ||
            (b.source === "BBJ" && b.discoveryAncestry === "East Asian")
              ? 0
              : 1;
          if (aMatch !== bMatch) return aMatch - bMatch;
          return String(a.locusId ?? "").localeCompare(String(b.locusId ?? ""));
        });
        uniqueRows.push(sorted[0]);
      }

      return {
        uniqueRows,
        duplicateStats: {
          totalRowsEvaluated: rows.length,
          uniqueSourceTraitVariants: uniqueRows.length,
          duplicateRowsRemoved,
          bidirectionalEurEasDuplicateKeys: bidirectionalEurEasKeys,
          pipGe09DuplicatesRemoved: pipGe09DupRemoved,
          pipGe05DuplicatesRemoved: pipGe05DupRemoved,
          captureDiscordantDuplicates: captureDiscordantKeys,
          primaryClassificationDiscordantDuplicates: primaryDiscordantKeys,
        },
      };
    };

    const primaryDefinitions = {};
    for (const defName of DEFINITION_NAMES) {
      const allVarSummary = summarizeObsList(obsByDef[defName].variantRows);
      const dedupVar = deduplicateByStv(obsByDef[defName].variantRows);
      const dedupVarSummary = summarizeObsList(dedupVar.uniqueRows);
      const allTopSummary = summarizeObsList(obsByDef[defName].locusTopRows);
      const dedupTop = deduplicateByStv(obsByDef[defName].locusTopRows);
      const dedupTopSummary = summarizeObsList(dedupTop.uniqueRows);

      primaryDefinitions[defName] = {
        allWindowRows: {
          ...allVarSummary,
          locusTopGe09: allTopSummary.pipGe09,
          locusTopGe05: allTopSummary.pipGe05,
        },
        deduplicatedUniqueSourceTraitVariant: {
          ...dedupVarSummary,
          locusTopGe09: dedupTopSummary.pipGe09,
          locusTopGe05: dedupTopSummary.pipGe05,
          duplicates: dedupVar.duplicateStats,
          locusTopDuplicates: dedupTop.duplicateStats,
        },
      };
    }

    const rAll = pearsonCorrelation(allY, allX);
    const rhoAll = allX.length >= 2 ? pearsonCorrelation(rankArray(allY), rankArray(allX)) : null;
    const rNoNeg1 = pearsonCorrelation(noNeg1Y, noNeg1X);
    const rhoNoNeg1 =
      noNeg1X.length >= 2 ? pearsonCorrelation(rankArray(noNeg1Y), rankArray(noNeg1X)) : null;
    const fgR = pearsonCorrelation(bySourcePips.FinnGen.y, bySourcePips.FinnGen.x);
    const fgRho =
      bySourcePips.FinnGen.x.length >= 2
        ? pearsonCorrelation(rankArray(bySourcePips.FinnGen.y), rankArray(bySourcePips.FinnGen.x))
        : null;
    const bbjR = pearsonCorrelation(bySourcePips.BBJ.y, bySourcePips.BBJ.x);
    const bbjRho =
      bySourcePips.BBJ.x.length >= 2
        ? pearsonCorrelation(rankArray(bySourcePips.BBJ.y), rankArray(bySourcePips.BBJ.x))
        : null;
    const bbjRNoNeg1 = pearsonCorrelation(bySourcePips.BBJ.noNeg1Y, bySourcePips.BBJ.noNeg1X);

    const sens = tp + fn > 0 ? (tp / (tp + fn)) * 100 : null;
    const spec = tn + fp > 0 ? (tn / (tn + fp)) * 100 : null;
    const ppv = tp + fp > 0 ? (tp / (tp + fp)) * 100 : null;
    const npv = tn + fn > 0 ? (tn / (tn + fn)) * 100 : null;

    return {
      recordCount: records.length,
      ldUncheckedCount: ldUncheckedInStratum,
      coveredWindows: tp + fp + fn + tn,
      matchedPairs: allX.length,
      pearsonR: roundOrNull(rAll, 4),
      spearmanRho: roundOrNull(rhoAll, 4),
      matchedPairsNoNeg1: noNeg1X.length,
      pearsonRNoNeg1: roundOrNull(rNoNeg1, 4),
      spearmanRhoNoNeg1: roundOrNull(rhoNoNeg1, 4),
      bySourceCorrelation: {
        FinnGen: {
          matchedPairs: bySourcePips.FinnGen.x.length,
          pearsonR: roundOrNull(fgR, 4),
          spearmanRho: roundOrNull(fgRho, 4),
        },
        BBJ: {
          matchedPairs: bySourcePips.BBJ.x.length,
          pearsonR: roundOrNull(bbjR, 4),
          spearmanRho: roundOrNull(bbjRho, 4),
          matchedPairsNoNeg1: bySourcePips.BBJ.noNeg1X.length,
          pearsonRNoNeg1: roundOrNull(bbjRNoNeg1, 4),
        },
      },
      bbjRankingStrengthSource: {
        marginalZMatchedCsCount: bbjMarginalMatchedCs,
        pipFallbackCsCount: bbjPipFallbackCs,
      },
      containmentAllGe09: { cs1: `${cs1All90[0]}/${cs1All90[1]}`, csGt1: `${csGt1All90[0]}/${csGt1All90[1]}` },
      containmentTopGe09: { cs1: `${cs1Top90[0]}/${cs1Top90[1]}`, csGt1: `${csGt1Top90[0]}/${csGt1Top90[1]}` },
      containmentTopGe05: { cs1: `${cs1Top50[0]}/${cs1Top50[1]}`, csGt1: `${csGt1Top50[0]}/${csGt1Top50[1]}` },
      primaryDefinitions,
      multiSignal: {
        tp,
        fp,
        fn,
        tn,
        sensitivityPct: roundOrNull(sens, 1),
        sensitivityWilsonCi95Pct: wilsonCi95(tp, tp + fn),
        specificityPct: roundOrNull(spec, 1),
        specificityWilsonCi95Pct: wilsonCi95(tn, tn + fp),
        ppvPct: roundOrNull(ppv, 1),
        ppvWilsonCi95Pct: wilsonCi95(tp, tp + fp),
        npvPct: roundOrNull(npv, 1),
        npvWilsonCi95Pct: wilsonCi95(tn, tn + fn),
        balancedAccuracyPct: sens !== null && spec !== null ? roundOrNull((sens + spec) / 2, 1) : null,
      },
    };
  };

  const isLdUnchecked = (r) => {
    const flags = (r.coloc ?? r).flags ?? [];
    return Array.isArray(flags) && flags.includes("LD_UNAVAILABLE_MULTI_SIGNAL_UNCHECKED");
  };
  const isMultiFlagged = (r) => {
    const flags = (r.coloc ?? r).flags ?? [];
    return Array.isArray(flags) && flags.includes("MULTI_SIGNAL_WARNING");
  };

  const h4Loci = colocLoci.filter((r) => {
    const c = r.coloc ?? r;
    return c.status === "ok" && (c.posteriors?.ppH4 ?? 0) >= 0.8;
  });
  const ldCheckedH4 = h4Loci.filter((r) => !isLdUnchecked(r));
  const ldUncheckedH4Ids = h4Loci.filter(isLdUnchecked).map((r) => r.locusId ?? r.loc?.locusId ?? null);
  const multiSignalUnflaggedLdCheckedLoci = ldCheckedH4.filter((r) => !isMultiFlagged(r));
  const multiSignalFlaggedLdCheckedLoci = ldCheckedH4.filter(isMultiFlagged);
  const passingLoci = colocLoci.filter((r) => (r.coloc ?? r).status === "ok");
  const ldCheckedAll = colocLoci.filter((r) => !isLdUnchecked(r));

  // ── 3. Non-Circular SuSiE Validation: H1_H2_NULL_COVERAGE_EXEMPT + Condition (3) Vetoes ──
  const nullExemption = {
    totalExemptWindows: 0,
    dualSusieFileExemptWindows: 0,
    dualSusieCohort1CsAndCohort2ZeroCs: 0,
    dualSusieCohort1CsAndCohort2ZeroCsPct: null,
    dualSusieExemptPattern: {
      c1Cs_c2Zero: 0,
      c1Cs_c2CsOverlap: 0,
      c1Cs_c2CsDisjoint: 0,
      c1Zero_c2Zero: 0,
      c1Zero_c2Cs: 0,
    },
    rescuedH1Total: 0,
    dualSusieRescuedH1: 0,
    dualSusieRescuedH1_c1Cs_c2Zero: 0,
    dualSusieRescuedH1_c1Cs_c2ZeroPct: null,
    dualSusieExemptExceptions: [],
    condition3Vetoes: {
      telemetryAvailableWindows: 0,
      anyCohortVetoCount: 0,
      decisiveVetoCount: 0,
      vetoOnPpH4Count: 0,
      vetoOnPpH3Count: 0,
      vetoedLoci: [],
      note: null,
    },
  };

  // ── 4. Non-Circular SuSiE Validation: coverage_gate_failed Breakdown ──
  const makeCovBucket = () => ({
    totalWindows: 0,
    dualSusieFileWindows: 0,
    sharp: {
      total: 0,
      dualCsOverlapping: 0,
      dualCsDisjoint: 0,
      singleCohortCsOnly: 0,
      zeroCohortCs: 0,
    },
    diffuse: {
      total: 0,
      dualCsOverlapping: 0,
      dualCsDisjoint: 0,
      singleCohortCsOnly: 0,
      zeroCohortCs: 0,
    },
    allDualSusie: {
      dualCsOverlapping: 0,
      dualCsDisjoint: 0,
      singleCohortCsOnly: 0,
      zeroCohortCs: 0,
    },
    conservativeAbstentionCount: 0,
    trueFalseCallPreventedCount: 0,
    notablePreventedFalseCalls: [],
  });

  const covBreakdown = {
    ungatedH4: makeCovBucket(),
    ungatedH3: makeCovBucket(),
    combinedH4OrH3: makeCovBucket(),
  };

  const recordCovCase = (bucket, kind, isSharp, susieClass, detail) => {
    bucket.dualSusieFileWindows += 1;
    const sub = isSharp ? bucket.sharp : bucket.diffuse;
    sub.total += 1;
    sub[susieClass] += 1;
    bucket.allDualSusie[susieClass] += 1;

    const isPreventedFalseCall =
      (kind === "h4" && (susieClass === "dualCsDisjoint" || susieClass === "singleCohortCsOnly" || susieClass === "zeroCohortCs")) ||
      (kind === "h3" && (susieClass === "dualCsOverlapping" || susieClass === "singleCohortCsOnly" || susieClass === "zeroCohortCs"));
    const isConservativeAbstention =
      (kind === "h4" && susieClass === "dualCsOverlapping") ||
      (kind === "h3" && susieClass === "dualCsDisjoint");

    if (isPreventedFalseCall) {
      bucket.trueFalseCallPreventedCount += 1;
      bucket.notablePreventedFalseCalls.push({
        ...detail,
        ungatedKind: kind,
        sharpness: isSharp ? "sharp" : "diffuse",
        susieClass,
      });
    } else if (isConservativeAbstention) {
      bucket.conservativeAbstentionCount += 1;
    }
  };

  for (const rawLocus of colocLoci) {
    const meta = extractRecordMeta(rawLocus);
    const c = meta.colocBlock;
    if (!c || !meta.winChrom || meta.winStart === null || meta.winEnd === null) continue;

    const cs1Susie = getCohortSusieCsEntries(meta.discoveryDataset, meta.discoveryTrait, meta.winChrom, meta.winStart, meta.winEnd);
    const cs2Susie = getCohortSusieCsEntries(meta.targetDataset, meta.targetTrait, meta.winChrom, meta.winStart, meta.winEnd);
    const isDualSusie = cs1Susie !== null && cs2Susie !== null;

    // Null exemption validation
    if (meta.flags.includes("H1_H2_NULL_COVERAGE_EXEMPT")) {
      nullExemption.totalExemptWindows += 1;
      const isRescuedH1 = c.status === "ok" && (c.posteriors?.ppH1 ?? 0) >= 0.8;
      if (isRescuedH1) nullExemption.rescuedH1Total += 1;
      if (isDualSusie) {
        nullExemption.dualSusieFileExemptWindows += 1;
        if (isRescuedH1) nullExemption.dualSusieRescuedH1 += 1;
        const has1 = cs1Susie.length > 0;
        const has2 = cs2Susie.length > 0;
        if (has1 && !has2) {
          nullExemption.dualSusieCohort1CsAndCohort2ZeroCs += 1;
          nullExemption.dualSusieExemptPattern.c1Cs_c2Zero += 1;
          if (isRescuedH1) nullExemption.dualSusieRescuedH1_c1Cs_c2Zero += 1;
        } else {
          if (has1 && has2) {
            if (setsOverlap(cs1Susie, cs2Susie)) nullExemption.dualSusieExemptPattern.c1Cs_c2CsOverlap += 1;
            else nullExemption.dualSusieExemptPattern.c1Cs_c2CsDisjoint += 1;
          } else if (!has1 && has2) {
            nullExemption.dualSusieExemptPattern.c1Zero_c2Cs += 1;
          } else {
            nullExemption.dualSusieExemptPattern.c1Zero_c2Zero += 1;
          }
          nullExemption.dualSusieExemptExceptions.push({
            locusId: meta.locusId,
            gene: meta.gene,
            discoveryTrait: meta.discoveryTrait,
            targetTrait: meta.targetTrait,
            ppH1: roundOrNull(c.posteriors?.ppH1, 4),
            c1SusieSnps: cs1Susie.length,
            c2SusieSnps: cs2Susie.length,
          });
        }
      }
    }

    // Condition (3) veto check: flatnessPosterior < 0.25 && maxDroppedMlogp < 5.0 && (ppH4 >= 0.80 || ppH3 >= 0.80)
    const c1CsObj = c.cohort1Cs && typeof c.cohort1Cs === "object" ? c.cohort1Cs : null;
    const c2CsObj = c.cohort2Cs && typeof c.cohort2Cs === "object" ? c.cohort2Cs : null;
    const hasFlatnessTelemetry =
      c1CsObj &&
      c2CsObj &&
      typeof c1CsObj.flatnessPosterior === "number" &&
      typeof c1CsObj.maxDroppedMlogp === "number" &&
      typeof c2CsObj.flatnessPosterior === "number" &&
      typeof c2CsObj.maxDroppedMlogp === "number";
    if (hasFlatnessTelemetry) {
      nullExemption.condition3Vetoes.telemetryAvailableWindows += 1;
      const ppH4 = c.posteriors?.ppH4 ?? 0;
      const ppH3 = c.posteriors?.ppH3 ?? 0;
      const claimsH4OrH3 = ppH4 >= 0.8 || ppH3 >= 0.8;
      if (claimsH4OrH3) {
        const c1Below =
          typeof c1CsObj.retainedFraction === "number"
            ? c1CsObj.retainedFraction < DEFAULT_MIN_CS_COVERAGE - 1e-12
            : false;
        const c2Below =
          typeof c2CsObj.retainedFraction === "number"
            ? c2CsObj.retainedFraction < DEFAULT_MIN_CS_COVERAGE - 1e-12
            : false;
        const c1Qual =
          c1Below &&
          c1CsObj.flatnessPosterior < NULL_FLATNESS_MAX_PP &&
          c1CsObj.maxDroppedMlogp < NULL_MAX_DROPPED_MLOGP;
        const c2Qual =
          c2Below &&
          c2CsObj.flatnessPosterior < NULL_FLATNESS_MAX_PP &&
          c2CsObj.maxDroppedMlogp < NULL_MAX_DROPPED_MLOGP;
        if (c1Qual || c2Qual) {
          nullExemption.condition3Vetoes.anyCohortVetoCount += 1;
          const decisive = (!c1Below || c1Qual) && (!c2Below || c2Qual);
          if (decisive) nullExemption.condition3Vetoes.decisiveVetoCount += 1;
          if (ppH4 >= 0.8) nullExemption.condition3Vetoes.vetoOnPpH4Count += 1;
          if (ppH3 >= 0.8) nullExemption.condition3Vetoes.vetoOnPpH3Count += 1;
          nullExemption.condition3Vetoes.vetoedLoci.push({
            locusId: meta.locusId,
            gene: meta.gene,
            discoveryTrait: meta.discoveryTrait,
            targetTrait: meta.targetTrait,
            decisive,
            ppH4: roundOrNull(ppH4, 4),
            ppH3: roundOrNull(ppH3, 4),
            cohort1Flatness: roundOrNull(c1CsObj.flatnessPosterior, 4),
            cohort1MaxDroppedMlogp: roundOrNull(c1CsObj.maxDroppedMlogp, 3),
            cohort1Retained: roundOrNull(c1CsObj.retainedFraction, 4),
            cohort2Flatness: roundOrNull(c2CsObj.flatnessPosterior, 4),
            cohort2MaxDroppedMlogp: roundOrNull(c2CsObj.maxDroppedMlogp, 3),
            cohort2Retained: roundOrNull(c2CsObj.retainedFraction, 4),
          });
        }
      }
    }

    // coverage_gate_failed breakdown for ungated PP_H4 >= 0.80 or PP_H3 >= 0.80
    if (c.status === "coverage_gate_failed") {
      const ppH4 = c.posteriors?.ppH4 ?? 0;
      const ppH3 = c.posteriors?.ppH3 ?? 0;
      const isH4 = ppH4 >= 0.8;
      const isH3 = ppH3 >= 0.8;
      if (isH4 || isH3) {
        const kind = isH4 ? "h4" : "h3";
        const targetBucket = isH4 ? covBreakdown.ungatedH4 : covBreakdown.ungatedH3;
        targetBucket.totalWindows += 1;
        covBreakdown.combinedH4OrH3.totalWindows += 1;

        if (isDualSusie) {
          const c1Size = c.cohort1CsSize ?? c.cohort1Cs?.csSize ?? Number.POSITIVE_INFINITY;
          const c2Size = c.cohort2CsSize ?? c.cohort2Cs?.csSize ?? Number.POSITIVE_INFINITY;
          const isSharp = c1Size <= 100 && c2Size <= 100;
          let susieClass;
          if (cs1Susie.length > 0 && cs2Susie.length > 0) {
            susieClass = setsOverlap(cs1Susie, cs2Susie) ? "dualCsOverlapping" : "dualCsDisjoint";
          } else if (cs1Susie.length > 0 || cs2Susie.length > 0) {
            susieClass = "singleCohortCsOnly";
          } else {
            susieClass = "zeroCohortCs";
          }
          const c1Ret = typeof c1CsObj?.retainedFraction === "number" ? c1CsObj.retainedFraction : null;
          const c2Ret = typeof c2CsObj?.retainedFraction === "number" ? c2CsObj.retainedFraction : null;
          const c1Eff = c1CsObj?.nullCohortCoverageExempt ? 1.0 : (c1Ret ?? 1.0);
          const c2Eff = c2CsObj?.nullCohortCoverageExempt ? 1.0 : (c2Ret ?? 1.0);
          const minEffRet = roundOrNull(Math.min(c1Eff, c2Eff), 4);
          const detail = {
            locusId: meta.locusId,
            gene: meta.gene,
            discoveryDataset: meta.discoveryDataset,
            discoveryTrait: meta.discoveryTrait,
            targetDataset: meta.targetDataset,
            targetTrait: meta.targetTrait,
            ungatedPpH4: roundOrNull(ppH4, 4),
            ungatedPpH3: roundOrNull(ppH3, 4),
            cohort1CsSize: Number.isFinite(c1Size) ? c1Size : null,
            cohort2CsSize: Number.isFinite(c2Size) ? c2Size : null,
            cohort1RetainedFraction: roundOrNull(c1Ret, 4),
            cohort2RetainedFraction: roundOrNull(c2Ret, 4),
            minEffectiveRetainedFraction: minEffRet,
            c1SusieSnps: cs1Susie.length,
            c2SusieSnps: cs2Susie.length,
          };
          recordCovCase(targetBucket, kind, isSharp, susieClass, detail);
          recordCovCase(covBreakdown.combinedH4OrH3, kind, isSharp, susieClass, detail);
        }
      }
    }
  }

  for (const bucket of [covBreakdown.ungatedH4, covBreakdown.ungatedH3, covBreakdown.combinedH4OrH3]) {
    const caughtByThreshold = {};
    for (const th of [0.50, 0.60, 0.70, 0.80]) {
      const caught = bucket.notablePreventedFalseCalls.filter(
        (item) => typeof item.minEffectiveRetainedFraction === "number" && item.minEffectiveRetainedFraction < th - 1e-12,
      ).length;
      caughtByThreshold[th.toFixed(2)] = formatRatioBucket(caught, bucket.trueFalseCallPreventedCount);
    }
    bucket.susieDiscordantCaughtByThreshold = caughtByThreshold;
    bucket.susieDiscordantLeakedAt060 = bucket.notablePreventedFalseCalls.filter(
      (item) =>
        typeof item.minEffectiveRetainedFraction === "number" &&
        item.minEffectiveRetainedFraction >= 0.60 - 1e-12 &&
        item.minEffectiveRetainedFraction < 0.80 - 1e-12,
    );
    bucket.susieDiscordantWilsonCi95Pct = wilsonCi95(bucket.trueFalseCallPreventedCount, bucket.dualSusieFileWindows);
  }

  if (nullExemption.dualSusieFileExemptWindows > 0) {
    nullExemption.dualSusieCohort1CsAndCohort2ZeroCsPct = Number(
      ((nullExemption.dualSusieCohort1CsAndCohort2ZeroCs / nullExemption.dualSusieFileExemptWindows) * 100).toFixed(2),
    );
    nullExemption.dualSusieExemptWilsonCi95Pct = wilsonCi95(
      nullExemption.dualSusieCohort1CsAndCohort2ZeroCs,
      nullExemption.dualSusieFileExemptWindows,
    );
  }
  if (nullExemption.dualSusieRescuedH1 > 0) {
    nullExemption.dualSusieRescuedH1_c1Cs_c2ZeroPct = Number(
      ((nullExemption.dualSusieRescuedH1_c1Cs_c2Zero / nullExemption.dualSusieRescuedH1) * 100).toFixed(2),
    );
    nullExemption.dualSusieRescuedH1WilsonCi95Pct = wilsonCi95(
      nullExemption.dualSusieRescuedH1_c1Cs_c2Zero,
      nullExemption.dualSusieRescuedH1,
    );
  }
  if (nullExemption.condition3Vetoes.telemetryAvailableWindows === 0) {
    nullExemption.condition3Vetoes.note =
      "Legacy audit-records.ndjson omits cohort1Cs/cohort2Cs flatnessPosterior & maxDroppedMlogp; rerun on Phase 2 audit-records.ndjson for exact Condition (3) veto count.";
  }

  // ── 5. Wallace p12 Prior-Sensitivity Curve & Stratified SuSiE Calibration ──
  const sweepCurve = WALLACE_SWEEP_DESC.map((p12) => {
    let okPpH4Ge080 = 0;
    let okPpH4Ge050 = 0;
    let ldCheckedOkPpH4Ge080 = 0;
    let ldCheckedOkPpH4Ge050 = 0;
    for (const r of passingLoci) {
      const c = r.coloc ?? r;
      const h4 = reweightPpH4AtP12(c, p12);
      if (h4 === null) continue;
      if (h4 >= 0.8) {
        okPpH4Ge080 += 1;
        if (!isLdUnchecked(r)) ldCheckedOkPpH4Ge080 += 1;
      }
      if (h4 >= 0.5) {
        okPpH4Ge050 += 1;
        if (!isLdUnchecked(r)) ldCheckedOkPpH4Ge050 += 1;
      }
    }
    return {
      p12,
      okTotal: passingLoci.length,
      ppH4Ge080: okPpH4Ge080,
      ppH4Ge050: okPpH4Ge050,
      ldCheckedPpH4Ge080: ldCheckedOkPpH4Ge080,
      ldCheckedPpH4Ge050: ldCheckedOkPpH4Ge050,
    };
  });

  const priorRobustTrueAll = h4Loci.filter((r) => isPriorRobustH4Record(r.coloc ?? r));
  const priorRobustFalseAll = h4Loci.filter((r) => !isPriorRobustH4Record(r.coloc ?? r));
  const priorRobustTrueLdChecked = ldCheckedH4.filter((r) => isPriorRobustH4Record(r.coloc ?? r));
  const priorRobustFalseLdChecked = ldCheckedH4.filter((r) => !isPriorRobustH4Record(r.coloc ?? r));

  const priorSensitivityStratified = {
    wallaceSweep: sweepCurve,
    allColocalized: {
      priorRobustTrueCount: priorRobustTrueAll.length,
      priorRobustFalseCount: priorRobustFalseAll.length,
      priorRobustTrue: evalStratum(priorRobustTrueAll),
      priorRobustFalse: evalStratum(priorRobustFalseAll),
    },
    ldCheckedColocalized: {
      priorRobustTrueCount: priorRobustTrueLdChecked.length,
      priorRobustFalseCount: priorRobustFalseLdChecked.length,
      priorRobustTrue: evalStratum(priorRobustTrueLdChecked),
      priorRobustFalse: evalStratum(priorRobustFalseLdChecked),
    },
  };

  const allColocalizedEval = evalStratum(h4Loci);
  const ldCheckedColocalizedEval = evalStratum(ldCheckedH4);
  const multiSignalUnflaggedLdCheckedEval = evalStratum(multiSignalUnflaggedLdCheckedLoci);
  const multiSignalFlaggedLdCheckedEval = evalStratum(multiSignalFlaggedLdCheckedLoci);
  const allSusieCoveredLdCheckedEval = evalStratum(ldCheckedAll);
  const allSusieCoveredAllEval = evalStratum(colocLoci);

  return {
    lociEvaluated,
    matchedPipPairs: phemeshPips.length,
    unscopedFallbackBlocked,
    medianJointCsSize: median(jointCsSizes),
    medianMinSingleCsSize: median(singleCsSizes),
    medianNarrowingRatio: median(narrowingRatios),
    pipPearsonR: roundOrNull(pearsonR, 4),
    pipSpearmanRho: roundOrNull(spearmanRho, 4),
    containmentPipGe05:
      highConfSusieTotal > 0
        ? {
            captured: highConfSusieCaptured,
            total: highConfSusieTotal,
            ratePct: Number(((highConfSusieCaptured / highConfSusieTotal) * 100).toFixed(2)),
          }
        : null,
    containmentPipGe09:
      veryHighConfSusieTotal > 0
        ? {
            captured: veryHighConfSusieCaptured,
            total: veryHighConfSusieTotal,
            ratePct: Number(((veryHighConfSusieCaptured / veryHighConfSusieTotal) * 100).toFixed(2)),
          }
        : null,
    metadata: {
      finngenCredSummaryRowsLoaded: finngenCredSummaries.length,
      colocInputsMarginalLociLoaded: marginalMap?.lociLoaded ?? 0,
      ldUncheckedH4Count: ldUncheckedH4Ids.length,
      ldUncheckedH4LocusIds: ldUncheckedH4Ids,
    },
    stratified: {
      // Explicit LD-checked & all strata (Reviewer Check #2: exclude LD_UNAVAILABLE_MULTI_SIGNAL_UNCHECKED from screened stratum)
      ldCheckedColocalized: ldCheckedColocalizedEval,
      multiSignalUnflaggedLdChecked: multiSignalUnflaggedLdCheckedEval,
      multiSignalFlaggedLdChecked: multiSignalFlaggedLdCheckedEval,
      allColocalized: allColocalizedEval,
      allSusieCovered: {
        ldChecked: allSusieCoveredLdCheckedEval,
        all: allSusieCoveredAllEval,
        ldUncheckedCount: colocLoci.filter(isLdUnchecked).length,
      },
      // Backward-compatible keys
      colocalisedH4: allColocalizedEval,
      colocalisedH4SingleSignal: multiSignalUnflaggedLdCheckedEval,
      gatePassing: evalStratum(passingLoci),
      allWindows: allSusieCoveredAllEval,
    },
    nullExemptionSusieValidation: nullExemption,
    coverageGatedSusieBreakdown: covBreakdown,
    priorSensitivityStratified,
  };
}

function fmtBucket(b) {
  if (!b) return "n/a";
  return b.ratePct !== null ? `${b.ratio} (${b.ratePct.toFixed(1)}%)` : b.ratio;
}

function fmtPctVal(v) {
  return typeof v === "number" && Number.isFinite(v) ? `${v}%` : "n/a";
}

export function formatCalibrationMarkdown(report, meta = {}) {
  const lines = [
    "# PheMesh Joint SNP.PP_H4 vs In-Sample SuSiE Calibration Report",
    "",
    `- **Generated:** ${meta.generatedAt ?? new Date().toISOString()}`,
    `- **Loci evaluated:** ${report.lociEvaluated}`,
    `- **Matched SNP PIP pairs:** ${report.matchedPipPairs}`,
    `- **FinnGen cred.summary rows loaded:** ${report.metadata?.finngenCredSummaryRowsLoaded ?? 0}`,
    `- **Coloc-inputs marginal Z loci loaded:** ${report.metadata?.colocInputsMarginalLociLoaded ?? 0}`,
    "",
    "| Calibration Metric | Value |",
    "| --- | ---: |",
    `| Median single-cohort 95% CS size | ${report.medianMinSingleCsSize ?? "n/a"} |`,
    `| Median joint EUR–EAS SNP.PP_H4 95% CS size | ${report.medianJointCsSize ?? "n/a"} |`,
    `| Median credible-set narrowing ratio | ${report.medianNarrowingRatio !== null ? `${report.medianNarrowingRatio.toFixed(2)}×` : "n/a"} |`,
    `| PIP Pearson r (SNP.PP_H4 vs SuSiE PIP) | ${report.pipPearsonR ?? "n/a"} |`,
    `| PIP Spearman ρ (SNP.PP_H4 vs SuSiE PIP) | ${report.pipSpearmanRho ?? "n/a"} |`,
    `| Empirical containment (SuSiE PIP ≥ 0.50) | ${report.containmentPipGe05 ? `${report.containmentPipGe05.captured}/${report.containmentPipGe05.total} (${report.containmentPipGe05.ratePct.toFixed(1)}%)` : "n/a"} |`,
    `| Empirical containment (SuSiE PIP ≥ 0.90) | ${report.containmentPipGe09 ? `${report.containmentPipGe09.captured}/${report.containmentPipGe09.total} (${report.containmentPipGe09.ratePct.toFixed(1)}%)` : "n/a"} |`,
  ];

  const ldH4 = report.stratified?.ldCheckedColocalized;
  const unflaggedLdH4 = report.stratified?.multiSignalUnflaggedLdChecked;
  const allH4 = report.stratified?.allColocalized ?? report.stratified?.colocalisedH4;
  const allCov = report.stratified?.allSusieCovered;

  if (allH4) {
    lines.push(
      "",
      "## Stratified PP_H4 >= 0.80 & Multi-Signal Triage (LD-Checked vs All)",
      "",
      `- **LD-unchecked PP_H4 >= 0.80 loci excluded from LD-checked strata:** ${report.metadata?.ldUncheckedH4Count ?? 0}${report.metadata?.ldUncheckedH4LocusIds?.length ? ` (${report.metadata.ldUncheckedH4LocusIds.join(", ")})` : ""}`,
      "",
      "| Stratum | Covered | Combined (n / r / ρ) | FinnGen (n / r / ρ) | BBJ (n / r / ρ) | TP / FP / FN / TN | Sens | Spec | PPV | NPV | BalAcc |",
      "| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: |",
    );
    const strataRows = [
      ["ldCheckedColocalized (PP_H4>=0.80, LD checked)", ldH4],
      ["multiSignalUnflaggedLdChecked (no MULTI_SIGNAL_WARNING, LD checked)", unflaggedLdH4],
      ["allColocalized (PP_H4>=0.80, all incl. LD-unchecked)", allH4],
      ["allSusieCovered.ldChecked", allCov?.ldChecked],
      ["allSusieCovered.all", allCov?.all],
    ];
    for (const [label, st] of strataRows) {
      if (!st) continue;
      const m = st.multiSignal;
      const fg = st.bySourceCorrelation?.FinnGen;
      const bbj = st.bySourceCorrelation?.BBJ;
      lines.push(
        `| ${label} | ${st.coveredWindows} | ${st.matchedPairs} / ${st.pearsonR ?? "n/a"} / ${st.spearmanRho ?? "n/a"} | ${fg ? `${fg.matchedPairs} / ${fg.pearsonR ?? "n/a"} / ${fg.spearmanRho ?? "n/a"}` : "n/a"} | ${bbj ? `${bbj.matchedPairs} / ${bbj.pearsonR ?? "n/a"} / ${bbj.spearmanRho ?? "n/a"}` : "n/a"} | ${m.tp}/${m.fp}/${m.fn}/${m.tn} | ${fmtPctVal(m.sensitivityPct)} | ${fmtPctVal(m.specificityPct)} | ${fmtPctVal(m.ppvPct)} | ${fmtPctVal(m.npvPct)} | ${fmtPctVal(m.balancedAccuracyPct)} |`,
      );
    }

    if ((report.metadata?.colocInputsMarginalLociLoaded ?? 0) === 0 && (ldH4?.bbjRankingStrengthSource?.pipFallbackCsCount ?? 0) > 0) {
      lines.push(
        "",
        "> Note: `coloc-inputs-500.ndjson.gz` was not present; BBJ primary-CS ranking in `primaryByStrength` and `primaryByWindowMinP` used `max(pip)` fallback. Supply `--inputs coloc-inputs-500.ndjson.gz` for exact BBJ window marginal `max(|Z|)` / `min(p)` ranking.",
      );
    }

    // Three primary-CS definitions side-by-side (on ldCheckedColocalized and allColocalized)
    for (const [stratumTitle, st] of [
      ["ldCheckedColocalized (PP_H4 >= 0.80, LD-Checked)", ldH4],
      ["allColocalized (PP_H4 >= 0.80, All)", allH4],
      ["multiSignalUnflaggedLdChecked (PP_H4 >= 0.80, LD-Checked, Unflagged)", unflaggedLdH4],
    ]) {
      if (!st?.primaryDefinitions) continue;
      lines.push(
        "",
        `### Primary vs Secondary CS Containment — ${stratumTitle}`,
        "",
        "| Definition | View | Primary PIP≥0.90 | Secondary PIP≥0.90 | Primary PIP≥0.50 | Secondary PIP≥0.50 | Dup Removed (PIP≥0.90 / ≥0.50 / All) |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: |",
      );
      for (const [defKey, defLabel] of [
        ["primaryByStrength", "primaryByStrength (RECOMMENDED)"],
        ["primaryByWindowMinP", "primaryByWindowMinP"],
        ["primaryByRawCs1", "primaryByRawCs1 (legacy cs=1)"],
      ]) {
        const d = st.primaryDefinitions[defKey];
        if (!d) continue;
        const allW = d.allWindowRows;
        const dedup = d.deduplicatedUniqueSourceTraitVariant;
        const dup = dedup.duplicates;
        lines.push(
          `| ${defLabel} | All-window rows | ${fmtBucket(allW.pipGe09.primary)} | ${fmtBucket(allW.pipGe09.secondary)} | ${fmtBucket(allW.pipGe05.primary)} | ${fmtBucket(allW.pipGe05.secondary)} | — |`,
        );
        lines.push(
          `| ${defLabel} | Unique (source,trait,variant) | ${fmtBucket(dedup.pipGe09.primary)} | ${fmtBucket(dedup.pipGe09.secondary)} | ${fmtBucket(dedup.pipGe05.primary)} | ${fmtBucket(dedup.pipGe05.secondary)} | ${dup.pipGe09DuplicatesRemoved} / ${dup.pipGe05DuplicatesRemoved} / ${dup.duplicateRowsRemoved} (${dup.bidirectionalEurEasDuplicateKeys} bidir EUR/EAS) |`,
        );
      }
    }
  }

  // Non-circular SuSiE validation sections
  const ne = report.nullExemptionSusieValidation;
  if (ne) {
    lines.push(
      "",
      "## Non-Circular SuSiE Validation: H1_H2_NULL_COVERAGE_EXEMPT & Condition (3) Vetoes",
      "",
      "| Metric | Value |",
      "| --- | ---: |",
      `| Total H1_H2_NULL_COVERAGE_EXEMPT windows | ${ne.totalExemptWindows} |`,
      `| Dual-SuSiE-file exempted windows | ${ne.dualSusieFileExemptWindows} |`,
      `| Dual-file exempted with Cohort 1 SuSiE CS >= 1 & Cohort 2 ZERO CSs | ${ne.dualSusieCohort1CsAndCohort2ZeroCs}/${ne.dualSusieFileExemptWindows} (${ne.dualSusieCohort1CsAndCohort2ZeroCsPct ?? "n/a"}%) |`,
      `| Rescued PP_H1 >= 0.80 calls (all / dual-SuSiE-file) | ${ne.rescuedH1Total} / ${ne.dualSusieRescuedH1} |`,
      `| Dual-file rescued PP_H1 >= 0.80 with C1 CS >= 1 & C2 ZERO CSs | ${ne.dualSusieRescuedH1_c1Cs_c2Zero}/${ne.dualSusieRescuedH1} (${ne.dualSusieRescuedH1_c1Cs_c2ZeroPct ?? "n/a"}%) |`,
      `| Condition (3) vetoes (any cohort / decisive; telemetry windows) | ${ne.condition3Vetoes.anyCohortVetoCount} / ${ne.condition3Vetoes.decisiveVetoCount} (n=${ne.condition3Vetoes.telemetryAvailableWindows}) |`,
    );
    if (ne.condition3Vetoes.note) {
      lines.push("", `> Note: ${ne.condition3Vetoes.note}`);
    }
  }

  const cb = report.coverageGatedSusieBreakdown;
  if (cb) {
    lines.push(
      "",
      "## Non-Circular SuSiE Validation: coverage_gate_failed Ungated PP_H4 / PP_H3 Breakdown",
      "",
      "| Ungated Verdict | Total | Dual-SuSiE | Sharp Overlap | Sharp Disjoint | Sharp Single-CS | Diffuse Overlap | Diffuse Disjoint | Diffuse Single-CS | Conservative Abstention | True False-Call Prevented |",
      "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    );
    for (const [label, b] of [
      ["Ungated PP_H4 >= 0.80", cb.ungatedH4],
      ["Ungated PP_H3 >= 0.80", cb.ungatedH3],
      ["Combined PP_H4 or PP_H3 >= 0.80", cb.combinedH4OrH3],
    ]) {
      lines.push(
        `| ${label} | ${b.totalWindows} | ${b.dualSusieFileWindows} | ${b.sharp.dualCsOverlapping} | ${b.sharp.dualCsDisjoint} | ${b.sharp.singleCohortCsOnly} | ${b.diffuse.dualCsOverlapping} | ${b.diffuse.dualCsDisjoint} | ${b.diffuse.singleCohortCsOnly} | ${b.conservativeAbstentionCount} | ${b.trueFalseCallPreventedCount} |`,
      );
    }
  }

  const ps = report.priorSensitivityStratified;
  if (ps) {
    lines.push(
      "",
      "## Wallace p12 Prior-Sensitivity Curve & Stratified SuSiE Calibration",
      "",
      "| p12 | ok Loci | PP_H4 >= 0.80 (All ok) | PP_H4 >= 0.50 (All ok) | PP_H4 >= 0.80 (LD-Checked) | PP_H4 >= 0.50 (LD-Checked) |",
      "| --- | ---: | ---: | ---: | ---: | ---: |",
    );
    for (const pt of ps.wallaceSweep) {
      lines.push(
        `| ${pt.p12.toExponential(0)} | ${pt.okTotal} | ${pt.ppH4Ge080} | ${pt.ppH4Ge050} | ${pt.ldCheckedPpH4Ge080} | ${pt.ldCheckedPpH4Ge050} |`,
      );
    }
    const rt = ps.ldCheckedColocalized?.priorRobustTrue;
    const rf = ps.ldCheckedColocalized?.priorRobustFalse;
    if (rt && rf) {
      lines.push(
        "",
        "| Prior-Robust Stratum (LD-Checked PP_H4 >= 0.80) | n | Primary PIP≥0.90 (Strength, Dedup) | Primary PIP≥0.50 (Strength, Dedup) | Pearson r | Multi-Signal Sens / Spec / NPV |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
        `| priorRobustH4 === true | ${rt.recordCount} | ${fmtBucket(rt.primaryDefinitions.primaryByStrength.deduplicatedUniqueSourceTraitVariant.pipGe09.primary)} | ${fmtBucket(rt.primaryDefinitions.primaryByStrength.deduplicatedUniqueSourceTraitVariant.pipGe05.primary)} | ${rt.pearsonR ?? "n/a"} | ${rt.multiSignal.sensitivityPct ?? "n/a"}% / ${rt.multiSignal.specificityPct ?? "n/a"}% / ${rt.multiSignal.npvPct ?? "n/a"}% |`,
        `| priorRobustH4 === false | ${rf.recordCount} | ${fmtBucket(rf.primaryDefinitions.primaryByStrength.deduplicatedUniqueSourceTraitVariant.pipGe09.primary)} | ${fmtBucket(rf.primaryDefinitions.primaryByStrength.deduplicatedUniqueSourceTraitVariant.pipGe05.primary)} | ${rf.pearsonR ?? "n/a"} | ${rf.multiSignal.sensitivityPct ?? "n/a"}% / ${rf.multiSignal.specificityPct ?? "n/a"}% / ${rf.multiSignal.npvPct ?? "n/a"}% |`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(
      "Usage:\n" +
        "  node scripts/calibrate-susie.mjs [--audit-dir <dir>] [--inputs <coloc-inputs-500.ndjson.gz>] [--out-dir <dir>]\n" +
        "  node scripts/calibrate-susie.mjs --coloc-results <ndjson/json> --finngen-cs <tsv/json> [--bbj-cs <tsv/json>] [--finngen-dir <dir>] [--out <md>] [--json-out <json>]\n" +
        "  node scripts/calibrate-susie.mjs --dry-run\n",
    );
    return;
  }

  if (args.includes("--dry-run")) {
    console.log(
      JSON.stringify(
        {
          mode: "dry-run",
          expectedInputs: ["--audit-dir", "--inputs", "--out-dir", "--coloc-results", "--finngen-cs", "--bbj-cs", "--finngen-dir"],
          metrics: [
            "medianMinSingleCsSize",
            "medianJointCsSize",
            "medianNarrowingRatio",
            "pipPearsonR",
            "pipSpearmanRho",
            "containmentPipGe05",
            "containmentPipGe09",
            "primaryDefinitions(primaryByStrength, primaryByWindowMinP, primaryByRawCs1)",
            "ldCheckedColocalized / multiSignalUnflaggedLdChecked / allColocalized / allSusieCovered",
            "nullExemptionSusieValidation",
            "coverageGatedSusieBreakdown",
            "priorSensitivityStratified",
          ],
        },
        null,
        2,
      ),
    );
    return;
  }

  const getArg = (flag) => {
    const idx = args.indexOf(flag);
    return idx !== -1 && args[idx + 1] ? path.resolve(args[idx + 1]) : null;
  };

  const explicitAuditDir = getArg("--audit-dir");
  const auditDir = explicitAuditDir ?? DEFAULT_AUDIT_DIR;
  const outDir = getArg("--out-dir") ?? (explicitAuditDir ? explicitAuditDir : null);
  const explicitColoc = getArg("--coloc-results");
  const explicitFinngen = getArg("--finngen-cs");
  const explicitBbj = getArg("--bbj-cs");
  const explicitOut = getArg("--out");
  const explicitJsonOut = getArg("--json-out");
  const explicitInputs = getArg("--inputs");
  const explicitFinngenDir = getArg("--finngen-dir");

  const useAuditDirDefaults = !explicitColoc && !explicitFinngen && !explicitBbj;
  const colocPath = explicitColoc ?? path.join(auditDir, "audit-records.ndjson");
  const finngenPath =
    explicitFinngen ??
    (useAuditDirDefaults || explicitAuditDir ? (fsSync.existsSync(DEFAULT_FINNGEN_SNP_TSV) ? DEFAULT_FINNGEN_SNP_TSV : null) : null);
  const bbjPath =
    explicitBbj ??
    (useAuditDirDefaults || explicitAuditDir ? (fsSync.existsSync(DEFAULT_BBJ_TSV) ? DEFAULT_BBJ_TSV : null) : null);

  if (!fsSync.existsSync(colocPath)) {
    throw new Error(`Audit/coloc results file not found: ${colocPath}`);
  }
  if (!finngenPath && !bbjPath) {
    throw new Error("Supply --audit-dir or --coloc-results with at least one of --finngen-cs or --bbj-cs.");
  }

  const finngenDir = explicitFinngenDir ?? (finngenPath ? path.dirname(finngenPath) : DEFAULT_FINNGEN_DIR);
  const defaultInputsPath = path.join(auditDir, "coloc-inputs-500.ndjson.gz");
  const inputsPath = explicitInputs ?? (fsSync.existsSync(defaultInputsPath) ? defaultInputsPath : null);

  const rawColoc = await fs.readFile(colocPath, "utf8");
  const colocLoci = colocPath.endsWith(".ndjson")
    ? rawColoc.split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l))
    : JSON.parse(rawColoc);

  const susieEntries = [];
  for (const [label, p] of [
    ["FinnGen", finngenPath],
    ["BBJ", bbjPath],
  ]) {
    if (!p) continue;
    const text = await fs.readFile(p, "utf8");
    const parsed = parseSusieCredibleSets(text, p.endsWith(".json") ? "json" : "tsv");
    for (const row of parsed) susieEntries.push({ ...row, source: label });
  }

  const { summaries: finngenCredSummaries } = await loadFinngenCredSummaries(finngenDir);
  const marginalStrengthByLocus = inputsPath ? await loadColocInputsMarginalMap(inputsPath) : null;

  const allowUnscoped = args.includes("--allow-unscoped");
  const report = evaluateSusieCalibration(colocLoci, susieEntries, {
    allowUnscoped,
    finngenCredSummaries,
    marginalStrengthByLocus,
  });
  const md = formatCalibrationMarkdown(report);

  const mdTargets = new Set();
  const jsonTargets = new Set();
  if (explicitOut) mdTargets.add(explicitOut);
  if (explicitJsonOut) jsonTargets.add(explicitJsonOut);
  if (outDir || (useAuditDirDefaults && !explicitOut && !explicitJsonOut)) {
    const dir = outDir ?? auditDir;
    mdTargets.add(path.join(dir, "susie-calibration-combined.md"));
    jsonTargets.add(path.join(dir, "susie-calibration-combined.json"));
  }

  for (const target of mdTargets) {
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, md, "utf8");
  }
  for (const target of jsonTargets) {
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }
  console.log(md);
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) await main();
