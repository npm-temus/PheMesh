import { renderPhenotypesPage } from "@/features/site-pages/phenotypes";
import { publicMetadataDataset, publicRouteDataset, renderPageRoute, datasetPageMetadata } from "@/server/page-routes";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";

type Props = { params: Promise<{ dataset: string }>; searchParams?: Promise<SearchParamRecord> };

export async function generateMetadata(props: Props) {
  const raw = await props.params;
  const dataset = publicMetadataDataset(raw.dataset);
  const searchParams = (await props.searchParams) ?? {};
  return datasetPageMetadata({ dataset, kind: "phenotypes", pathname: `/datasets/${dataset.id}/phenotypes`, searchParams });
}

export default async function PhenotypesRoute(props: Props) {
  const raw = await props.params;
  const dataset = publicRouteDataset(raw.dataset);
  const searchParams = (await props.searchParams) ?? {};
  return renderPageRoute({ dataset, pathname: `/datasets/${dataset.id}/phenotypes`, searchParams, render: () => renderPhenotypesPage({ dataset, searchParams }) });
}
