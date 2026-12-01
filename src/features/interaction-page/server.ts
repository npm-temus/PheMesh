import "server-only";

import type { Dataset } from "@/lib/datasets";
import { datasetCapabilities } from "@/lib/dataset-capabilities";
import { chromosomeLengths } from "@/lib/genomics/genome-build";
import { interactionAnalyses, interactionManhattanPlot } from "@/lib/pheweb/pheweb2-source";
import { PublicSourceError } from "@/lib/pheweb/public-http";
import { InvalidPublicData } from "@/lib/pheweb/public-model";
import { buildResultSnapshot, captureProvenance } from "@/lib/pheweb/provenance";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";
import type { InteractionPageResult } from "./contracts";

export function scalarInteractionParam(params: SearchParamRecord, key: string, maximum = 128): string | null | undefined {
  const value = params[key];
  if (value === undefined) return null;
  if (typeof value !== "string" || !value || value.length > maximum || /[\u0000-\u001f\u007f]/u.test(value)) return undefined;
  return value;
}

export async function loadInteractionPage(
  dataset: Dataset,
  trait: string,
  params: SearchParamRecord,
  options?: { signal?: AbortSignal },
): Promise<InteractionPageResult> {
  if (!datasetCapabilities(dataset).interactions.phenotypeSummary || !dataset.genomeBuild) {
    return { status: "unsupported", message: "This dataset does not supply a verified interaction phenotype API with a confirmed genome build." };
  }
  const term = scalarInteractionParam(params, "term", 64);
  const group = scalarInteractionParam(params, "group", 128);
  const expected = scalarInteractionParam(params, "snapshot", 96);
  if (term === undefined || group === undefined || expected === undefined) {
    return { status: "invalid_selection", message: "The interaction analysis selection is invalid. Choose an analysis from the interaction directory." };
  }
  const signal = options?.signal;
  return captureProvenance(async (): Promise<InteractionPageResult> => {
    let definitions;
    try { definitions = signal ? await interactionAnalyses(dataset, trait, signal) : await interactionAnalyses(dataset, trait); }
    catch (error) {
      if (error instanceof PublicSourceError && error.reason === "not_found") return { status: "not_supplied", message: "The source does not supply interaction analyses for this phenotype." };
      throw error;
    }
    const available = [...definitions].sort((a, b) => a.interaction.localeCompare(b.interaction) || a.stratification.localeCompare(b.stratification));
    const selected = available.find((row) => (term === null || row.interaction === term) && (group === null || row.stratum === group));
    if (!selected) return { status: term || group ? "invalid_selection" : "not_supplied", message: "The requested interaction term and analysis group are not supplied for this phenotype." };
    let result;
    try { result = signal ? await interactionManhattanPlot(dataset, selected, signal) : await interactionManhattanPlot(dataset, selected); }
    catch (error) {
      if (error instanceof PublicSourceError && error.reason === "not_found") return { status: "not_supplied", message: "The source declares this interaction analysis but does not supply a compatible Manhattan summary." };
      throw error;
    }
    const lengths = chromosomeLengths(dataset.genomeBuild!);
    for (const point of result.plot.variants) {
      if (!point.chrom || point.pos === null || point.pos > (lengths[point.chrom] ?? 0)) throw new InvalidPublicData();
    }
    for (const range of result.plot.bins) {
      // A terminal bin's centre can lie beyond the last genomic coordinate.
      if (!lengths[range.chrom]) throw new InvalidPublicData();
    }
    const snapshot = buildResultSnapshot({ dataset,
      query: { family: "interaction-manhattan", effectKind: "interaction", trait, term: selected.interaction, group: selected.stratification, sourceTest: result.sourceTest },
      transformVersions: { interaction: "pheweb2-interaction-summary-v1" },
      payload: { definition: selected, plot: result.plot },
    });
    return { status: "ready", data: {
      datasetId: dataset.id, datasetName: dataset.name, genomeBuild: dataset.genomeBuild!,
      trait, label: selected.label ?? trait,
      interaction: selected.interaction, group: selected.stratum, groupCode: selected.stratification, groupLabel: selected.groupLabel,
      sourceTest: result.sourceTest, samples: selected.samples,
      definitions: available.map((row) => ({ term: row.interaction, group: row.stratum, groupLabel: row.groupLabel,
        samples: row.samples, bestP: row.pval })),
      points: result.plot.variants, ranges: result.plot.bins,
      snapshotId: snapshot.snapshotId, releaseId: snapshot.releaseId, releaseKind: snapshot.releaseKind, sources: snapshot.sources,
      expectedSourceChanged: expected !== null && expected !== snapshot.snapshotId,
    } };
  });
}
