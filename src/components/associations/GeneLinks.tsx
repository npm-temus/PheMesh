import Link from "@/components/DatasetLink";
import { geneRegionHref } from "@/features/regional-page/links";
import type { Ancestry } from "@/lib/constants";
import { cn, focusRing } from "@/lib/utils";

/**
 * PheWeb's `nearest_genes` is sometimes a LIST, and rendering it as one string
 * produces a dead link.
 *
 * Measured on this drop: 117 of 1,356 top hits (8.6%) carry more than one gene,
 * e.g. `AC104389.5,HBE1,HBG2,OR51B5,OR52D1` at 11:5489698. The previous
 * single-value assumption would have linked to `/gene/AC104389.5,HBE1,...`,
 * which resolves to nothing.
 *
 * Every gene is linked separately. The list is not truncated: which of several
 * equidistant genes matters is the reader's call, and hiding the rest behind a
 * "+4" would make the page assert a primacy the data does not.
 *
 * These are PheWeb's NEAREST genes by position, not a functional annotation --
 * the drop carries no VEP consequence, so proximity is all that is claimed.
 *
 * With a `context` (the phenotype, ancestry and variant the row is about) a link
 * opens the gene page on THAT phenotype with that variant selected, which is what
 * the old PheWeb's Top hits and Phenotypes pages did
 * (`/region/<pheno>/gene/<gene>?include=<chrom>-<pos>`): a click on a hit's gene
 * lands on the regional plot of the hit, not on the gene's strongest phenotype.
 */
export function GeneLinks({
  genes,
  context,
  linkClassName,
}: {
  genes: readonly string[];
  context?: Readonly<{ trait: string; ancestry: Ancestry; focus: string | null }>;
  linkClassName?: string;
}) {
  if (genes.length === 0) return <span className="text-muted-foreground">—</span>;
  return (
    <>
      {genes.map((gene, index) => (
        <span key={`${gene}-${index}`}>
          {index > 0 ? <span className="text-muted-foreground">, </span> : null}
          <Link
            href={context ? geneRegionHref(gene, context) : `/gene/${encodeURIComponent(gene)}`}
            prefetch={false}
            title={context ? `Open regional plot for ${gene}` : undefined}
            className={cn(
              "whitespace-nowrap rounded-[2px] font-mono hover:underline",
              focusRing,
              linkClassName,
            )}
          >
            {gene}
          </Link>
        </span>
      ))}
    </>
  );
}
