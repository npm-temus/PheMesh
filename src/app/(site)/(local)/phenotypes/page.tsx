import { renderPhenotypesPage } from "@/features/site-pages/phenotypes";
import { renderPageRoute, datasetPageMetadata } from "@/server/page-routes";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";

type Props = { searchParams?: Promise<SearchParamRecord> };

export async function generateMetadata(props: Props) {
  const dataset = getLocalDataset();
  const searchParams = (await props.searchParams) ?? {};
  return datasetPageMetadata({ dataset, kind: "phenotypes", pathname: `/phenotypes`, searchParams });
}

export default async function PhenotypesRoute(props: Props) {
  const dataset = getLocalDataset();
  const searchParams = (await props.searchParams) ?? {};
  return renderPageRoute({ dataset, pathname: `/phenotypes`, searchParams, render: () => renderPhenotypesPage({ dataset, searchParams }) });
}
