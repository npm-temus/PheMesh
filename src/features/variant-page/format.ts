import { formatPUnderflowText, isPValueUnderflow } from "@/lib/pvalues";
import { formatFrequency } from "@/lib/variants";

/**
 * Display formatting for the variant page.
 *
 * Every function takes the family columns' representation of a missing value --
 * NaN -- as well as null, and returns an em dash for it. `Float64Array` cannot
 * hold null, and a real source supplies null `beta`/`se`/`af`/`maf`, so a bare
 * `.toFixed` here would print "NaN" or throw.
 */

export const NO_VALUE = "—";
/** The typographic minus (U+2212): a hyphen reads as a dash and breaks a number across lines. */
export const MINUS = "−";

function missing(value: number | null | undefined): value is null | undefined {
  return value === null || value === undefined || !Number.isFinite(value);
}

/** Exponent form that keeps a typographic minus: 9.02e−20. */
export function formatExponent(value: number, digits = 2): string {
  return value.toExponential(digits).replace("e-", `e${MINUS}`);
}

/**
 * What a p-value too small to show as a number reads as: "< 1e−300". It is a bound, not a value, and it is the
 * same bound the shared `PValue` draws as 10⁻³⁰⁰, so a p of zero reads the same on every page.
 */
export const P_UNDERFLOW = formatPUnderflowText(MINUS);

/** "p = 9.02e−20" for the tooltip and inspector statements, or "p < 1e−300": a bound takes a "<", never "= <". */
export function formatPClause(p: number, atFloor: boolean): string {
  return atFloor || isPValueUnderflow(p) ? `p ${P_UNDERFLOW}` : `p = ${formatExponent(p)}`;
}

/** Compact p for the mobile list: 0.37, 4.8e−9, or "< 1e−300". */
export function formatPShort(p: number, atFloor: boolean): string {
  if (atFloor || isPValueUnderflow(p)) return P_UNDERFLOW;
  if (p >= 0.01) return p.toFixed(2);
  return formatExponent(p, 1);
}

function fixedOrExponent(value: number): string {
  return value !== 0 && Math.abs(value) < 0.001 ? formatExponent(value) : value.toFixed(4);
}

/** Signed effect size, e.g. +0.0630 or −1.20e−4. */
export function formatBeta(beta: number | null | undefined): string {
  if (missing(beta)) return NO_VALUE;
  const body = fixedOrExponent(beta);
  return beta > 0 ? `+${body}` : body.replace("-", MINUS);
}

/** Odds ratio exp(β) when β is confirmed to be on the log-odds scale, or null if β is missing or exp(β) overflows. */
export function formatOddsRatio(beta: number | null | undefined): string | null {
  return missing(beta) ? null : formatOddsRatioValue(Math.exp(beta));
}

/**
 * An odds ratio, or one bound of its CI, as every page prints it: two decimals, one from 100, exponent form
 * below 0.01 or from 1000. Null unless finite and positive.
 */
export function formatOddsRatioValue(or: number): string | null {
  if (!Number.isFinite(or) || or <= 0) return null;
  if (or >= 1000 || or < 0.01) return formatExponent(or, 2);
  return or >= 100 ? or.toFixed(1) : or.toFixed(2);
}

export function formatSe(se: number | null | undefined): string {
  return missing(se) || se <= 0 ? NO_VALUE : fixedOrExponent(se);
}

/** True when a supplied standard error is strictly positive (zero SE cannot form a 95% CI). */
export function hasPositiveSe(se: number | null | undefined): se is number {
  return typeof se === "number" && Number.isFinite(se) && se > 0;
}

/** Format a binary phenotype's supplied case / control counts, or null unless both are finite nonnegative numbers. */
export function formatCaseControl(
  cases: number | null | undefined,
  controls: number | null | undefined,
): string | null {
  if (
    typeof cases !== "number" ||
    typeof controls !== "number" ||
    !Number.isFinite(cases) ||
    !Number.isFinite(controls) ||
    cases < 0 ||
    controls < 0
  ) {
    return null;
  }
  return `${formatCount(cases)} / ${formatCount(controls)}`;
}

const CONSEQUENCE_LABELS: Readonly<Record<string, string>> = {
  intergenic_variant: "Intergenic variant",
  regulatory_region_variant: "Regulatory region",
  intron_variant: "Intron variant",
  missense_variant: "Missense variant",
  non_coding_transcript_exon_variant: "Non-coding exon",
  non_coding_transcript_variant: "Non-coding transcript",
  synonymous_variant: "Synonymous variant",
  upstream_gene_variant: "Upstream gene",
  downstream_gene_variant: "Downstream gene",
  "3_prime_utr_variant": "3' UTR variant",
  "5_prime_utr_variant": "5' UTR variant",
  tf_binding_site_variant: "TF binding site",
  splice_region_variant: "Splice region",
  splice_donor_variant: "Splice donor",
  splice_acceptor_variant: "Splice acceptor",
  splice_polypyrimidine_tract_variant: "Splice polypyrimidine tract",
  splice_donor_5th_base_variant: "Splice donor 5th base",
  splice_donor_region_variant: "Splice donor region",
  stop_gained: "Stop gained",
  stop_lost: "Stop lost",
  start_lost: "Start lost",
  stop_retained_variant: "Stop retained",
  start_retained_variant: "Start retained",
  frameshift_variant: "Frameshift variant",
  inframe_insertion: "Inframe insertion",
  inframe_deletion: "Inframe deletion",
  protein_altering_variant: "Protein altering",
  transcript_ablation: "Transcript ablation",
  transcript_amplification: "Transcript amplification",
  nmd_transcript_variant: "NMD transcript",
  mature_mirna_variant: "Mature miRNA",
  coding_sequence_variant: "Coding sequence",
  incomplete_terminal_codon_variant: "Incomplete terminal codon",
  regulatory_region_ablation: "Regulatory region ablation",
  regulatory_region_amplification: "Regulatory region amplification",
  tfbs_ablation: "TFBS ablation",
  tfbs_amplification: "TFBS amplification",
};

function formatSingleConsequence(term: string): string | null {
  const cleaned = term.trim();
  if (!cleaned || cleaned === "." || cleaned.toUpperCase() === "NA") return null;
  const known = CONSEQUENCE_LABELS[cleaned.toLowerCase()];
  if (known) return known;
  const readable = cleaned.replaceAll("_", " ").replace(/\s+/g, " ").trim();
  return readable ? readable.charAt(0).toUpperCase() + readable.slice(1) : null;
}

/** Format VEP/SO consequence term(s) for display, or null when missing/placeholder. */
export function formatConsequence(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const formatted: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(/[,;&]/)) {
    const label = formatSingleConsequence(part);
    if (label === null) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    formatted.push(label);
  }
  return formatted.length > 0 ? formatted.join(", ") : null;
}

/**
 * Allele frequency. Delegates to `formatFrequency` because 57.7% of this
 * cohort's top hits round to 0.000 at three decimals, and "0.000" reads as
 * monomorphic when it is merely rare.
 */
export function formatFreq(value: number | null | undefined): string {
  const formatted = missing(value) ? null : formatFrequency(value);
  return formatted === null ? NO_VALUE : formatted.replaceAll("-", MINUS);
}

/** Sign of the supplied estimate, not of its significance: ▲ ▼ ◆, or ● when none was supplied. */
export function effectGlyph(beta: number | null | undefined): string {
  if (missing(beta)) return "●";
  if (beta > 0) return "▲";
  if (beta < 0) return "▼";
  return "◆";
}

export const formatCount = (value: number): string => value.toLocaleString("en-US");

export function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}
