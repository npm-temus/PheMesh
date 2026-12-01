import { chromosomeLengths } from "@/lib/genomics/genome-build";
import { canonicalVariantId } from "@/lib/variants";
import { buildManhattanModel } from "@/features/visualizations-next/phenotype/manhattan/manhattan-model";
import type { ManhattanPointModel, ManhattanSourcePoint } from "@/features/visualizations-next/phenotype/manhattan/contracts";
import { isAtFloor, qOf, type Locus } from "@/features/phenotype-page/locus";
import { publicLabels } from "@/lib/pheweb/public-model";
import type { InteractionPageData } from "./contracts";

/** Reuse chart geometry while retaining the separate interaction model boundary. */
export function interactionPresentation(data: InteractionPageData) {
  const rows = data.points.map((source) => {
    const locus: Locus = {
      id: canonicalVariantId({ chrom: source.chrom!, pos: source.pos!, ref: source.ref!, alt: source.alt! }),
      chrom: source.chrom!, pos: source.pos!, ref: source.ref!, alt: source.alt!,
      rsids: publicLabels(source.rsids), genes: publicLabels(source.genes), p: source.pval!, q: qOf(source.pval!), atFloor: isAtFloor(source.pval!),
      beta: source.beta, se: source.se, af: source.af, maf: source.maf, sig: source.numSignificantInPeak,
      isLocus: false,
    };
    return { locus, source };
  });
  const sourceById = new Map(rows.map(({ locus, source }) => [locus.id, source]));
  rows.sort((a, b) => a.locus.p - b.locus.p || a.locus.id.localeCompare(b.locus.id));
  const loci = rows.map(({ locus }) => locus);
  const points: ManhattanSourcePoint[] = rows.map(({ locus, source }) => ({
    recordId: `interaction:${data.interaction}:${data.group}:${data.sourceTest ?? "unspecified"}:${locus.id}`,
    associationId: null, variantId: locus.id, chrom: locus.chrom, pos: locus.pos, ref: locus.ref, alt: locus.alt,
    rsids: locus.rsids, nearestGenes: locus.genes, geneName: locus.genes[0] ?? null, consequence: source.consequence ?? null,
    pval: locus.p, q: locus.q, beta: locus.beta, se: locus.se, af: locus.af, maf: locus.maf,
    sourceTest: data.sourceTest, numSamples: source.samples ?? null, isPeak: source.peak ?? false,
    significantInPeak: locus.sig,
  }));
  const peaks = points.filter((point) => point.isPeak);
  const unbinned = points.filter((point) => !point.isPeak);
  const built = buildManhattanModel({
    recordUnit: "association_records", releaseId: data.releaseId, genomeBuild: data.genomeBuild,
    trait: data.trait, ancestry: data.group, summaryBins: data.ranges,
    chromosomes: Object.entries(chromosomeLengths(data.genomeBuild)).map(([name, length]) => ({ name, length })),
    parameters: { peakAlgorithmVersion: "public-source-interaction-reported", positionBinBp: 3_000_000, qBuckets: [] },
    // Renderer reconciliation describes the supplied points only. Never display
    // these counts as the number of variants tested by the interaction GWAS.
    counts: { testedVariants: points.length, binnedVariants: 0, displayedPeaks: peaks.length, displayedUnbinned: unbinned.length,
      representatives: peaks.length, secondaryRepresentatives: peaks.length, genomeWideRepresentatives: 0 },
    peaks, unbinned, densityBins: [],
  }, { focus: loci[0]?.id ?? null });
  const safePoint = (point: ManhattanPointModel): ManhattanPointModel => ({ ...point,
    isGenomeWideSignificant: false, isPeakCandidate: false,
    color: built.bands.find((band) => band.chrom === point.chrom)?.color ?? point.color });
  const suppliedPoints = built.points.map(safePoint);
  // Interaction navigation includes every supplied row. Additive peak clustering
  // and significance flags do not define an interaction testing family.
  return { loci, sourceById, model: { ...built, points: suppliedPoints, selectedPoint: built.selectedPoint ? safePoint(built.selectedPoint) : null } };
}
