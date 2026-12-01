import { buildPhewasExactFamily } from "@/features/visualizations-next/phewas/view-model";
import type { Ancestry, AncestryInfo } from "@/lib/ancestry";
import type { PhewasTraitRow } from "@/lib/pheweb/phewas";

/**
 * Everything the variant page needs about the variant, as typed columns indexed
 * by the phenotype's position `t` (the x order of the plot: category, then label).
 *
 * The page has ONE view: every phenotype with a result in at least one ancestry,
 * and a panel for each ancestry that supplied any. Which phenotypes belong, the
 * per-ancestry denominators and the Bonferroni thresholds are NOT decided here.
 * They come from `buildPhewasExactFamily`, the same function the server-side
 * export route calls, so the page and the file it offers cannot disagree about
 * what "significant" means. This module only reshapes that answer
 * for per-point work (hit-testing, sorting, filtering).
 */

/** Pastel bands behind the plot and the category swatches. */
const CATEGORY_TINTS = ["#dce9f4", "#f8e5d5", "#dcefdc", "#eadff2", "#f4e4e7", "#e8e5d8"] as const;

export type FamilyPanel = Readonly<{
  ancestry: Ancestry;
  /** Phenotypes with a result in this ancestry: the Bonferroni denominator. */
  denominator: number;
  threshold: number | null;
}>;

/** One panel's values per phenotype. NaN means "no result supplied", never zero. */
export type FamilyColumns = Readonly<{
  p: Float64Array;
  beta: Float64Array;
  se: Float64Array;
  af: Float64Array;
  numSamples: Float64Array;
  numCases: Float64Array;
  numControls: Float64Array;
  /** -log10(p), capped at the p-value floor (323). */
  q: Float64Array;
  sig: Uint8Array;
  atFloor: Uint8Array;
}>;

export type FamilyCategory = Readonly<{
  index: number;
  name: string;
  tint: string;
}>;

/** What one ancestry's column header says about itself. `tested` is 0 when it supplied nothing. */
export type AncestrySummary = Readonly<{
  ancestry: Ancestry;
  tested: number;
  significant: number;
  threshold: number | null;
  /** Mean of the AF values the source actually supplied (the alternate allele's, not folded to the minor allele); null if it supplied none. */
  af: number | null;
}>;

export type FamilyView = Readonly<{
  n: number;
  /**
   * The release's strata, in registry order, with how to present each. A slot is a
   * position in this list; `panelOf` and `summaries` are indexed by it. It travels
   * with the view so everything that draws an ancestry reads its label, colour and
   * pooled flag from the same list the columns were decoded with.
   */
  ancestries: readonly AncestryInfo[];
  /** Ancestries that supplied at least one result, in `ancestries` order. */
  panels: readonly FamilyPanel[];
  cols: readonly FamilyColumns[];
  /** `ancestries` slot -> index into `panels`/`cols`, or -1 when that ancestry supplied nothing. */
  panelOf: readonly number[];
  /** One per `ancestries` slot, including the ancestries with nothing to show. */
  summaries: readonly AncestrySummary[];
  code: readonly string[];
  label: readonly string[];
  consequence: readonly (string | null)[];
  categoryOf: Int32Array;
  categories: readonly FamilyCategory[];
  /** Lower-cased "label code category", the table's search haystack. */
  haystack: readonly string[];
  indexOfCode: ReadonlyMap<string, number>;
  /** Strongest p across this phenotype's panels, and which panel it came from. */
  best: Float64Array;
  bestPanel: Uint8Array;
  /** Significant in at least one ancestry, against that ancestry's own threshold. */
  sig: Uint8Array;
  /** Phenotype positions by strongest p (ties by position). */
  ranked: Int32Array;
  /** Significant phenotypes in plot (x) order, for keyboard stepping. */
  sigByX: Int32Array;
  /** Distinct non-empty source test labels supplied across active hypotheses (e.g. ADD, ADD-CONDTL). */
  sourceTests: readonly string[];
  inCategory: readonly number[];
}>;

const NAN = Number.NaN;

function column(n: number): Float64Array {
  return new Float64Array(n).fill(NAN);
}

