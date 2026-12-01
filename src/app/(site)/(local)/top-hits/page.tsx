import { renderTopHitsPage } from "@/features/site-pages/top-hits";
import { renderPageRoute, datasetPageMetadata } from "@/server/page-routes";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";

type Props = { searchParams?: Promise<SearchParamRecord> };

export async function generateMetadata(props: Props) {
  const dataset = getLocalDataset();
  const searchParams = (await props.searchParams) ?? {};
  return datasetPageMetadata({ dataset, kind: "top-hits", pathname: `/top-hits`, searchParams });
}

export default async function TopHitsRoute(props: Props) {
  const dataset = getLocalDataset();
  const searchParams = (await props.searchParams) ?? {};
  return renderPageRoute({ dataset, pathname: `/top-hits`, searchParams, render: () => renderTopHitsPage({ dataset }) });
}
