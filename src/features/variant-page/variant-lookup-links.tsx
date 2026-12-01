"use client";

import type { GenomeBuild } from "@/lib/genomics/genome-build";
import { isRsid, MAX_LOOKUP_RSIDS } from "@/features/variant-page/lookup-contracts";
import { useVariantLinks } from "@/features/variant-page/use-variant-links";
import { OutsideLink } from "@/features/variant-page/variant-hero";
import { clinvarUrl, openTargetsUrl, pubmedUrl } from "@/lib/variants";

const results = (count: number) => `${count.toLocaleString("en-US")} ${count === 1 ? "result" : "results"}`;

/**
 * The links the old PheWeb variant page added once it had asked ClinVar, PubMed and Open Targets
 * about the variant, in its order: each appears only if that service knows the variant, and a
 * service that could not be asked adds nothing. Rendered inside the identity band, after the links
 * that need no request (gnomAD, UCSC, GWAS Catalog and dbSNP), and mounted only for a variant that loaded.
 */
export function VariantLookupLinks({
  genomeBuild,
  variantId,
  chrom,
  pos,
  rsids,
  fetchImpl,
}: {
  genomeBuild: GenomeBuild;
  /** The canonical `chrom:pos:ref:alt`. */
  variantId: string;
  chrom: string;
  pos: number;
  rsids: readonly string[];
  fetchImpl?: typeof fetch;
}) {
  const linkable = [...new Set(rsids.filter(isRsid))].slice(0, MAX_LOOKUP_RSIDS);
  const links = useVariantLinks(variantId, linkable, fetchImpl);
  return (
    <>
      {links.openTargets ? <OutsideLink href={openTargetsUrl(links.openTargets.id)}>Open Targets</OutsideLink> : null}
      {links.pubmed.map(({ rsid, count }) => (
        <OutsideLink key={rsid} href={pubmedUrl(rsid)} title={`PubMed articles that mention ${rsid}`}>
          {linkable.length > 1 ? `PubMed for ${rsid} (${results(count)})` : `PubMed (${results(count)})`}
        </OutsideLink>
      ))}
      {links.clinvar ? (
        <OutsideLink href={clinvarUrl({ chrom, pos }, genomeBuild)} title={`${links.clinvar.count.toLocaleString("en-US")} ClinVar ${links.clinvar.count === 1 ? "record" : "records"} at this position, any allele`}>
          ClinVar
        </OutsideLink>
      ) : null}
    </>
  );
}
