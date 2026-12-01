import type { SearchParamRecord } from "@/features/visualizations-next/contracts";
import { publicRouteDataset, redirectLegacyGeneRegion } from "@/server/page-routes";

export default async function LegacyGeneRegionPage({
  params,
  searchParams: rawSearchParams,
}: {
  params: Promise<{ dataset: string; trait: string; name: string }>;
  searchParams?: Promise<SearchParamRecord>;
}) {
  const { dataset: rawDataset, trait: encodedTrait, name: encodedName } = await params;
  const searchParams = (await rawSearchParams) ?? {};
  const dataset = publicRouteDataset(rawDataset);
  return redirectLegacyGeneRegion({
    dataset,
    pathname: `/datasets/${dataset.id}/region/${encodedTrait}/gene/${encodedName}`,
    searchParams,
    encodedTrait,
    encodedName,
  });
}
