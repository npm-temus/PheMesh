import { sourceAf } from "@/lib/association-filters/frequency";
import { CHROM_ORDER, normalizeChrom } from "@/lib/constants";
import { parseDecodedVariantId } from "@/lib/variants";

/** The single analysis group of a PheWeb 1 study, which declares no strata. */
export const PUBLIC_COHORT = "study-cohort";

/** Normalized public PheWeb summaries. Missing values stay missing. */
export interface PublicAssociation {
  /** Exact supplied model/test name; missing upstream remains unspecified. */
  sourceTest?: string | null;
  /** PheWeb 2's analysis group, independently of the phenotype identity. */
  stratum?: string;
  stratification?: string;
  phenocode: string | null;
  label: string | null;
  category: string | null;
  chrom: string | null;
  pos: number | null;
  ref: string | null;
  alt: string | null;
  rsids: string | null;
  genes: string | null;
  pval: number | null;
  /** Optional raw −log10(p) preserved when upstream supplies it (prevents IEEE-754 underflow at pval = 0). */
  mlogp?: number | null;
  beta: number | null;
  se: number | null;
  consequence: string | null;
  numSignificantInPeak: number | null;
  lambdaHundred: number | null;
  oddsRatio: number | null;
  af: number | null;
  caseAf?: number | null;
  controlAf?: number | null;
  maf: number | null;
  samples: number | null;
  cases: number | null;
  controls: number | null;
  peaks: number | null;
  peak: boolean;
}

export interface PublicBin {
  chrom: string;
  pos: number;
  values: number[];
  extents: [number, number][];
}

export interface PublicManhattan {
  variants: PublicAssociation[];
  bins: PublicBin[];
}

export interface PublicQqStratum {
  mafRange: readonly [number, number];
  count: number;
  maxExpQval: number | null;
  /** Precomputed [expected −log10(p), observed −log10(p)] pairs supplied upstream. */
  points: ReadonlyArray<readonly [number, number]>;
}

export interface PublicQqCiPoint {
  x: number;
  yMin: number;
  yMax: number;
}

export interface PublicQqOverall {
  maxExpQval: number | null;
  /** Precomputed [expected −log10(p), observed −log10(p)] pairs for unstratified PheWeb 1 sources. */
  points: ReadonlyArray<readonly [number, number]>;
}

export type PublicQqStatus = "ready" | "not_found" | "unavailable" | "invalid";

export interface PublicQqSummary {
  count: number | null;
  lambda: number | null;
  gcLambda?: Readonly<Record<string, number>>;
  byMaf?: readonly PublicQqStratum[];
  overall?: PublicQqOverall;
  ci?: readonly PublicQqCiPoint[];
}

/** A supplied comma- or semicolon-separated label list (rsIDs, genes). */
export const publicLabels = (value: string | null): string[] =>
  value
    ?.split(/[,;]/)
    .map((part) => part.trim())
    .filter(Boolean) ?? [];

export class InvalidPublicData extends Error {
  readonly code = "SOURCE_INVALID";
  constructor() {
    super("The source returned an unsupported data format.");
  }
}

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new InvalidPublicData();
  return value as Record<string, unknown>;
}

export function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new InvalidPublicData();
  return value;
}

function text(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new InvalidPublicData();
  return value;
}

function numeric(
  value: unknown,
  min = -Infinity,
  max = Infinity,
): number | null {
  if (value === undefined || value === null || value === "") return null;
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < min ||
    value > max
  )
    throw new InvalidPublicData();
  return value;
}

const CHROMOSOMES = new Set<string>(CHROM_ORDER);
function chromosome(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" && typeof value !== "number")
    throw new InvalidPublicData();
  const chrom = normalizeChrom(String(value));
  if (!CHROMOSOMES.has(chrom)) throw new InvalidPublicData();
  return chrom;
}

function count(value: unknown): number | null {
  const n = numeric(value, 0);
  return n !== null && Number.isSafeInteger(n) ? n : null;
}

