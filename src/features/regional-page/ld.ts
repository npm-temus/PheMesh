import { ROW_ALT, ROW_POS, ROW_REF, rowKey, type LdEntry, type RegionRow } from "@/features/regional-page/contracts";
import { isPalindromicSnv } from "@/lib/genomics/allele-alignment";

/**
 * CVD-safe, WCAG 1.4.11 (>= 3.7:1 on white) linkage-disequilibrium palette:
 * a purple diamond for the reference variant, five red-green-free r² bins from
 * deep crimson and vivid orange (strong LD) through sky cerulean, cobalt blue,
 * and deep slate navy (weak LD), plus high-contrast slate gray when r² is
 * absent from the panel. Every bin maintains >= 18 CIELAB ΔE under deuteranopia,
 * protanopia, and tritanopia.
 */
export const LD_REFERENCE_COLOR = "#9632b8";
export const LD_NO_DATA_COLOR = "#6b7280";

export type LdBin = Readonly<{ min: number; color: string; label: string }>;

/** Strongest first, which is the order the legend lists them. */
export const LD_BINS: readonly LdBin[] = [
  { min: 0.8, color: "#9f1239", label: "0.8 - 1.0" },
  { min: 0.6, color: "#d95f02", label: "0.6 - 0.8" },
  { min: 0.4, color: "#0284c7", label: "0.4 - 0.6" },
  { min: 0.2, color: "#1d4ed8", label: "0.2 - 0.4" },
  { min: 0, color: "#1e293b", label: "0.0 - 0.2" },
];

export function ldColor(r2: number | null | undefined): string {
  if (r2 === null || r2 === undefined || !Number.isFinite(r2) || r2 < 0 || r2 > 1) return LD_NO_DATA_COLOR;
  for (const bin of LD_BINS) if (r2 >= bin.min) return bin.color;
  return LD_NO_DATA_COLOR;
}

const PANEL_CHROM = /^(?:[1-9]|1[0-9]|2[0-2]|X|Y)$/;

/** `11:5226943:C:T` → `11:5226943_C/T`, the form the LD server takes; null when it is not a plain variant id. */
export function toPanelVariant(variantId: string): { chrom: string; pos: number; ref: string; alt: string; panel: string; swapped: string } | null {
  const match = /^([0-9]+|X|Y):([1-9]\d*):([ACGT]+):([ACGT]+)$/.exec(variantId);
  if (!match) return null;
  const [, chrom, posText, ref, alt] = match;
  if (!PANEL_CHROM.test(chrom)) return null;
  const pos = Number(posText);
  if (!Number.isSafeInteger(pos) || pos <= 0) return null;
  return { chrom, pos, ref, alt, panel: `${chrom}:${pos}_${ref}/${alt}`, swapped: `${chrom}:${pos}_${alt}/${ref}` };
}

export type LdCorrelationMetric = "r" | "rsquare";

/**
 * The LD server's columns, as returned by `portalLd()`.
 * - `correlation`: `r²` in `[0, 1]` (or `null`), computed as `r * r` when fetched with `correlation=r`
 *   so regional plotting remains backward compatible. (If a caller supplies raw signed `r` directly
 *   with `metric: "r"` and no `signedR` array, `joinLd` / `alignSignedLdColumns` squares it.)
 * - `signedR`: optional signed Pearson `r` in `[-1, 1]` (or `null`) defined wrt the panel `variant1`
 *   and `variant2` ALT alleles (the second allele after `/`).
 * - `variant1`: optional matched panel reference string (`chrom:pos_REF/ALT`) from the LD server.
 * - `metric`: underlying metric supplied by the LD server (`"r"` vs fallback `"rsquare"`).
 */
export type LdColumns = Readonly<{
  variant2: readonly string[];
  position2: readonly number[];
  correlation: readonly (number | null)[];
  signedR?: readonly (number | null)[];
  variant1?: string | null;
  metric?: LdCorrelationMetric;
}>;

