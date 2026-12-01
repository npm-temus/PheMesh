import "server-only";
import { buildResultSnapshot, type DatasetProvenance } from "@/lib/pheweb/provenance";
import type { Dataset } from "@/lib/datasets";
import type { GenomeBuild } from "@/lib/genomics/genome-build";
import { GENOME_WIDE_SIG, PEAK_PVAL_THRESHOLD } from "@/lib/constants";
import type { Locus } from "./locus";

/** Candidate lists have their own source and cap, independently of plot filters. */
export function candidateLociSnapshot(input: {
  dataset: Dataset | DatasetProvenance; genomeBuild: GenomeBuild; trait: string;
  group: { id: string; pooled: boolean; sourceCode: string | null };
  loci: readonly Locus[]; total: number; cap: number; scope: "source_rows" | "exact_eligible_rows";
}) {
  return buildResultSnapshot({ dataset: input.dataset,
    query: { family: "candidate-loci", trait: input.trait, genomeBuild: input.genomeBuild, group: input.group,
      thresholds: { candidate: PEAK_PVAL_THRESHOLD, genomeWide: GENOME_WIDE_SIG }, cap: input.cap, scope: input.scope },
    transformVersions: { loci: "candidate-loci-export-v2" },
    payload: { loci: input.loci, total: input.total, rowsSupplied: input.loci.length,
      completeness: input.loci.length < input.total ? "capped" : "complete_supplied_list" },
  });
}
