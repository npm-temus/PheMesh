"use client";

import type { ReactNode } from "react";
import { CapabilityNotice } from "@/features/visualizations-next/components/capability-notice";
import type { GeneLocusAssociationSourceState } from "@/features/visualizations-next/gene-locus/contracts";
import { GenePhenotypeTable } from "@/features/visualizations-next/gene-locus/components/gene-phenotype-table";
import { GENE_REGIONAL_PLOT_ID, GeneRegion } from "@/features/regional-page/gene-region";
import type { GeneRegional } from "@/features/regional-page/gene-section";

export function GeneLocusWorkspace({
  canonicalGeneName,
  associationSource,
  regional,
  geneModel,
  sidebar,
}: {
  canonicalGeneName: string;
  associationSource: GeneLocusAssociationSourceState;
  /** The regional plot of the gene's window, or why there is none. */
  regional: GeneRegional;
  /** The gene's model from the LocusZoom portal, for the page that has no plot to show it in. */
  geneModel?: ReactNode;
  sidebar?: ReactNode;
}) {
  return (
    <div className="mt-6 grid min-w-0 gap-8">
      {associationSource.status === "issue" ? (
        <section aria-labelledby="gene-source-status-heading" className="viz-next">
          <h2 id="gene-source-status-heading" className="sr-only">Source status</h2>
          <CapabilityNotice issue={associationSource.issue} />
        </section>
      ) : null}
      {/* One card, like the Variants and Top loci cards: a title and its sentence above, the table, its pager and its notes inside. */}
      <section id="gene-phenotype-associations" aria-labelledby="gene-phenotype-associations-heading" className="min-w-0 scroll-mt-20 rounded-[6px] border border-[#e2e4e8] bg-white">
        <div className="border-b border-[#e2e4e8] px-4 py-3.5">
          <h2 id="gene-phenotype-associations-heading" className="text-base font-bold leading-[1.3]">Phenotype associations for this gene label</h2>
          <p className="mt-[3px] text-xs text-muted-foreground">
            Association-row labels and consequence annotations are source-qualified and are not causal claims.
            {regional.status === "ready" ? " Choose a row to plot that phenotype’s association across this gene’s region." : ""}
          </p>
        </div>
        {associationSource.status === "ready" ? (
          <GenePhenotypeTable
            key={canonicalGeneName}
            canonicalGeneName={canonicalGeneName}
            rows={associationSource.rows}
            plotted={regional.status === "ready" ? { trait: regional.trait, ancestry: regional.ancestry } : null}
            canPlot={regional.status === "ready" || regional.plottable}
          />
        ) : associationSource.status === "empty" ? (
          <p className="m-0 px-4 py-10 text-center text-sm text-[#4b5563]">
            No materialized phenotype associations are available for this source gene label.
          </p>
        ) : (
          <p className="m-0 px-4 py-10 text-center text-sm text-[#4b5563]">
            {associationSource.issue.code === "result_limit_exceeded" && associationSource.exactRowLimit !== null
              ? `Association rows are unavailable because this source result exceeds the exact ${associationSource.exactRowLimit.toLocaleString("en-US")}-row limit. No partial association rows are shown.`
              : "Association rows are unavailable while the source issue above is unresolved. No association rows are shown."}
          </p>
        )}
      </section>
      <div className={`grid min-w-0 items-start gap-6 ${sidebar ? "lg:grid-cols-[minmax(0,1fr)_320px]" : ""}`}>
        <section className="grid min-w-0 gap-5" aria-label="Regional association of the gene">
          {regional.status === "ready" ? (
            <GeneRegion
              canonicalGeneName={canonicalGeneName}
              regional={regional}
              associationRows={associationSource.status === "ready" ? associationSource.rows : undefined}
            />
          ) : (
            /* No plot to draw, and the page says why: the gene has no coordinates, no phenotype
               carries it, or its region could not be read. The gene's model, which the plot's
               own gene track would have carried, is shown here instead, from the portal. */
            <div id={GENE_REGIONAL_PLOT_ID} className="grid scroll-mt-20 gap-5">
              <div className="min-w-0 rounded-[6px] border border-[#e2e4e8] bg-white px-4 py-3.5">
                <h2 className="text-base font-bold leading-[1.3]">Regional association</h2>
                <p className="mt-1.5 text-[13px] leading-[1.55] text-muted-foreground">{regional.message}</p>
              </div>
              {geneModel}
            </div>
          )}
        </section>
        {sidebar}
      </div>
    </div>
  );
}
