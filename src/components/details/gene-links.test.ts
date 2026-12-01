import { describe, expect, it } from "vitest";
import { geneExternalLinks } from "@/components/details/gene-links";
import type { GeneRecord } from "@/lib/pheweb/genes";

const hbb: GeneRecord = { name: "HBB", chrom: "11", start: 5225464, end: 5227071, geneId: "ENSG00000244734" };
const hrefOf = (links: ReturnType<typeof geneExternalLinks>, label: string) => links.find((link) => link.label === label)?.href;

describe("geneExternalLinks", () => {
  it("lists the gene pages in the order the old tooltip's two came in, Bravo after gnomAD", () => {
    const labels = geneExternalLinks("HBB", hbb, "GRCh38").map((link) => link.label);
    expect(labels).toEqual(["GeneCards", "Open Targets", "Ensembl", "gnomAD", "Bravo", "OMIM", "UCSC"]);
  });

  it("points Bravo at its gene page by Ensembl id, not at the retired freeze5 address", () => {
    const bravo = hrefOf(geneExternalLinks("HBB", hbb, "GRCh38"), "Bravo");
    expect(bravo).toBe("https://bravo.sph.umich.edu/gene.html?id=ENSG00000244734");
    expect(bravo).not.toContain("freeze5");
  });

  it("keeps gnomAD on the same Ensembl id", () => {
    expect(hrefOf(geneExternalLinks("HBB", hbb, "GRCh38"), "gnomAD")).toBe("https://gnomad.broadinstitute.org/gene/ENSG00000244734?dataset=gnomad_r4");
  });

  it("leaves out every id-based link, Bravo included, when the gene has no Ensembl id", () => {
    const labels = geneExternalLinks("HBB", { ...hbb, geneId: null }, "GRCh38").map((link) => link.label);
    expect(labels).toEqual(["GeneCards", "OMIM", "UCSC"]);
  });

  it("links a pseudoautosomal gene by its unversioned id, as the old tooltip did", () => {
    const par: GeneRecord = { ...hbb, name: "SHOX", chrom: "Y", geneId: "ENSG00000182378.15_PAR_Y" };
    const links = geneExternalLinks("SHOX", par, "GRCh38");
    expect(hrefOf(links, "Bravo")).toBe("https://bravo.sph.umich.edu/gene.html?id=ENSG00000182378");
    expect(hrefOf(links, "gnomAD")).toBe("https://gnomad.broadinstitute.org/gene/ENSG00000182378?dataset=gnomad_r4");
    expect(hrefOf(links, "Ensembl")).toContain("g=ENSG00000182378");
  });

  it("encodes the id", () => {
    expect(hrefOf(geneExternalLinks("X", { ...hbb, geneId: "ENSG 1&2" }, "GRCh38"), "Bravo")).toBe("https://bravo.sph.umich.edu/gene.html?id=ENSG%201%262");
  });

  it("maps MT to chrM in UCSC and clamps regionEnd to the chromosome length", () => {
    const mtGene: GeneRecord = { name: "MT-ND1", chrom: "MT", start: 3307, end: 4262, geneId: "ENSG00000198888" };
    const ucsc = hrefOf(geneExternalLinks("MT-ND1", mtGene, "GRCh38"), "UCSC");
    expect(ucsc).toBe("https://genome.ucsc.edu/cgi-bin/hgTracks?db=hg38&position=chrM%3A1-16569");
  });

  it("clamps regionEnd near the end of an autosome", () => {
    const endGene: GeneRecord = { name: "RABL2B", chrom: "22", start: 50767501, end: 50801309, geneId: "ENSG00000079974" };
    const ucsc = hrefOf(geneExternalLinks("RABL2B", endGene, "GRCh38"), "UCSC");
    expect(ucsc).toBe("https://genome.ucsc.edu/cgi-bin/hgTracks?db=hg38&position=chr22%3A50667501-50818468");
  });

  it("supports GRCh37 genomeBuild with hg19, gnomad_r2_1, and GRCh37 chromosome bounds", () => {
    const mtGene: GeneRecord = { name: "MT-ND1", chrom: "MT", start: 3307, end: 4262, geneId: "ENSG00000198888" };
    const links = geneExternalLinks("MT-ND1", mtGene, "GRCh37");
    expect(hrefOf(links, "gnomAD")).toBe("https://gnomad.broadinstitute.org/gene/ENSG00000198888?dataset=gnomad_r2_1");
    expect(hrefOf(links, "UCSC")).toBe("https://genome.ucsc.edu/cgi-bin/hgTracks?db=hg19&position=chrM%3A1-16571");
  });

  it("never defaults to GRCh38 when genomeBuild is null: omits UCSC and build-pinned gnomAD dataset", () => {
    const links = geneExternalLinks("HBB", hbb, null);
    expect(links.map((link) => link.label)).toEqual(["GeneCards", "Open Targets", "Ensembl", "gnomAD", "Bravo", "OMIM"]);
    expect(hrefOf(links, "UCSC")).toBeUndefined();
    expect(hrefOf(links, "gnomAD")).toBe("https://gnomad.broadinstitute.org/gene/ENSG00000244734");
    for (const link of links) {
      expect(link.href).not.toContain("hg38");
      expect(link.href).not.toContain("gnomad_r4");
      expect(link.href).not.toContain("dataset=");
    }
  });
});
