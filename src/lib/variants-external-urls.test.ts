import { describe, expect, it } from "vitest";
import { clinvarUrl, dbsnpUrl, gnomadUrl, gwasCatalogUrl, openTargetsUrl, openTargetsVariantId, pubmedUrl, ucscUrl } from "@/lib/variants";

describe("the variant page's outbound searches", () => {
  it.each(["GRCh37", "GRCh38"] as const)("searches ClinVar using the supplied %s coordinates", (genomeBuild) => {
    const url = new URL(clinvarUrl({ chrom: "11", pos: 5227002 }, genomeBuild));
    expect(url.origin + url.pathname).toBe("https://www.ncbi.nlm.nih.gov/clinvar");
    expect(url.searchParams.get("term")).toBe(`11[Chromosome] AND 5227002[Base Position for Assembly ${genomeBuild}]`);
  });

  it("searches PubMed for the rsID, encoded", () => {
    expect(pubmedUrl("rs334")).toBe("https://pubmed.ncbi.nlm.nih.gov/?term=rs334");
    expect(pubmedUrl("rs 3&4")).toBe("https://pubmed.ncbi.nlm.nih.gov/?term=rs%203%264");
  });

  it("searches the GWAS Catalog for the rsID, the address the old page and the regional card link, encoded", () => {
    expect(gwasCatalogUrl("rs334")).toBe("https://www.ebi.ac.uk/gwas/search?query=rs334");
    expect(gwasCatalogUrl("rs 3&4")).toBe("https://www.ebi.ac.uk/gwas/search?query=rs%203%264");
  });

  it("opens dbSNP's page for the rsID at the address NCBI's old search redirects to, over https", () => {
    expect(dbsnpUrl("rs334")).toBe("https://www.ncbi.nlm.nih.gov/snp/rs334");
    expect(dbsnpUrl("rs/3?4")).toBe("https://www.ncbi.nlm.nih.gov/snp/rs%2F3%3F4");
  });

  it("names a variant to Open Targets by GRCh38 chrom_pos_ref_alt", () => {
    const id = openTargetsVariantId({ chrom: "19", pos: 44908822, ref: "C", alt: "T" });
    expect(id).toBe("19_44908822_C_T");
    expect(openTargetsUrl(id)).toBe("https://platform.opentargets.org/variant/19_44908822_C_T");
  });

  it("formats mitochondrial MT variants as chrM for UCSC and M for gnomAD", () => {
    const mt = { chrom: "MT", pos: 16569, ref: "A", alt: "G" };
    expect(ucscUrl(mt, 100)).toBe("https://genome.ucsc.edu/cgi-bin/hgTracks?db=hg38&position=chrM:16469-16669");
    expect(gnomadUrl(mt)).toBe("https://gnomad.broadinstitute.org/variant/M-16569-A-G?dataset=gnomad_r4");

    const autosome = { chrom: "11", pos: 5227002, ref: "A", alt: "T" };
    expect(ucscUrl(autosome, 100)).toBe("https://genome.ucsc.edu/cgi-bin/hgTracks?db=hg38&position=chr11:5226902-5227102");
    expect(gnomadUrl(autosome)).toBe("https://gnomad.broadinstitute.org/variant/11-5227002-A-T?dataset=gnomad_r4");
  });
});