function publicFrequency(value: unknown): number | null {
  try { return sourceAf(value); }
  catch { throw new InvalidPublicData(); }
}
export function association(
  value: unknown,
  requirePhenotype = false,
): PublicAssociation {
  const row = record(value);
  const phenocode = text(row.phenocode);
  if (requirePhenotype && !phenocode) throw new InvalidPublicData();
  const pos = numeric(row.pos, 1);
  if (pos !== null && !Number.isSafeInteger(pos)) throw new InvalidPublicData();
  // SAIGE underflow can report sebeta = 0 alongside pval = 0. Validate non-negativity
  // so negative SEs still fail, but normalize 0 to null since a zero SE is not a valid estimate.
  const rawSe = numeric(row.sebeta, 0);
  const se = rawSe === 0 ? null : rawSe;
  const caseAf = publicFrequency(row.case_af);
  const controlAf = publicFrequency(row.control_af);
  const mlogp = numeric(row.mlogp ?? row.log_pvalue ?? row.neglog10_pval, 0);
  return {
    ...(row.test === undefined || row.test === null || row.test === "" ? {} : { sourceTest: text(row.test) }),
    phenocode,
    label: text(row.phenostring),
    category: text(row.category),
    chrom: chromosome(row.chrom),
    pos,
    ref: text(row.ref)?.toUpperCase() ?? null,
    alt: text(row.alt)?.toUpperCase() ?? null,
    rsids: text(row.rsids),
    genes: text(row.nearest_genes),
    pval: numeric(row.pval, 0, 1),
    ...(mlogp !== null ? { mlogp } : {}),
    beta: numeric(row.beta),
    se,
    consequence: text(row.consequence),
    numSignificantInPeak: numeric(row.num_significant_in_peak, 0),
    lambdaHundred: numeric(row.gc_lambda_hundred, 0),
    oddsRatio: numeric(row.or, 0),
    // MAF is not an effect-allele frequency; preserve the source's distinction.
    af: publicFrequency(row.af),
    ...(caseAf !== null ? { caseAf } : {}),
    ...(controlAf !== null ? { controlAf } : {}),
    maf: numeric(row.maf, 0, 0.5),
    samples: count(row.num_samples),
    cases: count(row.num_cases),
    controls: count(row.num_controls),
    peaks: numeric(row.num_peaks, 0),
    peak: row.peak === true,
  };
}

export function associations(
  value: unknown,
  requirePhenotype = true,
): PublicAssociation[] {
  return array(value).map((row) => association(row, requirePhenotype));
}

/**
 * Reconcile duplicate variant rows emitted by older PheWeb 1 builds (such as
 * MGI-BioVU, where un-deduplicated summary files repeat a variant with identical
 * association estimates but differing MAF or peak annotations). Any conflict in
 * model identity, estimates, effect-allele frequencies, sample counts, or
 * variant annotations still fails closed.
 */
function associationCore(row: PublicAssociation): PublicAssociation {
  return { ...row, maf: null, peak: false, numSignificantInPeak: null };
}

export function deduplicateVariantRows(rows: readonly PublicAssociation[]): PublicAssociation[] {
  const unique = new Map<string, PublicAssociation>();
  for (const row of rows) {
    const id = variantId(row);
    if (row.pval === null || id === null) throw new InvalidPublicData();
    const previous = unique.get(id);
    if (!previous) {
      unique.set(id, row);
      continue;
    }
    // Normalized records share a fixed field order. Masking only the three
    // reconciled fields ensures any future field is checked strictly by default.
    if (JSON.stringify(associationCore(previous)) !== JSON.stringify(associationCore(row))) {
      throw new InvalidPublicData();
    }
    if (
      previous.numSignificantInPeak !== null &&
      row.numSignificantInPeak !== null &&
      previous.numSignificantInPeak !== row.numSignificantInPeak
    ) {
      throw new InvalidPublicData();
    }
    unique.set(id, {
      ...previous,
      maf: previous.maf === row.maf ? previous.maf : null,
      peak: previous.peak || row.peak,
      numSignificantInPeak: previous.numSignificantInPeak ?? row.numSignificantInPeak,
    });
  }
  return [...unique.values()];
}

const MAX_QQ_EXP_Q = 100;
const MAX_QQ_OBS_Q = 1e6;

export function manhattan(value: unknown): PublicManhattan {
  const source = record(value);
  const variants = deduplicateVariantRows(associations(source.unbinned_variants, false));
  const bins = array(source.variant_bins).map((value): PublicBin => {
    const bin = record(value);
    const chrom = chromosome(bin.chrom);
    const pos = numeric(bin.pos, 1);
    if (!chrom || pos === null || !Number.isSafeInteger(pos))
      throw new InvalidPublicData();
    const q = (value: unknown) => {
      const result = numeric(value, 0, MAX_QQ_OBS_Q);
      if (result === null) throw new InvalidPublicData();
      return result;
    };
    return {
      chrom,
      pos,
      // Older PheWeb 1 deployments predate the qvals / qval_extents names.
      values: array(bin.qvals ?? bin.neglog10_pvals).map(q),
      extents: array(bin.qval_extents ?? bin.neglog10_pval_extents).map(
        (value) => {
          const pair = array(value);
          if (pair.length !== 2) throw new InvalidPublicData();
          const lo = q(pair[0]),
            hi = q(pair[1]);
          if (lo > hi) throw new InvalidPublicData();
          return [lo, hi];
        },
      ),
    };
  });
  return { variants, bins };
}

