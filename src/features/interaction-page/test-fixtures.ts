import { association } from "@/lib/pheweb/public-model";
import type { InteractionPageData } from "./contracts";

export const INTERACTION_DATA: InteractionPageData = {
  datasetId: "clsa", datasetName: "CLSA", genomeBuild: "GRCh38", trait: "smoking", label: "Smoking",
  interaction: "sex", group: "all-combined", groupCode: "all.combined", groupLabel: "All ancestries · All sexes",
  sourceTest: "CUSTOM_GxSex", samples: 1000, definitions: [{ term: "sex", group: "all-combined", groupLabel: "All ancestries · All sexes" }],
  points: [association({ chrom: "1", pos: 100, ref: "A", alt: "G", pval: 1e-10, test: "CUSTOM_GxSex", beta: -1.5, sebeta: 0.2, af: 0.8, num_samples: 977, nearest_genes: "GENE1", consequence: "intron_variant" }),
    association({ chrom: "2", pos: 200, ref: "C", alt: "T", pval: 0, test: "CUSTOM_GxSex", beta: null, num_samples: null }),
    association({ chrom: "1", pos: 101, ref: "C", alt: "T", pval: 0.5, test: "CUSTOM_GxSex", beta: 0.03, nearest_genes: "GENE1" })],
  ranges: [{ chrom: "1", pos: 1500000, values: [3], extents: [[0.1, 2.5]] }],
  snapshotId: "snapshot-v1-test", releaseId: "public-live", releaseKind: "live_fingerprint", sources: [], expectedSourceChanged: false,
};
