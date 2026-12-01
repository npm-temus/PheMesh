import { CHROM_ORDER, chromRank } from "@/lib/constants";
import { canonicalVariantId } from "@/lib/variants";
import { packDensityCells } from "@/features/visualizations-next/phenotype/manhattan/density-codec";
import { P_VALUE_FLOOR_Q, positionX } from "@/features/visualizations-next/phenotype/manhattan/contracts";
import type { FilteredManhattanSourceDto } from "@/lib/plots/source-contracts";
import type { ComparisonStat, JoinedAssociation, MiamiGeometry, MiamiLayer } from "./contracts";

const AUTOSOMES = new Set<string>(CHROM_ORDER.slice(0, 22));
const BAND_GAP = 3;

/**
 * p = 0, or a p whose −log10 reaches the plotted floor: what the comparison labels "≤ 1e−323". Narrower than
 * `isAtPValueFloor`, which also counts the subnormal range (that range is labelled separately).
 */
export function isPAtNumericFloor(p: number): boolean {
  return Number.isFinite(p) && (p === 0 || (p > 0 && -Math.log10(p) >= P_VALUE_FLOOR_Q));
}

export type JoinInput = Readonly<{ chrom: string; pos: number; ref: string; alt: string; stat: ComparisonStat }>;

/** Never collapse duplicate variant/model rows from one source into a single estimate. */
export function assertDistinctVariants(rows: readonly JoinInput[]): void {
  const seen = new Set<string>();
  for (const row of rows) {
    const id = canonicalVariantId(row);
    if (seen.has(id)) throw new TypeError("A comparison source supplied duplicate variant/model rows");
    seen.add(id);
  }
}

/** Only full, same-assembly variant identities join. Missing cells remain absent. */
export function joinAssociations(left: readonly JoinInput[], right: readonly JoinInput[]): JoinedAssociation[] {
  const joined = new Map<string, { chrom: string; pos: number; ref: string; alt: string; stats: [ComparisonStat | null, ComparisonStat | null] }>();
  for (const [slot, rows] of [left, right].entries()) for (const row of rows) {
    const id = canonicalVariantId(row);
    const existing = joined.get(id) ?? { chrom: row.chrom, pos: row.pos, ref: row.ref, alt: row.alt, stats: [null, null] };
    if (existing.stats[slot] !== null) throw new TypeError("A comparison source supplied duplicate variant/model rows");
    existing.stats[slot] = row.stat;
    joined.set(id, existing);
  }
  return [...joined].map(([id, row]) => ({ id, ...row })).sort((a, b) => chromRank(a.chrom) - chromRank(b.chrom) || a.pos - b.pos || a.id.localeCompare(b.id));
}

export function miamiY(geometry: MiamiGeometry, side: number, q: number): number {
  const magnitude = Math.min(P_VALUE_FLOOR_Q, Math.max(0, q)) / geometry.qMax * geometry.halfHeight;
  return side === 0 ? geometry.topZero - magnitude : geometry.bottomZero + magnitude;
}

/** Both complete source DTOs determine ONE chromosome map and ONE magnitude scale. */
export function buildMiami(sources: readonly [FilteredManhattanSourceDto | null, FilteredManhattanSourceDto | null]): { geometry: MiamiGeometry; layers: readonly [MiamiLayer | null, MiamiLayer | null] } {
  const supplied = sources.filter((source) => source !== null);
  if (supplied.length === 2 && supplied[0].manhattan.genomeBuild !== supplied[1].manhattan.genomeBuild) throw new TypeError("Comparison assemblies differ");
  const lengths = new Map<string, number>();
  const present = new Set<string>();
  const declaredAutosomes = new Set<string>();
  let qMax = 10;
  for (const source of supplied) {
    for (const { name, length } of source.manhattan.chromosomes) {
      if (lengths.has(name) && lengths.get(name) !== length) throw new TypeError("Comparison chromosome assemblies differ");
      lengths.set(name, length);
      if (AUTOSOMES.has(name)) declaredAutosomes.add(name);
    }
    for (const point of [...source.manhattan.peaks, ...source.manhattan.unbinned]) { present.add(point.chrom); qMax = Math.max(qMax, Math.min(P_VALUE_FLOOR_Q, point.q)); }
    for (const bin of source.manhattan.densityBins) { present.add(bin.chrom); qMax = Math.max(qMax, Math.min(P_VALUE_FLOOR_Q, bin.qMax)); }
    for (const bin of source.manhattan.summaryBins ?? []) {
      present.add(bin.chrom);
      for (const q of bin.values) qMax = Math.max(qMax, Math.min(P_VALUE_FLOOR_Q, q));
      for (const [, hi] of bin.extents) qMax = Math.max(qMax, Math.min(P_VALUE_FLOOR_Q, hi));
    }
  }
  const included = declaredAutosomes.size > 0
    ? new Set([...declaredAutosomes, ...present])
    : present;
  const names = [...included].sort((left, right) => chromRank(left) - chromRank(right) || left.localeCompare(right));
  const total = names.reduce((sum, name) => sum + (lengths.get(name) ?? 0), 0);
  let cursor = 60;
  const bands = names.length === 0 ? [] : names.map((chrom, index) => {
    const length = lengths.get(chrom);
    if (!length || !Number.isFinite(length) || length <= 0) throw new TypeError("Missing comparison chromosome length");
    const width = (1120 - Math.max(0, names.length - 1) * BAND_GAP) * length / total;
    const rank = chromRank(chrom);
    const parity = rank < CHROM_ORDER.length ? rank % 2 : index % 2;
    const band = { chrom, length, x0: cursor, x1: cursor + width, labelX: cursor + width / 2, color: parity ? "#78a6c8" : "#234f86" };
    cursor = band.x1 + BAND_GAP;
    return band;
  });
  const bandByChrom = new Map(bands.map((band) => [band.chrom, band]));
  const geometry: MiamiGeometry = { width: 1200, height: 720, left: 60, right: 1180, topZero: 330, bottomZero: 390, halfHeight: 280, qMax, bands };
  const x = (chrom: string, pos: number) => {
    const band = bandByChrom.get(chrom);
    if (!band) throw new TypeError("Missing comparison chromosome band");
    return positionX(band, pos);
  };
  const layers = sources.map((source, side): MiamiLayer | null => {
    if (!source) return null;
    const dto = source.manhattan;
    const points = [...dto.peaks, ...dto.unbinned].map((point) => ({ ...point, x: x(point.chrom, point.pos), y: miamiY(geometry, side, point.q) }));
    return { points, densityPacked: packDensityCells(dto.densityBins.map((bin) => ({ chrom: bin.chrom, x: x(bin.chrom, (bin.start + bin.end) / 2), y: miamiY(geometry, side, (bin.qMin + bin.qMax) / 2), count: bin.count, opacity: Math.min(.65, .1 + Math.log10(1 + bin.count) / 8), color: bandByChrom.get(bin.chrom)!.color })), bands), densityBinBp: dto.parameters.positionBinBp, summaryRanges: dto.summaryBins ?? [], retained: points.length, tested: source.filter.publicSummary ? null : dto.counts.testedVariants };
  });
  return { geometry, layers: [layers[0], layers[1]] };
}
