import type { ComparisonResult, ComparisonStat } from "./contracts";
import type { FilteredManhattanSourceDto } from "@/lib/plots/source-contracts";
import { manhattanFixtureSource } from "@/features/visualizations-next/phenotype/manhattan/manhattan-fixture";
import { buildMiami, joinAssociations } from "./model";

export const COMPARISON_WINDOW = { chrom: "1", start: 1_000, end: 2_000 };
export const stat = (p: number, test = "ADD"): ComparisonStat => ({ p, beta: .2, se: .1, af: .2, maf: .2, n: null, test, genes: "GENE1", consequence: null });
export function sourceFixture(group: string): FilteredManhattanSourceDto {
  return { algorithmVersion: "test-v1", manhattan: { ...manhattanFixtureSource({ peaks: [{ pos: 1_100, variantId: "1:1100:A:G", recordId: "1:1100:A:G", pval: group === "group-a" ? 1e-9 : 1e-5, q: group === "group-a" ? 9 : 5, sourceTest: group === "group-a" ? "ADD" : "ADD-CONDTL", numSamples: group === "group-a" ? 100 : 200 }] }), trait: "t", ancestry: group }, filter: { frequencyBasis: "source_af", publicSummary: true, preset: "all:all", variantClass: "all", consequenceCategory: "all", consequenceAvailable: false, afBand: { id: "all", min: null, max: null, includeMax: null }, nullAfPolicy: "included", counts: { sourceVariants: 1, eligibleVariants: 1, excludedVariants: 0, eligibleDistinctLoci: 1, snvVariants: 1, indelVariants: 0, otherVariants: 0, sourceNullAfVariants: 1, eligibleNullAfVariants: 1 } } };
}
export function comparisonFixture(mode: "region" | "miami" = "region"): { -readonly [Key in keyof ComparisonResult]: ComparisonResult[Key] } {
  const sources = [sourceFixture("group-a"), sourceFixture("group-b")] as const;
  const miami = buildMiami(sources);
  const snapshot = { datasetId: "clsa", releaseId: "release-test", releaseKind: "live_fingerprint" as const, snapshotId: "snapshot-pair", sources: [] };
  return { datasetId: "clsa", genomeBuild: "GRCh38", traitLabel: "Trait", query: { mode, trait: "t", groups: ["group-a", "group-b"], window: mode === "region" ? COMPARISON_WINDOW : null }, coverage: mode === "region" ? "supplied_regional_rows" : "retained_manhattan_points", snapshot, geometry: mode === "miami" ? miami.geometry : null,
    panels: ["group-a", "group-b"].map((group, index) => ({ group, label: index === 0 ? "Group A" : "Group B", declared: true, identity: { datasetId: "clsa", genomeBuild: "GRCh38", trait: "t", groupId: group, sourceGroup: index === 0 ? "all.combined" : "european.female", effectKind: "additive", sourceTests: [index === 0 ? "ADD" : "ADD-CONDTL"], pooled: false }, status: "ready", snapshot: { ...snapshot, snapshotId: `snapshot-${group}` }, scope: "source_rows", miami: mode === "miami" ? miami.layers[index] : null, region: mode === "region" ? { status: "ready", trait: "t", ancestry: group, window: COMPARISON_WINDOW, count: 1, rows: [[1100, "A", "G", index === 0 ? 1e-9 : 1e-5, .2, .1, .2, "GENE1", null]], releaseId: "release-test", snapshotId: `snapshot-${group}` } : null })) as unknown as ComparisonResult["panels"],
    rows: joinAssociations([{ chrom: "1", pos: 1100, ref: "A", alt: "G", stat: stat(1e-9) }], [{ chrom: "1", pos: 1100, ref: "A", alt: "G", stat: stat(1e-5, "ADD-CONDTL") }]),
  };
}
