import { AXIS_BREAK_Q, AXIS_BREAK_TRIGGER_Q } from "@/features/visualizations-next/axis-break";
import {
  PHEWAS_ALPHA,
  PHEWAS_P_VALUE_FLOOR_Q,
  type PhewasFamily,
  type PhewasHypothesis,
  type PhewasPanelModel,
  type PhewasYAxisModel,
} from "@/features/visualizations-next/phewas/contracts";
import { niceStep } from "@/features/visualizations-next/plot-ticks";
import type { Ancestry } from "@/lib/ancestry";
import type { PhewasTraitRow as PheWASRow } from "@/lib/pheweb/phewas";
import { isPValueUnderflow } from "@/lib/pvalues";

/**
 * Ordering of categories, labels and ids, in ONE named locale.
 *
 * `localeCompare` with no argument collates in the runtime's default locale.
 * This module used to run only on the server, where that is a constant; the
 * variant page now also runs it in the reader's browser, so a reader whose
 * locale collates differently (Swedish, Danish, Turkish...) would otherwise get
 * rows in a different order from the server-rendered HTML.
 */
const COLLATOR = new Intl.Collator("en");

function isSuppliedPValue(value: number | null): value is number {
  return value !== null;
}

function checkedProbability(value: number, trait: string, ancestry: Ancestry): number {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new TypeError(`PheWAS p-value for ${trait}/${ancestry} must be finite and between zero and one`);
  }
  return value;
}

function checkedNullableNumber(value: number | null, field: string): number | null {
  if (value !== null && !Number.isFinite(value)) {
    throw new TypeError(`${field} must be null or finite`);
  }
  return value;
}

