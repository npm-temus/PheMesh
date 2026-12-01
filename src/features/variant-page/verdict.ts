import type { FamilyView } from "@/features/variant-page/family";
import { formatCount, formatExponent, plural } from "@/features/variant-page/format";
import { createAncestryLookup, joinNames, pooledNotIndependentSentence, type Ancestry } from "@/lib/ancestry";

/**
 * The rule every number on the page follows, stated once. "Pools" is as far as the
 * data goes about a pooled stratum such as All-mega: whether it is a meta-analysis
 * or one pooled regression is not established (see `pooled` in lib/ancestry.ts), so
 * the copy says neither. The second sentence is there only when the release has a
 * pooled stratum, and counts the strata it pools from the release itself.
 */
export function verdictRule(view: FamilyView, analysisGroups = false): string {
  if (view.ancestries.length === 1) {
    const panel = view.panels[0];
    if (panel?.threshold != null) {
      return `Bonferroni threshold: 0.05 ÷ ${formatCount(panel.denominator)} ${plural(panel.denominator, "phenotype", "phenotypes")} tested (p < ${formatExponent(panel.threshold)}).`;
    }
    return "Tested against the Bonferroni threshold (0.05 ÷ phenotypes tested).";
  }
  // PheWeb 2 pages carry the dataset-level overlap banner directly above the variant hero, so don't repeat it verbatim here.
  if (analysisGroups) return "Each analysis group is tested against its own Bonferroni threshold (0.05 ÷ phenotypes tested in it).";
  const independence = pooledNotIndependentSentence(createAncestryLookup(view.ancestries));
  return `Each ancestry is tested against its own Bonferroni threshold (0.05 ÷ phenotypes tested in it).${independence === "" ? "" : ` ${independence}`}`;
}

/** The nearest miss, shown when nothing passes: "No significant associations" is the common outcome for a variant. */
export type Closest = Readonly<{
  label: string;
  ancestry: Ancestry;
  /** How the ancestry is named on the page. */
  ancestryLabel: string;
  p: number;
  atFloor: boolean;
  threshold: number | null;
  singleCohort?: boolean;
}>;

export type Verdict = Readonly<{
  headline: string;
  closest: Closest | null;
  /** The rule the headline was reached by (`verdictRule`). */
  rule: string;
  /** The ancestries with nothing supplied, named as missing evidence; null when every one supplied something. */
  absent: string | null;
}>;

export function buildVerdict(view: FamilyView, analysisGroups = false): Verdict {
  const singleCohort = view.ancestries.length === 1;
  const significant = view.sigByX.length;
  const ancestries = createAncestryLookup(view.ancestries);
  const rule = verdictRule(view, analysisGroups);
  const group = analysisGroups ? "analysis group" : "ancestry";
  const absentNames = view.ancestries.filter((_ancestry, slot) => view.panelOf[slot] < 0).map((ancestry) => ancestry.label);
  const absent = absentNames.length > 0
    ? `${joinNames(absentNames)} ${absentNames.length === 1 ? "has" : "have"} no results for this variant: missing evidence, not a negative finding.`
    : null;

  if (view.n === 0) return { headline: "", closest: null, rule, absent };
  if (significant > 0) {
    return {
      headline: singleCohort
        ? `${formatCount(significant)} of ${formatCount(view.n)} ${plural(view.n, "phenotype is", "phenotypes are")} significant`
        : `${formatCount(significant)} of ${formatCount(view.n)} ${plural(view.n, "phenotype is", "phenotypes are")} significant in at least one ${group}`,
      closest: null,
      rule,
      absent,
    };
  }
  const top = view.ranked[0];
  const j = view.bestPanel[top];
  return {
    headline: singleCohort
      ? "No phenotype passes the Bonferroni threshold"
      : `No phenotype passes its ${group}’s threshold`,
    closest: {
      label: view.label[top],
      ancestry: view.panels[j].ancestry,
      ancestryLabel: ancestries.label(view.panels[j].ancestry),
      p: view.cols[j].p[top],
      atFloor: view.cols[j].atFloor[top] === 1,
      threshold: view.panels[j].threshold,
      ...(singleCohort ? { singleCohort: true } : {}),
    },
    rule,
    absent,
  };
}

/** What a screen reader hears when the selection moves: which phenotype, and where it passes. */
export function describeSelection(view: FamilyView, t: number, analysisGroups = false): string {
  const singleCohort = view.ancestries.length === 1;
  const ancestries = createAncestryLookup(view.ancestries);
  const passing = view.panels
    .filter((_panel, j) => view.cols[j].sig[t] === 1)
    .map((panel) => ancestries.label(panel.ancestry));
  if (singleCohort) {
    return `Selected ${view.label[t]}: ${passing.length > 0 ? "significant" : "not significant"}.`;
  }
  return `Selected ${view.label[t]}: ${passing.length > 0 ? `significant in ${joinNames(passing)}` : `not significant in any ${analysisGroups ? "analysis group" : "ancestry"}`}.`;
}
