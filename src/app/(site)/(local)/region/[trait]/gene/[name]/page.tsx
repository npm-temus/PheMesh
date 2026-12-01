import type { SearchParamRecord } from "@/features/visualizations-next/contracts";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import { redirectLegacyGeneRegion } from "@/server/page-routes";

export default async function LegacyGeneRegionPage({
  params,
  searchParams: rawSearchParams,
}: {
  params: Promise<{ trait: string; name: string }>;
  searchParams?: Promise<SearchParamRecord>;
}) {
  const { trait: encodedTrait, name: encodedName } = await params;
  const searchParams = (await rawSearchParams) ?? {};
  const dataset = getLocalDataset();
  return redirectLegacyGeneRegion({
    dataset,
    pathname: `/region/${encodedTrait}/gene/${encodedName}`,
    searchParams,
    encodedTrait,
    encodedName,
  });
}
