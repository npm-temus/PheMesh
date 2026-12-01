import type { VisualizationWarning } from "@/features/visualizations-next/contracts";
import type { FilteredSelection } from "@/features/visualizations-next/phenotype/filtered/contracts";

/**
 * The line under the plot's title: what stratum, and how much of it the current
 * filters leave. At the default preset nothing is filtered, so it names the
 * count of variants plotted rather than the meaningless "N of N match".
 */
export function plotSubtitle(
  ancestryLabel: string,
  filter: Pick<FilteredSelection, "preset" | "consequenceCategory" | "counts" | "publicSummary">,
  formatCount: (value: number) => string,
): string {
  const { sourceVariants, eligibleVariants } = filter.counts;
  if (filter.publicSummary) {
    return `${ancestryLabel} · ${formatCount(sourceVariants)} reported ${sourceVariants === 1 ? "variant" : "variants"} · precomputed summary`;
  }
  if (filter.preset === "all:all" && filter.consequenceCategory === "all") {
    return `${ancestryLabel} · ${formatCount(sourceVariants)} variants`;
  }
  return `${ancestryLabel} · ${formatCount(eligibleVariants)} of ${formatCount(sourceVariants)} variants match the filters`;
}

/** Leading label for a plot metadata warning banner, avoiding duplicate prefixes. */
export function plotWarningHeading(warning: VisualizationWarning): string | null {
  if (warning.code === "partial_genome_coverage" && !/^partial genome coverage\b/i.test(warning.message.trim())) {
    return "Partial genome coverage:";
  }
  return null;
}