export function buildFamilyView(rows: readonly PhewasTraitRow[], ancestries: readonly AncestryInfo[]): FamilyView {
  const family = buildPhewasExactFamily(rows, ancestries.map((info) => info.id));
  const active = family.activeRows;
  const n = active.length;

  const code = active.map((row) => row.trait);
  const label = active.map((row) => row.trait);
  const categoryName = active.map(() => "Uncategorized");
  const seen = new Uint8Array(n);

  const panels: FamilyPanel[] = [];
  const cols: FamilyColumns[] = [];
  const sourceTestSet = new Set<string>();

  for (const panel of family.panels) {
    const columns: FamilyColumns = {
      p: column(n),
      beta: column(n),
      se: column(n),
      af: column(n),
      numSamples: column(n),
      numCases: column(n),
      numControls: column(n),
      q: column(n),
      sig: new Uint8Array(n),
      atFloor: new Uint8Array(n),
    };
    for (const hypothesis of panel.hypotheses) {
      const t = hypothesis.traitIndex;
      columns.p[t] = hypothesis.pval;
      columns.q[t] = hypothesis.q;
      if (hypothesis.beta !== null) columns.beta[t] = hypothesis.beta;
      if (hypothesis.se !== null) columns.se[t] = hypothesis.se;
      if (hypothesis.af !== null) columns.af[t] = hypothesis.af;
      if (hypothesis.numSamples !== null) columns.numSamples[t] = hypothesis.numSamples;
      if (hypothesis.numCases != null) columns.numCases[t] = hypothesis.numCases;
      if (hypothesis.numControls != null) columns.numControls[t] = hypothesis.numControls;
      if (hypothesis.sourceTest) sourceTestSet.add(hypothesis.sourceTest);
      columns.atFloor[t] = hypothesis.atPValueFloor ? 1 : 0;
      columns.sig[t] = panel.threshold !== null && hypothesis.pval < panel.threshold ? 1 : 0;
      if (!seen[t]) {
        seen[t] = 1;
        label[t] = hypothesis.traitLabel;
        categoryName[t] = hypothesis.category;
      }
    }
    panels.push({
      ancestry: panel.ancestry,
      denominator: panel.denominator,
      threshold: panel.threshold,
    });
    cols.push(columns);
  }

  // Rows arrive ordered by category, so each category is one contiguous run.
  const categories: FamilyCategory[] = [];
  const categoryOf = new Int32Array(n);
  for (let t = 0; t < n; t += 1) {
    if (categories.length === 0 || categories[categories.length - 1].name !== categoryName[t]) {
      categories.push({ index: categories.length, name: categoryName[t], tint: CATEGORY_TINTS[categories.length % CATEGORY_TINTS.length] });
    }
    categoryOf[t] = categories.length - 1;
  }

  const best = new Float64Array(n).fill(Number.POSITIVE_INFINITY);
  const bestPanel = new Uint8Array(n);
  const sig = new Uint8Array(n);
  const inCategory = new Array<number>(categories.length).fill(0);
  for (let t = 0; t < n; t += 1) {
    cols.forEach((columns, j) => {
      const p = columns.p[t];
      if (p === p && p < best[t]) {
        best[t] = p;
        bestPanel[t] = j;
      }
      if (columns.sig[t]) sig[t] = 1;
    });
    inCategory[categoryOf[t]] += 1;
  }

  const byStrength = (a: number, b: number) => (best[a] - best[b]) || a - b;
  const positions = Int32Array.from({ length: n }, (_, t) => t);
  const ranked = positions.slice().sort(byStrength);
  const sigByX = positions.filter((t) => sig[t] === 1);

  const panelOf = ancestries.map(({ id }) => panels.findIndex((panel) => panel.ancestry === id));
  const summaries = ancestries.map(({ id: ancestry }, slot): AncestrySummary => {
    const j = panelOf[slot];
    if (j < 0) return { ancestry, tested: 0, significant: 0, threshold: null, af: null };
    const columns = cols[j];
    let significant = 0;
    let afSum = 0;
    let afCount = 0;
    for (let t = 0; t < n; t += 1) {
      if (columns.sig[t]) significant += 1;
      const af = columns.af[t];
      if (af === af) {
        afSum += af;
        afCount += 1;
      }
    }
    return {
      ancestry,
      tested: panels[j].denominator,
      significant,
      threshold: panels[j].threshold,
      af: afCount > 0 ? afSum / afCount : null,
    };
  });

  return {
    n,
    ancestries,
    panels,
    cols,
    panelOf,
    summaries,
    code,
    label,
    consequence: active.map((row) => row.consequence),
    categoryOf,
    categories,
    haystack: active.map((_, t) => `${label[t]} ${code[t]} ${categoryName[t]}`.toLowerCase()),
    indexOfCode: new Map(code.map((value, t) => [value, t])),
    best,
    bestPanel,
    sig,
    ranked,
    sigByX,
    sourceTests: [...sourceTestSet].sort(),
    inCategory,
  };
}

export type Selection = Readonly<{
  /** Phenotype position. */
  t: number;
  /** The requested `focus` that has no result for any ancestry, if one was requested. */
  missingFocus: string | null;
}>;

/**
 * The inspected phenotype. A requested phenotype that has no result here is NOT
 * silently replaced: the strongest result is selected and the miss is reported,
 * so the reader is told the phenotype they asked for is absent.
 */
export function resolveSelection(view: FamilyView, focus: string | null): Selection | null {
  if (view.n === 0) return null;
  const requested = focus === null ? -1 : view.indexOfCode.get(focus) ?? -1;
  return {
    t: requested >= 0 ? requested : view.ranked[0],
    missingFocus: focus !== null && requested < 0 ? focus : null,
  };
}
