import { type Ancestry } from "@/lib/constants";
import { buildFamilyView, type FamilyView } from "@/features/variant-page/family";
import { SAMPLE_ANCESTRIES, SAMPLE_ANCESTRY_IDS as ANCESTRIES } from "@/lib/ancestry-fixtures";
import type { PhewasStat, PhewasTraitRow } from "@/lib/pheweb/phewas";

/** Test-only builders. Nothing under src/ imports this outside `*.test.*`. */

const EMPTY: PhewasStat = Object.freeze({
  pval: null, beta: null, se: null, af: null, maf: null, num_samples: null,
});

export type StatSpec = Partial<PhewasStat>;

export function makeRow(
  trait: string,
  category: string | null,
  stats: Partial<Record<Ancestry, StatSpec>>,
  label: string | null = null,
): PhewasTraitRow {
  const full = Object.fromEntries(ANCESTRIES.map((ancestry) => {
    const spec = stats[ancestry];
    return [ancestry, spec ? { ...EMPTY, ...spec } : { ...EMPTY }];
  })) as PhewasTraitRow["stats"];
  return {
    trait,
    trait_label: label,
    category,
    gene_name: null,
    consequence: null,
    num_ancestries_tested: ANCESTRIES.filter((ancestry) => full[ancestry].pval !== null).length,
    stats: full,
  };
}

/** The family view of rows from the sample release: what nearly every test of the page wants. */
export function sampleView(rows: readonly PhewasTraitRow[]): FamilyView {
  return buildFamilyView(rows, SAMPLE_ANCESTRIES);
}

/**
 * Six phenotypes over three categories with deliberately uneven coverage:
 * all-mega has 6 results, bangladesh 4, pakistan 1 (bmi), srilanka 1 (hba1c).
 * Thresholds: all-mega 0.05/6, bangladesh 0.05/4, pakistan 0.05/1, srilanka 0.05/1.
 */
export function smallRows(): PhewasTraitRow[] {
  const s = (pval: number, beta: number | null = 0.1, se: number | null = 0.02) => (
    { pval, beta, se, af: 0.3, maf: 0.3 }
  );
  return [
    makeRow("bmi", "Anthropometry", { "all-mega": s(1e-12, 0.08), bangladesh: s(4e-6, 0.09), pakistan: s(0.02, 0.05) }, "Body mass index"),
    makeRow("weight", "Anthropometry", { "all-mega": s(2e-9, 0.07), bangladesh: s(0.003, 0.04) }, "Body weight"),
    makeRow("hba1c", "Clinical chemistry", { "all-mega": s(0.004, -0.02), bangladesh: s(0.4, 0.01), srilanka: s(0.9, -0.01) }, "HbA1c"),
    makeRow("ldl", "Lipids", { "all-mega": s(0.5, 0.01, null) }, "LDL cholesterol"),
    makeRow("hdl", "Lipids", { "all-mega": s(3e-4, -0.05, 0.02), bangladesh: s(0.6, -0.01) }),
    makeRow("mystery", null, { "all-mega": s(0.07, null, null) }),
  ];
}

/** Two phenotypes, each with a result in exactly one ancestry and no ancestry in common. */
export function singleAncestryRows(): PhewasTraitRow[] {
  return [
    makeRow("a", "Cat", { bangladesh: { pval: 1e-9, beta: 0.1, se: 0.01, af: 0.2, maf: 0.2 } }),
    makeRow("b", "Cat", { pakistan: { pval: 0.2, beta: -0.1, se: 0.1, af: 0.2, maf: 0.2 } }),
  ];
}

/** Deterministic xorshift so a failure reproduces. */
function rng(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a ^= a << 13; a >>>= 0;
    a ^= a >>> 17;
    a ^= a << 5; a >>>= 0;
    return a / 4294967296;
  };
}

/** The source carries 2-3 significant figures, so a 17-digit double would overstate the wire size of a real variant. */
const sig3 = (value: number): number => Number(value.toPrecision(3));

/** `count` phenotypes over 14 categories, ~85% tested in all-mega, a long tail of weaker strata. */
export function syntheticRows(count: number, seed = 7): PhewasTraitRow[] {
  const next = rng(seed);
  const cover = [0.97, 0.82, 0.46, 0.58];
  return Array.from({ length: count }, (_, index) => {
    const stats: Partial<Record<Ancestry, StatSpec>> = {};
    ANCESTRIES.forEach((ancestry, slot) => {
      if (next() > cover[slot]) return;
      const z = (next() - 0.5) * 7;
      stats[ancestry] = {
        pval: sig3(Math.max(1e-300, Math.min(1, Math.exp(-(z * z) / 2 * 2.3)))),
        beta: sig3(z * 0.01),
        se: sig3(0.005 + next() * 0.01),
        af: 0.04,
        maf: 0.04,
      };
    });
    return makeRow(`trait_${String(index).padStart(5, "0")}`, `Category ${index % 14}`, stats, `Synthetic phenotype ${index}`);
  });
}
