import type { GenomeBuild } from "@/lib/genomics/genome-build";
import type { ResultSnapshot } from "@/lib/pheweb/provenance";
import type { PublicBin } from "@/lib/pheweb/public-model";
import type { RegionRowsResponse, RegionWindow } from "@/features/regional-page/contracts";
import type { ManhattanBandModel, ManhattanSourcePoint } from "@/features/visualizations-next/phenotype/manhattan/contracts";

export type ComparisonQuery = Readonly<{ mode: "region" | "miami"; trait: string; groups: readonly [string, string]; window: RegionWindow | null }>;
export type AdditiveSeriesIdentity = Readonly<{
  datasetId: string; genomeBuild: GenomeBuild; trait: string; groupId: string; sourceGroup: string | null;
  effectKind: "additive"; sourceTests: readonly string[]; pooled: boolean | null;
}>;
export type ComparisonStat = Readonly<{ p: number; beta: number | null; se: number | null; af: number | null; maf: number | null; n: number | null; test: string | null; genes: string; consequence: string | null }>;
export type JoinedAssociation = Readonly<{ id: string; chrom: string; pos: number; ref: string; alt: string; stats: readonly [ComparisonStat | null, ComparisonStat | null] }>;
export type MiamiPoint = ManhattanSourcePoint & Readonly<{ x: number; y: number }>;
export type MiamiLayer = Readonly<{ points: readonly MiamiPoint[]; densityPacked: string; densityBinBp: number; summaryRanges: readonly PublicBin[]; retained: number; tested: number | null }>;
export type MiamiGeometry = Readonly<{ width: 1200; height: 720; left: 60; right: 1180; topZero: 330; bottomZero: 390; halfHeight: 280; qMax: number; bands: readonly ManhattanBandModel[] }>;
export type ComparisonPanel = Readonly<{
  group: string; label: string; declared: boolean; identity: AdditiveSeriesIdentity;
}> & (
  | Readonly<{ status: "ready" | "empty"; snapshot: ResultSnapshot; scope: "source_rows" | "exact_eligible_rows" | "displayed_subset"; region: RegionRowsResponse | null; miami: MiamiLayer | null }>
  | Readonly<{ status: "unavailable"; code: string }>
);
export type ComparisonResult = Readonly<{
  query: ComparisonQuery; datasetId: string; genomeBuild: GenomeBuild; traitLabel: string;
  panels: readonly [ComparisonPanel, ComparisonPanel]; rows: readonly JoinedAssociation[];
  geometry: MiamiGeometry | null; snapshot: ResultSnapshot;
  coverage: "supplied_regional_rows" | "retained_manhattan_points";
}>;