const PANEL_VARIANT_ALLELES = /:(\d+)_([^/]+)\/(.+)$/;

function parsePanelVariantAlleles(value: string): { pos: number; ref: string; alt: string } | null {
  const match = PANEL_VARIANT_ALLELES.exec(value);
  if (!match) return null;
  const pos = Number(match[1]);
  if (!Number.isSafeInteger(pos) || pos <= 0) return null;
  return { pos, ref: match[2].toUpperCase(), alt: match[3].toUpperCase() };
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

/**
 * Determine the signed allele-orientation multiplier (`+1`, `-1`, or `null` when ambiguous/unalignable)
 * between a GWAS cohort's `(cohortRef, cohortAlt)` and the LD panel's `(panelRef, panelAlt)`.
 *
 * Verified live against LocusZoom LDServer (`1000G-FRZ09` GRCh38 and `1000G` GRCh37): signed `r` is
 * defined between the ALT alleles (second allele after `/`) of `variant1` and `variant2`.
 * - Exact forward match -> `+1`.
 * - Exact non-palindromic equal-length REF/ALT swap -> `-1` (negates `r`).
 * - Swapped palindromic SNV (`A/T` vs `T/A` or `C/G` vs `G/C`) -> `null` (fail closed to unsigned `r²`).
 * - Indels are never swapped; mismatched alleles return `matched: false, sign: null`.
 */
function panelAlleleOrientationSign(
  cohortRef: string,
  cohortAlt: string,
  panelRef: string,
  panelAlt: string,
): { readonly matched: boolean; readonly sign: 1 | -1 | null } {
  if (cohortRef === panelRef && cohortAlt === panelAlt) {
    return { matched: true, sign: 1 };
  }
  if (cohortRef.length === cohortAlt.length && cohortRef === panelAlt && cohortAlt === panelRef) {
    return {
      matched: true,
      sign: isPalindromicSnv(cohortRef, cohortAlt) ? null : -1,
    };
  }
  return { matched: false, sign: null };
}

export interface AlignedLdMatch {
  readonly r2: number;
  /** Signed Pearson `r` in `[-1, 1]` aligned to cohort lead & target REF/ALT, or `null` when unavailable/ambiguous. */
  readonly r: number | null;
}

/**
 * Align both `r²` and signed Pearson `r` from `portalLd()` columns onto an arbitrary list of
 * cohort variants, negating `r` whenever either the lead variant (`variant1`) or target variant
 * (`variant2`) has swapped non-palindromic REF/ALT alleles relative to the 1000G LD panel, and
 * failing closed to `r = null` (while preserving `r²`) when allele orientation is ambiguous
 * (swapped palindromic SNV, missing `variant1`, or `rsquare`-only fallback response).
 */
export function alignSignedLdColumns<T extends Readonly<{ pos: number; ref: string; alt: string }>>(
  variants: readonly T[],
  columns: LdColumns,
  lead: Readonly<{ pos: number; ref: string; alt: string }>,
): {
  readonly matches: readonly (AlignedLdMatch | null)[];
  readonly matched: number;
  readonly signedMatched: number;
} {
  const rawSignedArray =
    columns.signedR !== undefined
      ? columns.signedR
      : columns.metric === "r"
        ? columns.correlation
        : null;
  const rawR2Array =
    columns.signedR !== undefined || columns.metric !== "r"
      ? columns.correlation
      : null;

  const length = Math.min(
    columns.variant2.length,
    columns.position2.length,
    rawR2Array ? rawR2Array.length : rawSignedArray ? rawSignedArray.length : 0,
    rawSignedArray ? rawSignedArray.length : Number.POSITIVE_INFINITY,
  );

  const leadRef = lead.ref.toUpperCase();
  const leadAlt = lead.alt.toUpperCase();
  const refForwardKey = rowKey(lead.pos, leadRef, leadAlt);
  const refSwappedKey = leadRef.length === leadAlt.length ? rowKey(lead.pos, leadAlt, leadRef) : null;

  let leadSign: 1 | -1 | null = null;
  if (rawSignedArray !== null && typeof columns.variant1 === "string" && columns.variant1.length > 0) {
    const parsedLead = parsePanelVariantAlleles(columns.variant1);
    if (parsedLead && parsedLead.pos === lead.pos) {
      leadSign = panelAlleleOrientationSign(leadRef, leadAlt, parsedLead.ref, parsedLead.alt).sign;
    }
  }

  const targetPositions = new Set<number>();
  for (let i = 0; i < variants.length; i += 1) {
    targetPositions.add(variants[i].pos);
  }

  const panelAt = new Map<string, { readonly r2: number | null; readonly signedR: number | null }>();
  let hasValidPanelRow = false;

  for (let i = 0; i < length; i += 1) {
    const pos2 = columns.position2[i];
    const isTargetPos = targetPositions.has(pos2);
    if (!isTargetPos && hasValidPanelRow) continue;
    const parsed = parsePanelVariantAlleles(columns.variant2[i]);
    if (!parsed || parsed.pos !== pos2) continue;

    let signedR: number | null = null;
    if (rawSignedArray !== null) {
      const candidateR = rawSignedArray[i];
      if (candidateR !== null && Number.isFinite(candidateR) && candidateR >= -1 && candidateR <= 1) {
        signedR = normalizeZero(candidateR);
      }
    }

    let r2: number | null = null;
    if (rawR2Array !== null) {
      const candidateR2 = rawR2Array[i];
      if (candidateR2 !== null && Number.isFinite(candidateR2) && candidateR2 >= 0 && candidateR2 <= 1) {
        r2 = candidateR2;
      }
    } else if (signedR !== null) {
      r2 = Math.min(1, signedR * signedR);
    }

    if (r2 !== null) hasValidPanelRow = true;
    const key = rowKey(parsed.pos, parsed.ref, parsed.alt);
    if (key === refForwardKey || (refSwappedKey !== null && key === refSwappedKey)) {
      continue;
    }
    if (!isTargetPos) {
      hasValidPanelRow = true;
      continue;
    }
    if (!panelAt.has(key)) {
      panelAt.set(key, { r2, signedR });
    }
  }

  let matched = 0;
  let signedMatched = 0;
  const matches: (AlignedLdMatch | null)[] = variants.map((variant) => {
    const normRef = variant.ref.toUpperCase();
    const normAlt = variant.alt.toUpperCase();
    const isReference = variant.pos === lead.pos && normRef === leadRef && normAlt === leadAlt;
    if (isReference) {
      if (!hasValidPanelRow && panelAt.size === 0) return null;
      matched += 1;
      const selfR = rawSignedArray !== null ? 1 : null;
      if (selfR !== null) signedMatched += 1;
      return { r2: 1, r: selfR };
    }

    const forwardKey = rowKey(variant.pos, normRef, normAlt);
    let entry: { readonly r2: number | null; readonly signedR: number | null } | undefined;
    let targetSign: 1 | -1 | null = null;

    if (panelAt.has(forwardKey)) {
      entry = panelAt.get(forwardKey);
      targetSign = 1;
    } else if (normRef.length === normAlt.length) {
      const swappedKey = rowKey(variant.pos, normAlt, normRef);
      if (panelAt.has(swappedKey)) {
        entry = panelAt.get(swappedKey);
        targetSign = isPalindromicSnv(normRef, normAlt) ? null : -1;
      }
    }

    if (!entry || entry.r2 === null) return null;
    const alignedR =
      entry.signedR !== null && leadSign !== null && targetSign !== null
        ? normalizeZero(leadSign * targetSign * entry.signedR)
        : null;
    matched += 1;
    if (alignedR !== null) signedMatched += 1;
    return { r2: entry.r2, r: alignedR };
  });

  return { matches, matched, signedMatched };
}

/**
 * r² for the rows of one window, from the LD server's columns.
 *
 * Joined by position and alleles (`pos:ref:alt`), parsed from `columns.variant2`
 * (`chrom:pos_ref/alt`). For each association row, the exact `(ref, alt)` pair
 * is checked first; when absent and `ref.length === alt.length` (SNVs and
 * equal-length MNVs), the swapped `(alt, ref)` orientation is checked to handle
 * ref/alt flips against the LD panel. Indels are never swapped (an insertion
 * and deletion at the same position are distinct alleles), and unmatched alleles
 * stay null (plotted grey) rather than borrowing another allele's r² at
 * multiallelic or overlapping SNV/indel sites.
 *
 * The reference variant is its own r² of 1 whether or not the server echoes it,
 * matched by exact `(pos, ref, alt)` alleles.
 */
export function joinLd(
  rows: readonly RegionRow[],
  columns: LdColumns,
  reference: Readonly<{ pos: number; ref: string; alt: string }>,
): { entries: LdEntry[]; matched: number } {
  const length = Math.min(columns.variant2.length, columns.position2.length, columns.correlation.length);
  const rawCorrelationIsSignedR = columns.metric === "r" && columns.signedR === undefined;
  const refRef = reference.ref.toUpperCase();
  const refAlt = reference.alt.toUpperCase();
  const refForwardKey = rowKey(reference.pos, refRef, refAlt);
  const refSwappedKey = refRef.length === refAlt.length ? rowKey(reference.pos, refAlt, refRef) : null;
  const targetPositions = new Set<number>();
  for (let i = 0; i < rows.length; i += 1) {
    targetPositions.add(rows[i][ROW_POS]);
  }
  const panelAt = new Map<string, number | null>();
  for (let i = 0; i < length; i += 1) {
    const pos2 = columns.position2[i];
    if (!targetPositions.has(pos2)) continue;
    const parsed = parsePanelVariantAlleles(columns.variant2[i]);
    if (!parsed || parsed.pos !== pos2) continue;
    const key = rowKey(parsed.pos, parsed.ref, parsed.alt);
    if (key === refForwardKey || (refSwappedKey !== null && key === refSwappedKey)) {
      continue;
    }
    const raw = columns.correlation[i];
    let value: number | null = null;
    if (raw !== null && Number.isFinite(raw)) {
      if (rawCorrelationIsSignedR) {
        if (raw >= -1 && raw <= 1) value = Math.min(1, raw * raw);
      } else if (raw >= 0 && raw <= 1) {
        value = raw;
      }
    }
    if (!panelAt.has(key)) panelAt.set(key, value);
  }
  const entries: LdEntry[] = [];
  for (const row of rows) {
    const pos = row[ROW_POS];
    const ref = row[ROW_REF];
    const alt = row[ROW_ALT];
    const normRef = ref.toUpperCase();
    const normAlt = alt.toUpperCase();
    const isReference = pos === reference.pos && normRef === refRef && normAlt === refAlt;
    let r2: number | null;
    if (isReference) {
      r2 = 1;
    } else {
      const forwardKey = rowKey(pos, normRef, normAlt);
      if (panelAt.has(forwardKey)) {
        r2 = panelAt.get(forwardKey)!;
      } else if (normRef.length === normAlt.length) {
        r2 = panelAt.get(rowKey(pos, normAlt, normRef)) ?? null;
      } else {
        r2 = null;
      }
    }
    if (r2 === null) continue;
    entries.push([pos, ref, alt, Math.round(r2 * 1000) / 1000]);
  }
  return { entries, matched: entries.length };
}

/** The entries as a lookup by `rowKey`, which is what the plot colours from. */
export function ldLookup(entries: readonly LdEntry[]): Map<string, number> {
  const lookup = new Map<string, number>();
  for (const [pos, ref, alt, r2] of entries) lookup.set(rowKey(pos, ref, alt), r2);
  return lookup;
}
