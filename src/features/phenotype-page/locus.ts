import type { ManhattanPointModel, ManhattanVariantEvidence } from "@/features/visualizations-next/phenotype/manhattan/contracts";
import { P_VALUE_FLOOR_Q } from "@/features/visualizations-next/phenotype/manhattan/contracts";
import { isGenomeWideSignificant } from "@/lib/constants";
import type { PhewebLocus, PhewebTopHit } from "@/lib/pheweb/catalog";
import { isAtPValueFloor } from "@/lib/pvalues";

/**
 * One candidate locus: the strongest association of a peak, as the loci table
 * and the inspector both show it.
 *
 * Plain data on purpose. It crosses the server/client boundary inside the page
 * payload, so it carries no methods and no Maps; derived text (labels,
 * formatting) is computed where it is drawn.
 */
export type Locus = Readonly<{
  /** Canonical `chrom:pos:ref:alt`; unique within one stratum. */
  id: string;
  chrom: string;
  pos: number;
  ref: string;
  alt: string;
  rsids: readonly string[];
  /** PheWeb's NEAREST genes by position, not an annotation. May be empty. */
  genes: readonly string[];
  p: number;
  /** -log10(p), capped at the representable floor so a p of 0 still has a position. */
  q: number;
  /** p of zero, or at/past the floor: plotted at 323, which is NOT an observed value. */
  atFloor: boolean;
  beta: number | null;
  se: number | null;
  af: number | null;
  maf: number | null;
  /** Genome-wide-significant variants in the locus; null when the source did not say. */
  sig: number | null;
  /** VEP/SO consequence term supplied by the source, if any. */
  consequence?: string | null;
  /** Source-reported allele frequency in cases, if supplied. */
  caseAf?: number | null;
  /** Source-reported allele frequency in controls, if supplied. */
  controlAf?: number | null;
  /** Source-reported per-variant sample size, if supplied. */
  numSamples?: number | null;
  /** Source-reported association test name, if supplied. */
  sourceTest?: string | null;
  /**
   * False for a point picked on the plot that is not one of the table's loci
   * (an unbinned variant, or a lead recomputed under an AF filter).
   */
  isLocus: boolean;
}>;

type OptionalCaseControl = Readonly<{
  caseAf?: number | null;
  controlAf?: number | null;
  extraStats?: Readonly<{ case_af?: number | null; control_af?: number | null }>;
}>;

function optionalLocusAnnotations(
  consequence: string | null | undefined,
  caseAf: number | null | undefined,
  controlAf: number | null | undefined,
  numSamples?: number | null,
  sourceTest?: string | null,
): Pick<Locus, "consequence" | "caseAf" | "controlAf" | "numSamples" | "sourceTest"> {
  return {
    ...(consequence != null ? { consequence } : {}),
    ...(caseAf != null ? { caseAf } : {}),
    ...(controlAf != null ? { controlAf } : {}),
    ...(numSamples != null ? { numSamples } : {}),
    ...(sourceTest != null ? { sourceTest } : {}),
  };
}

export function qOf(p: number): number {
  return p > 0 ? Math.min(P_VALUE_FLOOR_Q, -Math.log10(p)) : P_VALUE_FLOOR_Q;
}

export const isAtFloor = (p: number): boolean => p <= 0 || isAtPValueFloor(p, qOf(p), P_VALUE_FLOOR_Q);

/** `5:154,176,115 A/T`: grouped digits, so the position reads at a glance. */
export function locusLabel(locus: Pick<Locus, "chrom" | "pos" | "ref" | "alt">): string {
  return `${locus.chrom}:${locus.pos.toLocaleString("en-US")} ${locus.ref}/${locus.alt}`;
}

export const isGenomeWide = (locus: Pick<Locus, "p">): boolean => isGenomeWideSignificant(locus.p);

