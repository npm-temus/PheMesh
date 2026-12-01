import { renderVariantPage } from "@/features/variant-page/page";
import { publicMetadataDataset, publicRouteDataset, decodeRouteSegment, renderPageRoute, datasetPageMetadata } from "@/server/page-routes";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";

type Props = { params: Promise<{ dataset: string; id: string }>; searchParams?: Promise<SearchParamRecord> };

export async function generateMetadata(props: Props) {
  const raw = await props.params;
  const dataset = publicMetadataDataset(raw.dataset);
  const searchParams = (await props.searchParams) ?? {};
  const id = raw.id;
  return datasetPageMetadata({ dataset, kind: "variant", identity: id, pathname: `/datasets/${dataset.id}/variant/${encodeURIComponent(raw.id)}`, searchParams });
}

export default async function VariantRoute(props: Props) {
  const raw = await props.params;
  const dataset = publicRouteDataset(raw.dataset);
  const searchParams = (await props.searchParams) ?? {};
  const id = decodeRouteSegment(raw.id);
  return renderPageRoute({ dataset, pathname: `/datasets/${dataset.id}/variant/${raw.id}`, searchParams, genomic: true, render: () => renderVariantPage({ dataset, searchParams, id }) });
}
