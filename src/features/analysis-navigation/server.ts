import "server-only";
import type { Dataset } from "@/lib/datasets";
import { datasetCapabilities } from "@/lib/dataset-capabilities";
import { withDatasetData } from "@/lib/pheweb/dataset-context";
import { getTraitSeries } from "@/lib/pheweb/queries";
import { interactionAnalyses } from "@/lib/pheweb/pheweb2-source";

/** Preserve the group only when this phenotype has a declared interaction analysis for it. */
export async function resolveInteractionModeSelection(dataset: Dataset, trait: string, additiveGroup: string): Promise<{ group: string; term: string } | null> {
  if (!datasetCapabilities(dataset).interactions.phenotypeSummary) return null;
  try {
    const definitions = await interactionAnalyses(dataset, trait);
    const matching = definitions.filter((row) => row.stratum === additiveGroup).sort((a, b) => a.interaction.localeCompare(b.interaction));
    return matching[0] ? { group: matching[0].stratum, term: matching[0].interaction } : null;
  } catch {
    // An optional navigation hint must not take an already loaded additive page down.
    return null;
  }
}

/** A group with interaction results need not have an additive analysis of this phenotype. */
export async function resolveAdditiveModeGroup(dataset: Dataset, trait: string, interactionGroup: string): Promise<string | null> {
  if (!datasetCapabilities(dataset).interactions.phenotypeSummary) return null;
  try {
    return await withDatasetData(dataset, ["phenotypes"], async () => getTraitSeries(trait).some((series) => series.ancestry === interactionGroup) ? interactionGroup : null);
  } catch {
    return null;
  }
}
