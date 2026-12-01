import "server-only";

import { geneExternalLinks } from "./gene-links";
import { RelatedLinksCard } from "./InformationCards";
import type { GenomeBuild } from "@/lib/genomics/genome-build";
import { getNearbyGenes, type GeneRecord } from "@/lib/pheweb/genes";
import type { CoarseGeneAnnotation } from "@/features/visualizations-next/gene-locus/contracts";

export function GeneInformation({ symbol, annotation, includeLocalNearbyGenes, genomeBuild }: {
  symbol: string;
  annotation: CoarseGeneAnnotation | null;
  includeLocalNearbyGenes: boolean;
  genomeBuild: GenomeBuild | null;
}) {
  const gene: GeneRecord | null = annotation ? {
    name: annotation.gene_name,
    chrom: annotation.chrom,
    start: annotation.start_pos,
    end: annotation.end_pos,
    geneId: annotation.gene_id,
  } : null;
  const nearby = gene && includeLocalNearbyGenes ? getNearbyGenes(gene) : [];
  const links = geneExternalLinks(symbol, gene, genomeBuild);

  return (
    <aside aria-label="Gene information" className="grid min-w-0 gap-5">
      <RelatedLinksCard
        id="gene-external-links"
        title="External Links"
        description="Source-supplied labels, identifiers, and coordinates; these links do not attest a validated gene model."
        items={links}
        external
      />
      <RelatedLinksCard
        id="nearby-genes"
        title="Nearby Genes"
        description="Starts within ±0.5 Mb on this chromosome"
        items={nearby.map((other) => ({ label: other.name, href: `/gene/${encodeURIComponent(other.name)}` }))}
      />
    </aside>
  );
}
