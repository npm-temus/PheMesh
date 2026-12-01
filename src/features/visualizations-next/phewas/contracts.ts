import type { Ancestry } from "@/lib/constants";
import type { PhewasTraitRow } from "@/lib/pheweb/phewas";

export const PHEWAS_ALPHA = 0.05;
export { P_VALUE_FLOOR_Q as PHEWAS_P_VALUE_FLOOR_Q } from "@/lib/constants";

/**
 * What a variant URL can say: which phenotype to open on. The page has ONE view of
 * a variant (every ancestry together), so there is nothing else to choose, and the
 * `ancestry` and `mode` parameters of the earlier page are neither read nor written.
 */
export type PhewasRequestedState = { focus?: string | null };

export type PhewasHypothesis = {
  sourceTest?: string | null;
  trait: string;
  traitLabel: string;
  category: string;
  geneName: string | null;
  consequence: string | null;
  ancestry: Ancestry;
  pval: number;
  q: number;
  atPValueFloor: boolean;
  beta: number | null;
  se: number | null;
  af: number | null;
  maf: number | null;
  numSamples: number | null;
  numCases?: number | null;
  numControls?: number | null;
  /** The phenotype's position in `PhewasFamily.activeRows`: category, then label. */
  traitIndex: number;
};

/**
 * One ancestry's results, tested against ITS OWN family: 0.05 divided by the
 * number of phenotypes it supplied a result for.
 */
export type PhewasPanelModel = {
  ancestry: Ancestry;
  denominator: number;
  threshold: number | null;
  hypotheses: readonly PhewasHypothesis[];
};

/**
 * Every phenotype with a result in at least one ancestry, and a panel for each
 * ancestry that supplied any. This is the one definition of the family: the page
 * reshapes it for per-point work and the export route writes it out, so the two
 * cannot disagree about which results are significant.
 */
export type PhewasFamily = {
  activeRows: readonly PhewasTraitRow[];
  panels: readonly PhewasPanelModel[];
  hypotheses: readonly PhewasHypothesis[];
};

export type PhewasYAxisModel = {
  maximumQ: number;
  ticks: readonly number[];
  breakQ: 20 | null;
};
