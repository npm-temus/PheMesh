import "server-only";
import type { Dataset } from "@/lib/datasets";
import { withDatasetData } from "@/lib/pheweb/dataset-context";
import { notFound } from "next/navigation";
import { AssociationDataUnavailable } from "@/components/associations/AssociationDataUnavailable";
import { GeneInformation } from "@/components/details/GeneInformation";
import { GeneHero } from "@/features/gene-page/gene-hero";
import { loadAssociationPageData } from "@/lib/associations/page-data";
import { EMPTY_ANCESTRY_LOOKUP } from "@/lib/ancestry";
import { geneLocusSource as getGeneLocusSource } from "@/lib/pheweb/gene-locus";
import { getAncestries, getTraitSeries } from "@/lib/pheweb/queries";
import { GeneModelCard } from "@/features/regional-page/gene-model-card";
import { loadGeneRegional } from "@/features/regional-page/gene-section";
import { loadGeneModel } from "@/features/regional-page/server";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";
import { GeneLocusWorkspace } from "@/features/visualizations-next/gene-locus/components/gene-locus-workspace";
import type { GeneLocusAssociationSourceState } from "@/features/visualizations-next/gene-locus/contracts";
import { parseGeneLocusState } from "@/features/visualizations-next/gene-locus/state";

export async function renderGenePage({ dataset, name, searchParams: rawSearchParams }: { dataset: Dataset; name: string; searchParams: SearchParamRecord }) {
  if (dataset.source === "public" && dataset.publicApi === "remote_tabix") {
    const cloudHostLabel =
      dataset.remoteTabixFormat === "gwas_ssf"
        ? "NHGRI-EBI GWAS Catalog HTTPS"
        : "AWS S3";
    return (
      <>
        <GeneHero symbol={name} />
        <div className="app-container py-8">
          <div className="mx-auto max-w-[640px] rounded-lg border border-border bg-card p-5 text-sm text-foreground">
            <h2 className="text-base font-semibold">Cloud Tabix Archive — Use Regional Colocalization</h2>
            <p className="mt-2 text-muted-foreground">
              {dataset.name} streams coordinate-indexed 500 kb windows from {cloudHostLabel} without a precomputed gene-index
              endpoint. Query {name} coordinates directly via Live Cross-Biobank Colocalization or Cross-Biobank Variant
              Compare.
            </p>
          </div>
        </div>
      </>
    );
  }
  const locusState = parseGeneLocusState(rawSearchParams);
  // One data scope per render so public studies build their catalog once instead of twice.
  const loaded = await withDatasetData(dataset, ["gene", name], async () => {
    const pageData = await loadAssociationPageData("gene", async () => getGeneLocusSource(name));
    if (pageData.state === "unavailable") return { state: "unavailable" as const };
    const source = pageData.data;
    if (source.status === "gene_not_found") return { state: "gene_not_found" as const };
    const gene =
      source.status === "ready" ||
      source.status === "empty" ||
      source.status === "result_limit_exceeded"
        ? source.gene
        : null;
    const canonicalGeneName = gene?.gene_name ?? name;
    /* The old `/gene/<name>` page drew a LocusZoom plot of the gene's region for its strongest phenotype
       above the table of phenotypes. This is that plot: the strongest row unless the URL names one. */
    const regional = await loadGeneRegional({
      genomeBuild: dataset.genomeBuild,
      canonicalGeneName,
      gene,
      rows: source.status === "ready" ? source.rows : [],
      state: locusState,
      catalogSeries: getTraitSeries,
      // Without a gene there is no plot to name, and the source issue must remain
      // renderable even when the release's ancestry catalog cannot be read.
      ancestries: gene === null ? EMPTY_ANCESTRY_LOOKUP : getAncestries(),
      listing: source.status === "ready" || source.status === "empty" ? "listed" : source.status === "result_limit_exceeded" ? "too_many" : "unreadable",
      // When associationSource.rows is sent to the client, GeneRegion derives row options
      // from it directly so multi-thousand-row gene payloads are not serialized twice.
      includeRowOptions: !(source.status === "ready" && source.rows.length > 0),
    });
    return { state: "ready" as const, source, gene, canonicalGeneName, regional };
  });
  if (loaded.state === "unavailable") {
    return (
      <>
        <GeneHero symbol={name} />
        <div className="app-container py-8">
          <AssociationDataUnavailable />
        </div>
      </>
    );
  }
  if (loaded.state === "gene_not_found") notFound();
  const { source, gene, canonicalGeneName, regional } = loaded;
  const associationSource: GeneLocusAssociationSourceState =
    source.status === "ready" && source.rows.length > 0
      ? { status: "ready", rows: source.rows }
      : source.status === "ready" || source.status === "empty"
        ? { status: "empty" }
        : source.status === "result_limit_exceeded"
          ? {
              status: "issue",
              issue: {
                status: "unavailable",
                code: "result_limit_exceeded",
                metadata: null,
              },
              exactRowLimit: source.limit,
            }
          : source.status === "no_valid_release" ||
              source.status === "source_invalid"
            ? {
                status: "issue",
                issue: {
                  status: "unavailable",
                  code: source.status,
                  metadata: null,
                },
                exactRowLimit: null,
              }
            : {
                status: "issue",
                issue: {
                  status: "error",
                  code: source.status,
                  retryable: true,
                  metadata: null,
                },
                exactRowLimit: null,
              };
  /* Where there is a plot, its gene track is the gene's model. Where there is none -- a gene no
     phenotype is associated with -- the model is fetched for the page to show, from the same
     portal the old PheWeb page's gene track came from, because the local gene list holds only
     names and spans. Asked for only here, so a page with a plot waits on nothing, and never
     when the dataset's genome build is unconfirmed. */
  const geneModelOutcome =
    regional.status !== "ready" && gene !== null && dataset.source === "local" && dataset.genomeBuild !== null
      ? await loadGeneModel({ name: gene.gene_name, chrom: gene.chrom, start: gene.start_pos, end: gene.end_pos, id: gene.gene_id })
      : null;

  return (
    <>
      <GeneHero
        symbol={canonicalGeneName}
        annotation={gene}
      />
      <div className="app-container pb-8">
        <GeneLocusWorkspace
          canonicalGeneName={canonicalGeneName}
          associationSource={associationSource}
          regional={regional}
          geneModel={geneModelOutcome ? <GeneModelCard name={canonicalGeneName} outcome={geneModelOutcome} /> : null}
          sidebar={gene !== null || source.status === "ready" ? <GeneInformation symbol={canonicalGeneName} annotation={gene} includeLocalNearbyGenes={dataset.source === "local"} genomeBuild={dataset.genomeBuild} /> : null}
        />
      </div>
    </>
  );
}
