import { describe, expect, it } from "vitest";
import type { RegionGene } from "@/features/regional-page/contracts";
import { isCodingGene, packGenes } from "@/features/regional-page/gene-layout";

const gene = (name: string, start: number, end: number, type: string | null = "protein_coding"): RegionGene => ({
  id: null, name, type, start, end, strand: "+", exons: [], transcriptId: null, linked: true,
});

const options = { bpPerPx: 1_000, minWidthPx: 4, gapPx: 6, labelWidthPx: (name: string) => name.length * 6.5 };

describe("isCodingGene", () => {
  it("keeps what LocusZoom's default filter keeps", () => {
    for (const type of ["protein_coding", "IG_V_gene", "TR_C_gene", "rRNA", "Mt_tRNA"]) expect(isCodingGene({ type })).toBe(true);
    for (const type of ["lncRNA", "unprocessed_pseudogene", "TEC", "ribozyme", "miRNA"]) expect(isCodingGene({ type })).toBe(false);
  });

  it("keeps a gene whose biotype is not known, since the local list carries none", () => {
    expect(isCodingGene({ type: null })).toBe(true);
  });
});

describe("packGenes", () => {
  it("puts genes that do not touch on one row", () => {
    const layout = packGenes([gene("AAA", 0, 20_000), gene("BBB", 200_000, 220_000)], options);
    expect(layout.rows).toBe(1);
    expect(layout.placed.map((entry) => entry.row)).toEqual([0, 0]);
  });

  it("stacks overlapping genes", () => {
    const layout = packGenes([gene("AAA", 0, 100_000), gene("BBB", 50_000, 150_000), gene("CCC", 120_000, 180_000)], options);
    expect(layout.rows).toBe(2);
    const rowOf = (name: string) => layout.placed.find((entry) => entry.gene.name === name)!.row;
    expect(rowOf("AAA")).toBe(0);
    expect(rowOf("BBB")).toBe(1);
    expect(rowOf("CCC")).toBe(0);
  });

  it("counts a label's width, so two close genes with long names do not share a row", () => {
    const close = [gene("LONGGENENAME1", 0, 2_000), gene("LONGGENENAME2", 40_000, 42_000)];
    expect(packGenes(close, options).rows).toBe(2);
    expect(packGenes(close, { ...options, labelWidthPx: () => 0 }).rows).toBe(1);
  });

  it("widens a gene narrower than the minimum, and so gives it room", () => {
    // 20 px apart at 1,000 bp per pixel; each is drawn 8 px wide and centred on itself.
    const tiny = [gene("A", 0, 10), gene("B", 20_000, 20_010)];
    const bare = { ...options, labelWidthPx: () => 0, minWidthPx: 8 };
    expect(packGenes(tiny, { ...bare, gapPx: 0 }).rows).toBe(1);
    expect(packGenes(tiny, { ...bare, gapPx: 14 }).rows).toBe(2);
  });

  it("has no row limit: every stacked gene gets a row and none is left out", () => {
    const stacked = Array.from({ length: 40 }, (_, i) => gene(`G${i}`, 0, 100_000));
    const layout = packGenes(stacked, options);
    expect(layout.rows).toBe(40);
    expect(layout.placed).toHaveLength(40);
  });

  describe("with a view", () => {
    const view = { start: 1_000_000, end: 1_400_000 };
    const withView = { ...options, view };

    it("keeps a gene that runs past the left edge from sharing a row with its neighbour, since its label lands inside the view", () => {
      // The bodies do not touch. Measured whole, the first gene's label sits left of the view and clears the second;
      // drawn where it can be read, just inside the view's edge, it runs into it.
      const genes = [gene("MMP26", 900_000, 1_005_000), gene("OR52J3", 1_020_000, 1_100_000)];
      expect(packGenes(genes, options).rows).toBe(1);
      expect(packGenes(genes, withView).rows).toBe(2);
    });

    it("counts only the rows the genes in view use, so a dense neighbour in the margin does not make the track taller", () => {
      const neighbours = Array.from({ length: 5 }, (_, i) => gene(`N${i}`, 1_500_000, 1_520_000));
      const layout = packGenes([gene("QUIET", 1_100_000, 1_120_000), ...neighbours], withView);
      expect(layout.placed).toHaveLength(6);
      expect(Math.max(...layout.placed.map((entry) => entry.row)) + 1).toBe(5);
      expect(layout.rows).toBe(1);
    });

    it("packs in-view genes before dense left-margin clusters so off-view labels never push in-view genes into blank top rows", () => {
      const leftCluster = Array.from({ length: 6 }, (_, i) =>
        gene(`LONG_LEFT_MARGIN_GENE_${i}`, 990_000, 999_500),
      );
      const visible = gene("VISIBLE_EDGE", 1_001_000, 1_010_000);
      const layout = packGenes([...leftCluster, visible], withView);
      expect(layout.rows).toBe(1);
      expect(layout.placed.find((entry) => entry.gene.name === "VISIBLE_EDGE")?.row).toBe(0);
    });

    it("centres a label on the part of its gene that is in view and holds the whole label inside the view", () => {
      const [edge] = packGenes([gene("EDGEGENE", 900_000, 1_010_000)], withView).placed;
      const half = (("EDGEGENE".length * 6.5) * options.bpPerPx) / 2;
      expect(edge.labelBp).toBeCloseTo(view.start + half, 3);
      const [inside] = packGenes([gene("MIDGENE", 1_100_000, 1_120_000)], withView).placed;
      expect(inside.labelBp).toBe(1_110_000);
    });

    it("leaves a gene wholly outside the view where it is, so the margin a drag reveals keeps its place", () => {
      const [far] = packGenes([gene("FARGENE", 1_500_000, 1_520_000)], withView).placed;
      expect(far.labelBp).toBe(1_510_000);
    });

    it("does not pull a label out of the view for a gene that is longer than it", () => {
      const [wide] = packGenes([gene("WIDEGENE", 500_000, 2_000_000)], withView).placed;
      expect(wide.labelBp).toBe(1_200_000);
    });

    it("skips the clamp when the label is wider than the view", () => {
      const [only] = packGenes([gene("A_VERY_LONG_GENE_NAME", 1_100_000, 1_100_500)], { ...options, view: { start: 1_100_000, end: 1_101_000 } }).placed;
      expect(only.labelBp).toBe(1_100_250);
    });
  });

  it("does not depend on the order it is given", () => {
    const genes = [gene("CCC", 120_000, 180_000), gene("AAA", 0, 100_000), gene("BBB", 50_000, 150_000)];
    expect(packGenes(genes, options)).toEqual(packGenes([...genes].reverse(), options));
  });

  it("leaves its input alone", () => {
    const genes = [gene("B", 5, 9), gene("A", 1, 3)];
    packGenes(genes, options);
    expect(genes.map((entry) => entry.name)).toEqual(["B", "A"]);
  });
});
