import { renderRegionPage } from "@/features/regional-page/page";
import { publicMetadataDataset, publicRouteDataset, decodeRouteSegment, renderPageRoute, datasetPageMetadata } from "@/server/page-routes";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";

type Props = { params: Promise<{ dataset: string; trait: string; region: string }>; searchParams?: Promise<SearchParamRecord> };

export async function generateMetadata(props: Props) {
  const raw = await props.params;
  const dataset = publicMetadataDataset(raw.dataset);
  const searchParams = (await props.searchParams) ?? {};
  const trait = raw.trait;
  return datasetPageMetadata({ dataset, kind: "region", identity: trait, pathname: `/datasets/${dataset.id}/region/${encodeURIComponent(raw.trait)}/${encodeURIComponent(raw.region)}`, searchParams });
}

export default async function RegionRoute(props: Props) {
  const raw = await props.params;
  const dataset = publicRouteDataset(raw.dataset);
  const searchParams = (await props.searchParams) ?? {};
  const trait = decodeRouteSegment(raw.trait);
  const region = decodeRouteSegment(raw.region);
  return renderPageRoute({ dataset, pathname: `/datasets/${dataset.id}/region/${raw.trait}/${raw.region}`, searchParams, genomic: true, render: () => renderRegionPage({ dataset, searchParams, trait, region }) });
}