export function variantId(row: PublicAssociation): string | null {
  return row.chrom && row.pos !== null && row.ref && row.alt
    ? `${row.chrom}-${row.pos}-${row.ref}-${row.alt}`
    : null;
}

/**
 * Whether a PheWeb 1 or FinnGen variant response describes the variant asked for: the same
 * chrom-pos-ref-alt when `id` parses as a variant, and otherwise, for an id shaped like one,
 * that id without a `chr` prefix. PheWeb 2 checks its own, stricter rule.
 */
export function isRequestedVariant(identity: PublicAssociation, id: string): boolean {
  const canonical = variantId(identity);
  const expected = parseDecodedVariantId(id);
  if (!canonical) return false;
  if (expected) return canonical === `${expected.chrom}-${expected.pos}-${expected.ref}-${expected.alt}`;
  return !/^(?:chr)?(?:[0-9]+|X|Y|M|MT)-/i.test(id) || canonical === id.replace(/^chr/i, "").toUpperCase();
}

/**
 * LocusZoom responses are columnar, with a separate pagination indicator. One record
 * per position; `scalars` name values that sit beside the columns rather than in them.
 */
export function columnarRows(value: unknown, scalars: readonly string[] = []): Record<string, unknown>[] {
  const payload = record(value);
  if (payload.lastpage !== null && payload.lastpage !== undefined)
    throw new InvalidPublicData();
  const columns = record(payload.data);
  const positions = array(columns.position);
  const entries = Object.entries(columns)
    .filter(([key]) => !scalars.includes(key))
    .map(([key, cells]) => [key, array(cells)] as const);
  if (entries.some(([, cells]) => cells.length !== positions.length))
    throw new InvalidPublicData();
  const count = positions.length;
  const colCount = entries.length;
  const out = new Array<Record<string, unknown>>(count);
  for (let i = 0; i < count; i += 1) {
    const row: Record<string, unknown> = {};
    for (let c = 0; c < colCount; c += 1) {
      row[entries[c][0]] = entries[c][1][i];
    }
    out[i] = row;
  }
  return out;
}

