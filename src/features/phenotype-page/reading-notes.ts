import { CANDIDATE_TEXT, GENOME_WIDE_TEXT } from "@/features/phenotype-page/answer";
import { joinNames, pooledNotIndependentSentence, type AncestryLookup } from "@/lib/ancestry";

export type ReadingNote = Readonly<{ heading: string; body: string }>;

/**
 * Each note states a rule the page actually follows; none is decoration.
 * "Pools" is as far as the data goes about a pooled stratum such as All-mega:
 * whether it is a meta-analysis or one pooled regression is not established (see
 * `pooled` in lib/ancestry.ts), so the copy does not say either. The two notes that
 * name a pooled stratum are built from the release's own, and say nothing about
 * pooling when it has none.
 */
export function howToReadNotes(ancestries: AncestryLookup, publicSummary = false): readonly ReadingNote[] {
  if (publicSummary) return [
    { heading: "Genome-wide vs candidate", body: `Genome-wide significance is p ≤ ${GENOME_WIDE_TEXT}; candidate status uses p ≤ ${CANDIDATE_TEXT}. Loci are reported by the source study.` },
    { heading: "Source summaries", body: "The plot combines individually reported variants with precomputed ranges. The table contains source-reported candidate peaks; the summary can omit other variants and loci." },
    { heading: "Study cohort", body: "Results describe the selected study cohort. Sample sizes and coverage can vary between phenotypes; a missing result is not a negative finding." },
    { heading: "Inflation (λGC)", body: "The median-quantile value and the number of tested variants are shown when supplied by the study’s QQ summary." },
    { heading: "Interpretation", body: "Association does not establish causation. Nearest genes describe position; missing effects, frequencies and annotations remain unreported." },
  ];
  const independence = pooledNotIndependentSentence(ancestries, "group");
  const pooledNames = joinNames(ancestries.pooled.map((entry) => entry.label));
  return [
    { heading: "Genome-wide vs candidate", body: `Genome-wide loci reach p ≤ ${GENOME_WIDE_TEXT}. Candidate loci reach p ≤ ${CANDIDATE_TEXT}, the threshold at which locus detection opens; counts are labeled with the threshold that produced them.` },
    { heading: "One row per locus", body: "Each row is a locus’s strongest association. “Sig. in locus” counts its genome-wide-significant variants. Plot filters do not change this table." },
    { heading: "Strata differ in size", body: `Sample sizes and case/control counts are shown when supplied. A weaker result in a smaller stratum may reflect power rather than biology${independence === "" ? "." : `, and ${independence}`}` },
    { heading: "Missing is not null", body: "“Not analyzed in this release” means the stratum was never run. “No association returned” means it was analyzed but carries no result. Neither is a negative finding." },
    { heading: "Inflation (λGC)", body: `λ is the median-quantile value over the variants served. The supplied p-values carry only two or three significant figures, so it takes just a few repeated values across the release: read it as near 1 or not near 1.${pooledNames === "" ? "" : ` For ${pooledNames} it may be ~1 by construction if the upstream analysis already corrected for inflation.`}` },
    { heading: "Interpretation", body: "A small p-value means the association is unlikely under the null, not that the variant causes the trait. Nearest genes describe position. Consequence annotations appear only when supplied by the source." },
  ];
}
