import { renderGenePage } from "@/features/gene-page/page";
import { publicMetadataDataset, publicRouteDataset, decodeRouteSegment, renderPageRoute, datasetPageMetadata } from "@/server/page-routes";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";

type Props = { params: Promise<{ dataset: string; name: string }>; searchParams?: Promise<SearchParamRecord> };

export async function generateMetadata(props: Props) {
  const raw = await props.params;
  const dataset = publicMetadataDataset(raw.dataset);
  const searchParams = (await props.searchParams) ?? {};
  const name = raw.name;
  return datasetPageMetadata({ dataset, kind: "gene", identity: name, pathname: `/datasets/${dataset.id}/gene/${encodeURIComponent(raw.name)}`, searchParams });
}

export default async function GeneRoute(props: Props) {
  const raw = await props.params;
  const dataset = publicRouteDataset(raw.dataset);
  const searchParams = (await props.searchParams) ?? {};
  const name = decodeRouteSegment(raw.name);
  return renderPageRoute({ dataset, pathname: `/datasets/${dataset.id}/gene/${raw.name}`, searchParams, genomic: true, render: () => renderGenePage({ dataset, searchParams, name }) });
}