function checkedCount(value: number | null | undefined, field: string): number | null {
  if (value === undefined || value === null) return null;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${field} must be null or a nonnegative safe integer`);
  }
  return value;
}

function categoryOf(row: PheWASRow): string {
  const category = row.category?.trim();
  return category ? category : "Uncategorized";
}

function labelOf(row: PheWASRow): string {
  const label = row.trait_label?.trim();
  return label ? label : row.trait;
}

function rowOrder(left: PheWASRow, right: PheWASRow): number {
  const leftCategory = categoryOf(left);
  const rightCategory = categoryOf(right);
  if (leftCategory === "Uncategorized" && rightCategory !== "Uncategorized") return 1;
  if (rightCategory === "Uncategorized" && leftCategory !== "Uncategorized") return -1;
  return COLLATOR.compare(leftCategory, rightCategory) || COLLATOR.compare(labelOf(left), labelOf(right)) || COLLATOR.compare(left.trait, right.trait);
}

function suppliedCount(row: PheWASRow, ancestries: readonly Ancestry[]): number {
  return ancestries.reduce(
    (count, ancestry) => count + Number(isSuppliedPValue(row.stats[ancestry].pval)),
    0,
  );
}

function hypothesisFrom(
  row: PheWASRow,
  ancestry: Ancestry,
  traitIndex: number,
): PhewasHypothesis | null {
  const source = row.stats[ancestry];
  if (!isSuppliedPValue(source.pval)) return null;
  const pval = checkedProbability(source.pval, row.trait, ancestry);
  const beta = checkedNullableNumber(source.beta, `${row.trait}/${ancestry} beta`);
  const se = checkedNullableNumber(source.se, `${row.trait}/${ancestry} se`);
  const af = checkedNullableNumber(source.af, `${row.trait}/${ancestry} af`);
  const maf = checkedNullableNumber(source.maf, `${row.trait}/${ancestry} maf`);
  const rawQ = pval <= 0 ? Number.POSITIVE_INFINITY : -Math.log10(pval);
  const atPValueFloor = isPValueUnderflow(pval) || rawQ >= PHEWAS_P_VALUE_FLOOR_Q;
  const numSamples = checkedCount(source.num_samples, `${row.trait}/${ancestry} num_samples`);
  const numCases = checkedCount(source.num_cases, `${row.trait}/${ancestry} num_cases`);
  const numControls = checkedCount(source.num_controls, `${row.trait}/${ancestry} num_controls`);
  /* PheWeb has exactly one row per (variant, series), so `trait` + `ancestry` is
     the whole identity of a hypothesis: there is no association id to carry. */
  return {
    ...(source.sourceTest !== undefined ? { sourceTest: source.sourceTest } : {}),
    trait: row.trait,
    traitLabel: labelOf(row),
    category: categoryOf(row),
    geneName: row.gene_name,
    consequence: row.consequence,
    ancestry,
    pval,
    q: Math.min(PHEWAS_P_VALUE_FLOOR_Q, rawQ),
    atPValueFloor,
    beta,
    se,
    af,
    maf,
    numSamples,
    ...(source.num_cases !== undefined ? { numCases } : {}),
    ...(source.num_controls !== undefined ? { numControls } : {}),
    traitIndex,
  };
}

function panelFor(ancestry: Ancestry, rows: readonly PheWASRow[]): PhewasPanelModel {
  const hypotheses = rows.flatMap((row, traitIndex) => {
    const hypothesis = hypothesisFrom(row, ancestry, traitIndex);
    return hypothesis ? [hypothesis] : [];
  });
  const denominator = hypotheses.length;
  return {
    ancestry,
    denominator,
    threshold: denominator > 0 ? PHEWAS_ALPHA / denominator : null,
    hypotheses,
  };
}

function niceLinearAxis(rawMaximum: number): { maximumQ: number; ticks: number[] } {
  const target = Math.max(2, rawMaximum * 1.03);
  const step = niceStep(target, 5);
  const maximumQ = Math.ceil(target / step) * step;
  const ticks = Array.from({ length: Math.round(maximumQ / step) + 1 }, (_, index) => index * step);
  return { maximumQ, ticks };
}

function upperBreakTicks(breakQ: number, maximumQ: number): number[] {
  const span = maximumQ - breakQ;
  const steps = [10, 20, 25, 50, 100];
  const step = steps.find((candidate) => span / candidate <= 3.5) ?? 100;
  const clearance = step * 0.4;
  const ticks: number[] = [];
  const first = Math.ceil((breakQ + clearance) / step) * step;
  for (let tick = first; tick <= maximumQ - clearance; tick += step) {
    ticks.push(tick);
  }
  return ticks;
}

/**
 * The y axis for a given tallest -log10 p: its break trigger, break position and
 * tick spacing in one place, so a view that rescales to a SUBSET of the family
 * (the plot's category zoom) applies the same axis rule as the full family.
 */
export function yAxisForMaximum(rawMaximum: number): PhewasYAxisModel {
  if (rawMaximum > AXIS_BREAK_TRIGGER_Q) {
    const maximumQ = Math.min(
      PHEWAS_P_VALUE_FLOOR_Q,
      Math.max(AXIS_BREAK_TRIGGER_Q + 1, Math.ceil(rawMaximum * 1.05)),
    );
    return {
      maximumQ,
      ticks: [...new Set([0, 5, 10, 15, 20, ...upperBreakTicks(AXIS_BREAK_Q, maximumQ), maximumQ])],
      breakQ: AXIS_BREAK_Q,
    };
  }
  const linear = niceLinearAxis(rawMaximum);
  return { ...linear, breakQ: null };
}

/**
 * The family a variant is tested in: every phenotype with a supplied result in at
 * least one ancestry, in plot order (category, then label, uncategorised last).
 * Each ancestry that supplied anything gets a panel counting only the phenotypes
 * supplied in THAT ancestry, so its Bonferroni denominator and threshold do not
 * depend on how many other ancestries tested the variant.
 *
 * `ancestries` is the release's strata in registry order: the panels come back in
 * that order, and every row's `stats` must have an entry for each.
 */
export function buildPhewasExactFamily(rows: readonly PheWASRow[], ancestries: readonly Ancestry[]): PhewasFamily {
  const duplicateTraits = new Set<string>();
  const seenTraits = new Set<string>();
  for (const row of rows) {
    if (seenTraits.has(row.trait)) duplicateTraits.add(row.trait);
    seenTraits.add(row.trait);
  }
  if (duplicateTraits.size > 0) {
    throw new TypeError(`PheWAS source contains duplicate traits: ${[...duplicateTraits].join(", ")}`);
  }
  const activeRows = rows.filter((row) => suppliedCount(row, ancestries) >= 1).sort(rowOrder);
  const panels = ancestries
    .map((ancestry) => panelFor(ancestry, activeRows))
    .filter((panel) => panel.denominator > 0);
  return { activeRows, panels, hypotheses: panels.flatMap((panel) => panel.hypotheses) };
}