export function locusFromHit(hit: PhewebTopHit): Locus {
  return {
    id: hit.variantId,
    chrom: hit.chrom,
    pos: hit.pos,
    ref: hit.ref,
    alt: hit.alt,
    rsids: hit.rsids,
    genes: hit.nearestGenes,
    p: hit.pval,
    q: qOf(hit.pval),
    atFloor: isAtFloor(hit.pval),
    beta: hit.beta,
    se: hit.se,
    af: hit.af,
    maf: hit.maf,
    sig: hit.numSignificantInPeak,
    ...optionalLocusAnnotations(hit.consequence, hit.caseAf, hit.controlAf, undefined, hit.sourceTest),
    isLocus: true,
  };
}

/**
 * A stratum's best variant when `top_hits.json` has no row for it. The summary
 * carries no standard error or locus size, so those stay null rather than zero.
 */
export function locusFromBest(
  best: PhewebLocus,
  effect: Readonly<{ beta: number | null; se: number | null; af: number | null }> | null,
): Locus {
  const af = effect?.af ?? null;
  return {
    id: best.variantId,
    chrom: best.chrom,
    pos: best.pos,
    ref: best.ref,
    alt: best.alt,
    rsids: best.rsids,
    genes: best.nearestGenes,
    p: best.pval,
    q: qOf(best.pval),
    atFloor: isAtFloor(best.pval),
    beta: effect?.beta ?? null,
    se: effect?.se ?? null,
    af,
    maf: null,
    sig: null,
    isLocus: true,
  };
}

/**
 * A plot point that is not a table locus.
 *
 * The point carries its own estimate, frequencies and every nearest gene (the hover card reads
 * them off it), so clicking a dot shows the whole row at once. `evidence`, the exact source row
 * the server fetched for the same variant, wins where the caller has one; the caller has
 * already matched the two by variant id.
 */
export function locusFromPoint(point: ManhattanPointModel, evidence: ManhattanVariantEvidence | null = null): Locus {
  const row = evidence ?? point;
  const pointExtra = point as ManhattanPointModel & OptionalCaseControl;
  const evidenceExtra = evidence as (ManhattanVariantEvidence & OptionalCaseControl) | null;
  const consequence = evidence?.consequence ?? point.consequence;
  const caseAf = evidenceExtra?.caseAf ?? evidenceExtra?.extraStats?.case_af ?? pointExtra.caseAf ?? pointExtra.extraStats?.case_af;
  const controlAf = evidenceExtra?.controlAf ?? evidenceExtra?.extraStats?.control_af ?? pointExtra.controlAf ?? pointExtra.extraStats?.control_af;
  return {
    id: point.variantId,
    chrom: point.chrom,
    pos: point.pos,
    ref: point.ref,
    alt: point.alt,
    rsids: point.rsids,
    genes: point.nearestGenes,
    p: point.pval,
    q: qOf(point.pval),
    atFloor: isAtFloor(point.pval),
    beta: row.beta,
    se: row.se,
    af: row.af,
    maf: row.maf,
    sig: point.significantInPeak,
    ...optionalLocusAnnotations(consequence, caseAf, controlAf, point.numSamples, point.sourceTest),
    isLocus: false,
  };
}

/** The exact source row for a variant the server fetched on focus, with no plot point behind it. */
export function locusFromEvidence(evidence: ManhattanVariantEvidence, sig: number | null): Locus {
  const extra = evidence as ManhattanVariantEvidence & OptionalCaseControl;
  const caseAf = extra.caseAf ?? extra.extraStats?.case_af;
  const controlAf = extra.controlAf ?? extra.extraStats?.control_af;
  return {
    id: evidence.variantId,
    chrom: evidence.chrom,
    pos: evidence.pos,
    ref: evidence.ref,
    alt: evidence.alt,
    rsids: [],
    genes: evidence.geneName ? evidence.geneName.split(",").map((gene) => gene.trim()).filter(Boolean) : [],
    p: evidence.pval,
    q: qOf(evidence.pval),
    atFloor: isAtFloor(evidence.pval),
    beta: evidence.beta,
    se: evidence.se,
    af: evidence.af,
    maf: evidence.maf,
    sig,
    ...optionalLocusAnnotations(evidence.consequence, caseAf, controlAf),
    isLocus: false,
  };
}
