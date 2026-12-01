import type { RegionGene } from "@/features/regional-page/contracts";

/**
 * The GENCODE biotypes LocusZoom's genes panel shows by default, which it labels
 * "Coding genes & rRNA" (`genes_layer_filtered` in LocusZoom 0.13): genes of
 * generally known function, and none of the pseudogenes and fragments that would
 * crowd a window. "All features" lifts the filter.
 */
const CODING_TYPES: ReadonlySet<string> = new Set([
  "protein_coding",
  "IG_C_gene", "IG_D_gene", "IG_J_gene", "IG_V_gene",
  "TR_C_gene", "TR_D_gene", "TR_J_gene", "TR_V_gene",
  "rRNA", "Mt_rRNA", "Mt_tRNA",
]);

/** A gene with no biotype (the local list has none) is kept: it cannot be shown to be something to hide. */
export function isCodingGene(gene: Pick<RegionGene, "type">): boolean {
  return gene.type === null || CODING_TYPES.has(gene.type);
}

export type PlacedGene = Readonly<{
  gene: RegionGene;
  row: number;
  /**
   * Where the label is centred, in base pairs. The middle of the part of the gene
   * that is in view, held far enough in from the view's edges for the whole label
   * to show. A gene that runs past an edge is labelled where it can be read, and
   * the layout below packs it THERE: a label placed after the rows were chosen
   * is what printed two names over each other at the left edge.
   */
  labelBp: number;
}>;

export type GeneLayout = Readonly<{
  placed: readonly PlacedGene[];
  /**
   * Rows the genes in view use, which is how tall the track has to be (every gene counts when there is no `view`). The
   * margin a drag can reveal does not: a dense neighbour just off the edge (the T-cell receptor locus is 86 genes in
   * 500 kb) would leave tens of empty rows under a quiet view. A gene that slides in from the margin during a drag, into
   * a row below this count, is not drawn until the pan is committed and the layout is made again.
   */
  rows: number;
}>;

/**
 * Rows for a gene track: each gene takes the first row where it, and its label,
 * clear everything already there.
 *
 * Worked in base pairs, not pixels, from the pixels-per-base of the view the
 * layout is made for. That is the point of the shape: a pan moves every gene by
 * the same amount and so changes no row, and only a zoom, which changes how much
 * label fits, recomputes them. A track that re-packed on every drag frame would
 * shuffle genes between rows under the pointer.
 *
 * A gene's footprint is its span, widened to `minWidthPx`, or its label centred
 * on it if that is wider, plus `gapPx`. With a `view`, a gene that overlaps it is
 * measured by its visible part and its label is kept inside the view (see
 * `PlacedGene.labelBp`); one wholly outside it, such as the margin a drag
 * can reveal, keeps its true position.
 */
export function packGenes(
  genes: readonly RegionGene[],
  options: Readonly<{
    bpPerPx: number;
    minWidthPx: number;
    gapPx: number;
    labelWidthPx: (name: string) => number;
    view?: Readonly<{ start: number; end: number }>;
  }>,
): GeneLayout {
  const { bpPerPx, minWidthPx, gapPx, labelWidthPx, view } = options;
  const ordered = [...genes].sort((a, b) => a.start - b.start || b.end - a.end || a.name.localeCompare(b.name));
  const isInView = (gene: RegionGene): boolean => view !== undefined && gene.end >= view.start && gene.start <= view.end;
  // Pack in-view genes before off-view margin genes so dense left-margin clusters whose labels
  // extend across `view.start` can never push in-view genes down into blank top rows.
  const packOrder = view === undefined
    ? ordered
    : [...ordered.filter(isInView), ...ordered.filter((gene) => !isInView(gene))];
  const rowIntervals: Array<Array<readonly [number, number]>> = [];
  const placed: PlacedGene[] = [];
  let rows = 0;
  for (const gene of packOrder) {
    const labelBp = labelWidthPx(gene.name) * bpPerPx;
    const inView = isInView(gene);
    let start = gene.start;
    let end = gene.end;
    if (inView && view !== undefined) {
      start = Math.max(gene.start, view.start);
      end = Math.min(gene.end, view.end);
    }
    const widthBp = Math.max(end - start + 1, minWidthPx * bpPerPx);
    let centre = (start + end) / 2;
    if (inView && view !== undefined) {
      const lowest = view.start + labelBp / 2;
      const highest = view.end - labelBp / 2;
      if (lowest <= highest) centre = Math.min(highest, Math.max(lowest, centre));
    }
    const left = Math.min(start, centre - labelBp / 2, centre - widthBp / 2);
    const right = Math.max(end, centre + labelBp / 2, centre + widthBp / 2) + gapPx * bpPerPx;
    let row = rowIntervals.findIndex((intervals) => intervals.every(([l, r]) => r <= left || right <= l));
    if (row === -1) {
      row = rowIntervals.length;
      rowIntervals.push([]);
    }
    rowIntervals[row].push([left, right]);
    placed.push({ gene, row, labelBp: centre });
    if (view === undefined || inView) rows = Math.max(rows, row + 1);
  }
  return { placed, rows };
}