export function regionalAssociations(value: unknown): PublicAssociation[] {
  const payload = record(value);
  if (payload.lastpage !== null && payload.lastpage !== undefined)
    throw new InvalidPublicData();
  const columns = record(payload.data);
  const positions = array(columns.position);
  const rowCount = positions.length;
  // Validate every supplied column is an array matching `position.length`.
  for (const cells of Object.values(columns)) {
    if (array(cells).length !== rowCount) throw new InvalidPublicData();
  }
  const col = (name: string): unknown[] | undefined => columns[name] as unknown[] | undefined;
  const chrCol = col("chr");
  const refCol = col("ref");
  const altCol = col("alt");
  const pvalueCol = col("pvalue") ?? col("pval");
  const mlogpCol = col("mlogp") ?? col("log_pvalue") ?? col("neglog10_pval");
  const betaCol = col("beta");
  const sebetaCol = col("sebeta") ?? col("se");
  const afCol = col("af") ?? col("af_alt") ?? col("AF");
  const caseAfCol = col("case_af");
  const controlAfCol = col("control_af");
  const mafCol = col("maf");
  const rsidCol = col("rsid");
  const genesCol = col("nearest_genes");
  const consequenceCol = col("consequence");
  const testCol = col("test");
  const phenocodeCol = col("phenocode");
  const phenostringCol = col("phenostring");
  const categoryCol = col("category");
  const numSigCol = col("num_significant_in_peak");
  const lambdaCol = col("gc_lambda_hundred");
  const orCol = col("or");
  const samplesCol = col("num_samples") ?? col("n_samples") ?? col("n_sample");
  const casesCol = col("num_cases") ?? col("n_cases");
  const controlsCol = col("num_controls") ?? col("n_controls");
  const peaksCol = col("num_peaks");
  const peakCol = col("peak");

  const parsed = new Array<PublicAssociation>(rowCount);
  for (let i = 0; i < rowCount; i += 1) {
    const pos = numeric(positions[i], 1);
    if (pos !== null && !Number.isSafeInteger(pos)) throw new InvalidPublicData();
    const rawSe = numeric(sebetaCol?.[i], 0);
    const se = rawSe === 0 ? null : rawSe;
    const caseAf = publicFrequency(caseAfCol?.[i]);
    const controlAf = publicFrequency(controlAfCol?.[i]);
    const mlogp = numeric(mlogpCol?.[i], 0);
    const rawMaf = numeric(mafCol?.[i], 0, 1);
    const maf = rawMaf === null ? null : Math.min(rawMaf, 1 - rawMaf);
    const rawTest = testCol?.[i];
    parsed[i] = {
      ...(rawTest === undefined || rawTest === null || rawTest === "" ? {} : { sourceTest: text(rawTest) }),
      phenocode: text(phenocodeCol?.[i]),
      label: text(phenostringCol?.[i]),
      category: text(categoryCol?.[i]),
      chrom: chromosome(chrCol?.[i]),
      pos,
      ref: text(refCol?.[i])?.toUpperCase() ?? null,
      alt: text(altCol?.[i])?.toUpperCase() ?? null,
      rsids: text(rsidCol?.[i]),
      genes: text(genesCol?.[i]),
      pval: numeric(pvalueCol?.[i], 0, 1),
      ...(mlogp !== null ? { mlogp } : {}),
      beta: numeric(betaCol?.[i]),
      se,
      consequence: text(consequenceCol?.[i]),
      numSignificantInPeak: numeric(numSigCol?.[i], 0),
      lambdaHundred: numeric(lambdaCol?.[i], 0),
      oddsRatio: numeric(orCol?.[i], 0),
      af: publicFrequency(afCol?.[i]),
      ...(caseAf !== null ? { caseAf } : {}),
      ...(controlAf !== null ? { controlAf } : {}),
      maf,
      samples: count(samplesCol?.[i]),
      cases: count(casesCol?.[i]),
      controls: count(controlsCol?.[i]),
      peaks: numeric(peaksCol?.[i], 0),
      peak: peakCol?.[i] === true,
    };
  }
  return deduplicateVariantRows(parsed);
}

function parseQqBinsObject(value: unknown): PublicQqOverall | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const qq = value as Record<string, unknown>;
  const rawBins = Array.isArray(qq.bins) ? qq.bins : null;
  if (!rawBins) return null;
  const points: [number, number][] = [];
  let isSortedAndUnique = true;
  let prevExpQ = -1;
  let prevObsQ = -1;
  for (let i = 0; i < rawBins.length; i += 1) {
    const pair = rawBins[i];
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const expQ = pair[0];
    const obsQ = pair[1];
    if (
      typeof expQ === "number" &&
      typeof obsQ === "number" &&
      Number.isFinite(expQ) &&
      Number.isFinite(obsQ) &&
      expQ >= 0 &&
      obsQ >= 0 &&
      expQ <= MAX_QQ_EXP_Q &&
      obsQ <= MAX_QQ_OBS_Q
    ) {
      if (isSortedAndUnique && points.length > 0) {
        if (expQ < prevExpQ || (expQ === prevExpQ && obsQ <= prevObsQ)) {
          isSortedAndUnique = false;
        }
      }
      prevExpQ = expQ;
      prevObsQ = obsQ;
      points.push([expQ, obsQ]);
    }
  }
  if (points.length === 0) return null;
  let finalPoints: [number, number][];
  if (isSortedAndUnique) {
    finalPoints = points;
  } else {
    points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    finalPoints = [points[0]];
    for (let i = 1; i < points.length; i += 1) {
      const prev = finalPoints[finalPoints.length - 1];
      const curr = points[i];
      if (curr[0] !== prev[0] || curr[1] !== prev[1]) {
        finalPoints.push(curr);
      }
    }
  }
  const maxExpQval =
    typeof qq.max_exp_qval === "number" &&
    Number.isFinite(qq.max_exp_qval) &&
    qq.max_exp_qval >= 0 &&
    qq.max_exp_qval <= MAX_QQ_EXP_Q
      ? qq.max_exp_qval
      : null;
  return { maxExpQval, points: finalPoints };
}

