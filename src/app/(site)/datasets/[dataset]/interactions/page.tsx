import type { Metadata } from "next";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";
import { renderInteractionDirectory } from "@/features/interaction-page/page";
import { publicMetadataDataset, publicRouteDataset, renderPageRoute } from "@/server/page-routes";

type Props = { params: Promise<{ dataset: string }>; searchParams?: Promise<SearchParamRecord> };

export async function generateMetadata(props: Props): Promise<Metadata> {
  const raw = await props.params;
  const dataset = publicMetadataDataset(raw.dataset);
  return {
    title: `Interaction phenotypes · ${dataset.name} · PheMesh`,
    description: dataset.description,
  };
}

export default async function InteractionDirectoryRoute(props: Props) {
  const dataset = publicRouteDataset((await props.params).dataset);
  const searchParams = (await props.searchParams) ?? {};
  return renderPageRoute({ dataset, pathname: `/datasets/${dataset.id}/interactions`, searchParams, render: () => renderInteractionDirectory(dataset, searchParams) });
}
