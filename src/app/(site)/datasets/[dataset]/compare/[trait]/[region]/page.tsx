import type { Metadata } from "next";
import { renderComparisonPage } from "@/features/comparison/page";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";
import { comparisonPageMetadata, decodeRouteSegment, publicMetadataDataset, publicRouteDataset, renderPageRoute } from "@/server/page-routes";

type Props = { params: Promise<{ dataset: string; trait: string; region: string }>; searchParams?: Promise<SearchParamRecord> };

export async function generateMetadata(props: Props): Promise<Metadata> {
  const raw = await props.params;
  const searchParams = (await props.searchParams) ?? {};
  const dataset = publicMetadataDataset(raw.dataset);
  return comparisonPageMetadata({
    dataset,
    trait: raw.trait,
    region: raw.region,
    pathname: `/datasets/${dataset.id}/compare/${encodeURIComponent(raw.trait)}/${encodeURIComponent(raw.region)}`,
    searchParams,
  });
}

export default async function ComparisonPage(props: Props) {
  const raw = await props.params, searchParams = await props.searchParams ?? {}, dataset = publicRouteDataset(raw.dataset);
  return renderPageRoute({ dataset, pathname: `/datasets/${dataset.id}/compare/${raw.trait}/${raw.region}`, searchParams, genomic: true, render: () => renderComparisonPage({ dataset, trait: decodeRouteSegment(raw.trait), region: decodeRouteSegment(raw.region), searchParams }) });
}
