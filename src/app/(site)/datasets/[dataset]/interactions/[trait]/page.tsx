import type { Metadata } from "next";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";
import { renderInteractionPage } from "@/features/interaction-page/page";
import { datasetCapabilities } from "@/lib/dataset-capabilities";
import { interactionAnalyses } from "@/lib/pheweb/pheweb2-source";
import { PublicSourceError } from "@/lib/pheweb/public-http";
import { InvalidPublicData } from "@/lib/pheweb/public-model";
import { decodeRouteSegment, publicMetadataDataset, publicRouteDataset, renderPageRoute } from "@/server/page-routes";

type Props = { params: Promise<{ dataset: string; trait: string }>; searchParams?: Promise<SearchParamRecord> };

export async function generateMetadata(props: Props): Promise<Metadata> {
  const raw = await props.params;
  const dataset = publicMetadataDataset(raw.dataset);
  const trait = raw.trait;
  let label: string | null = null;
  if (datasetCapabilities(dataset).interactions.phenotypeSummary) {
    try {
      const definitions = await interactionAnalyses(dataset, trait);
      label = definitions.find((row) => row.label)?.label ?? null;
    } catch (error) {
      if (!(error instanceof PublicSourceError) && !(error instanceof InvalidPublicData)) {
        throw error;
      }
    }
  }
  const subject = label || trait;
  return {
    title: subject
      ? `${subject} · Interaction results · ${dataset.name} · PheMesh`
      : `Interaction results · ${dataset.name} · PheMesh`,
    description: dataset.description,
  };
}

export default async function InteractionRoute(props: Props) {
  const raw = await props.params;
  const dataset = publicRouteDataset(raw.dataset);
  const trait = decodeRouteSegment(raw.trait);
  const searchParams = (await props.searchParams) ?? {};
  return renderPageRoute({ dataset, pathname: `/datasets/${dataset.id}/interactions/${raw.trait}`, searchParams, genomic: true, render: () => renderInteractionPage(dataset, trait, searchParams) });
}
