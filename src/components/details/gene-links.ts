import type { RelatedLink } from "./InformationCards";
import { GENE_PAD_BP, MAX_REGION_SPAN, normalizeChrom } from "@/lib/constants";
import { chromosomeLengths, type GenomeBuild } from "@/lib/genomics/genome-build";
import type { GeneRecord } from "@/lib/pheweb/genes";

/**
 * The Ensembl id without its version, the form every site below takes. The local gene list carries a
 * versioned id for the pseudoautosomal genes (`ENSG00000182378.15_PAR_Y`), and LocusZoom's tooltip
 * split the id on `.` the same way before it built its gnomAD and Bravo links.
 */
const ensemblBase = (geneId: string): string => geneId.split(".")[0];

/**
 * The outbound links of a gene page, in the order they are listed.
 *
 * gnomAD and Bravo are the two the old PheWeb gene tooltip offered. Bravo's gene
 * pages are `gene.html?id=` now: the `freeze5/hg38/gene/<id>` address the old
 * tooltip used redirects to a host (`legacy.bravo.sph.umich.edu`) that no longer
 * resolves. Bravo asks a visitor to sign in with Google before it shows a gene.
 */
export function geneExternalLinks(
  symbol: string,
  gene: GeneRecord | null,
  genomeBuild: GenomeBuild | null,
): RelatedLink[] {
  const gnomadDataset = genomeBuild === "GRCh37" ? "gnomad_r2_1" : genomeBuild === "GRCh38" ? "gnomad_r4" : null;
  const ucscDb = genomeBuild === "GRCh37" ? "hg19" : genomeBuild === "GRCh38" ? "hg38" : null;
  const links: RelatedLink[] = [
    { label: "GeneCards", href: `https://www.genecards.org/cgi-bin/carddisp.pl?gene=${encodeURIComponent(symbol)}` },
  ];
  if (gene?.geneId) {
    const id = encodeURIComponent(ensemblBase(gene.geneId));
    links.push(
      { label: "Open Targets", href: `https://platform.opentargets.org/target/${id}/associations` },
      { label: "Ensembl", href: `https://ensembl.org/Homo_sapiens/Gene/Summary?g=${id}` },
      {
        label: "gnomAD",
        href: gnomadDataset
          ? `https://gnomad.broadinstitute.org/gene/${id}?dataset=${gnomadDataset}`
          : `https://gnomad.broadinstitute.org/gene/${id}`,
      },
      { label: "Bravo", href: `https://bravo.sph.umich.edu/gene.html?id=${id}` },
    );
  }
  links.push({ label: "OMIM", href: `https://www.omim.org/search?index=entry&search=${encodeURIComponent(symbol)}` });
  if (gene && genomeBuild && ucscDb) {
    // Keep the existing bounded ±100 kb UCSC context around the gene body,
    // clamped to the reference chromosome length.
    const chrom = normalizeChrom(gene.chrom);
    const chromLength = chromosomeLengths(genomeBuild)[chrom];
    const pad = Math.max(0, Math.min(GENE_PAD_BP, (MAX_REGION_SPAN - (gene.end - gene.start)) / 2));
    const rawEnd = Math.ceil(gene.end + pad);
    const regionEnd = chromLength !== undefined ? Math.min(chromLength, rawEnd) : rawEnd;
    const regionStart = Math.max(1, Math.min(regionEnd, Math.floor(gene.start - pad)));
    const ucscChrom = chrom === "MT" ? "chrM" : `chr${chrom}`;
    const position = encodeURIComponent(`${ucscChrom}:${regionStart}-${regionEnd}`);
    links.push({ label: "UCSC", href: `https://genome.ucsc.edu/cgi-bin/hgTracks?db=${ucscDb}&position=${position}` });
  }
  return links;
}
