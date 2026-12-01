import { CHROM_LENGTHS, CHROM_ORDER } from "@/lib/constants";
export type GenomeBuild = "GRCh37" | "GRCh38";

// https://hgdownload.soe.ucsc.edu/goldenPath/hg19/bigZips/hg19.chrom.sizes
const GRCH37 = Object.fromEntries(
  CHROM_ORDER.map((chrom, index) => [
    chrom,
    [
      249250621, 243199373, 198022430, 191154276, 180915260, 171115067,
      159138663, 146364022, 141213431, 135534747, 135006516, 133851895,
      115169878, 107349540, 102531392, 90354753, 81195210, 78077248, 59128983,
      63025520, 48129895, 51304566, 155270560, 59373566, 16571,
    ][index],
  ]),
);

export function chromosomeLengths(
  build: GenomeBuild,
): Readonly<Record<string, number>> {
  if (build === "GRCh37") return GRCH37;
  if (build === "GRCh38") return CHROM_LENGTHS;
  throw new TypeError(
    "A confirmed genome build is required for genomic plots.",
  );
}