/** Parse the shared PheWeb 1 / PheWeb 2 QQ summary schema (`overall`, `by_maf`, `ci`). */
export function parsePublicQqSummary(value: unknown): PublicQqSummary {
  const root = record(value);
  const overall = record(root.overall);
  const count =
    typeof overall.count === "number" &&
    Number.isSafeInteger(overall.count) &&
    overall.count >= 0
      ? overall.count
      : null;

  let gcLambda: Record<string, number> | undefined;
  if (overall.gc_lambda && typeof overall.gc_lambda === "object" && !Array.isArray(overall.gc_lambda)) {
    const entries: Record<string, number> = {};
    for (const [key, raw] of Object.entries(record(overall.gc_lambda))) {
      if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
        entries[key] = raw;
      }
    }
    if (Object.keys(entries).length > 0) gcLambda = entries;
  }
  const lambda = gcLambda?.["0.5"] ?? null;
  const overallQq = parseQqBinsObject(overall.qq) ?? undefined;

  let byMaf: PublicQqStratum[] | undefined;
  if (Array.isArray(root.by_maf)) {
    const strata: PublicQqStratum[] = [];
    for (const item of root.by_maf) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      const range = Array.isArray(entry.maf_range) && entry.maf_range.length === 2 ? entry.maf_range : null;
      const lo = range && typeof range[0] === "number" && Number.isFinite(range[0]) && range[0] >= 0 && range[0] <= 0.5 ? range[0] : null;
      const hi = range && typeof range[1] === "number" && Number.isFinite(range[1]) && range[1] >= 0 && range[1] <= 0.5 ? range[1] : null;
      const stratumCount =
        typeof entry.count === "number" && Number.isSafeInteger(entry.count) && entry.count >= 0
          ? entry.count
          : null;
      const parsedQq = parseQqBinsObject(entry.qq);
      if (lo === null || hi === null || lo > hi || stratumCount === null || !parsedQq) continue;
      strata.push({
        mafRange: [lo, hi],
        count: stratumCount,
        maxExpQval: parsedQq.maxExpQval,
        points: parsedQq.points,
      });
    }
    if (strata.length > 0) {
      strata.sort((a, b) => a.mafRange[0] - b.mafRange[0] || a.mafRange[1] - b.mafRange[1]);
      byMaf = strata;
    }
  }

  let ci: PublicQqCiPoint[] | undefined;
  if (Array.isArray(root.ci)) {
    const band: PublicQqCiPoint[] = [];
    for (const item of root.ci) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const point = item as Record<string, unknown>;
      const x = point.x;
      const yMin = point.y_min;
      const yMax = point.y_max;
      if (
        typeof x === "number" &&
        typeof yMin === "number" &&
        typeof yMax === "number" &&
        Number.isFinite(x) &&
        Number.isFinite(yMin) &&
        Number.isFinite(yMax) &&
        x >= 0 &&
        yMin >= 0 &&
        yMax >= yMin &&
        x <= MAX_QQ_EXP_Q &&
        yMax <= MAX_QQ_OBS_Q
      ) {
        band.push({ x, yMin, yMax });
      }
    }
    if (band.length >= 2) {
      let ciSorted = true;
      for (let i = 1; i < band.length; i += 1) {
        if (band[i].x < band[i - 1].x) {
          ciSorted = false;
          break;
        }
      }
      if (!ciSorted) band.sort((a, b) => a.x - b.x);
      if (band[band.length - 1].x > band[0].x) {
        ci = band;
      }
    }
  }

  return {
    count,
    lambda,
    ...(gcLambda ? { gcLambda } : {}),
    ...(byMaf ? { byMaf } : {}),
    ...(overallQq ? { overall: overallQq } : {}),
    ...(ci ? { ci } : {}),
  };
}

export interface PublicRegion {
  chrom: string;
  start: number;
  end: number;
}

/** `chrom:start-end` as a window a public source may be asked for: M reads as MT, and it spans at most 500 kb. */
export function parsePublicRegion(value: string): PublicRegion | null {
  const match = /^(?:chr)?([1-9]|1\d|2[0-2]|X|Y|MT|M):(\d+)-(\d+)$/i.exec(value);
  if (!match) return null;
  const start = Number(match[2]),
    end = Number(match[3]);
  const rawChrom = match[1].toUpperCase();
  const chrom = rawChrom === "M" ? "MT" : rawChrom;
  return Number.isSafeInteger(start) &&
    Number.isSafeInteger(end) &&
    start >= 1 &&
    end >= start &&
    end - start <= 500_000
    ? { chrom, start, end }
    : null;
}

/** A supplied regional row must be a complete association inside the requested window. */
export function outsideWindow(row: PublicAssociation, window: Readonly<{ chrom: string; start: number; end: number }>): boolean {
  return row.chrom !== window.chrom || row.pos === null || row.pos < window.start || row.pos > window.end || !variantId(row) || row.pval === null;
}
