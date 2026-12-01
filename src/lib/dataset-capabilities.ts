import type { Dataset } from "./datasets";

/** Configured support; a validated result can still be missing or unavailable. */
export function datasetCapabilities(dataset: Dataset) {
  const genomic = dataset.genomeBuild !== null;
  const local = dataset.source === "local";
  const supportsInteractions =
    genomic &&
    dataset.source === "public" &&
    dataset.publicApi === "pheweb2" &&
    dataset.supportsInteractions !== false;
  const supportsTopHits =
    dataset.supportsTopHits ?? (local || (dataset.publicApi !== "finngen" && dataset.publicApi !== "remote_tabix"));
  return {
    exports: {
      summaryPoints: genomic,
      summaryRanges: genomic && !local,
      regionalRows: genomic,
      phewasRows: genomic,
      fullSeries: local && genomic,
    },
    annotations: { genes: genomic, recomb: genomic, catalog: genomic, ld: genomic },
    interactions: { phenotypeSummary: supportsInteractions },
    topHits: supportsTopHits,
    stratifiedGroups: local || dataset.publicApi === "pheweb2",
    comparisons: { additive: genomic },
    coverage: local ? "exact_eligible_rows" as const : "source_rows" as const,
  };
}
