import { renderAboutPage } from "@/features/site-pages/about";
import { renderPageRoute, datasetPageMetadata } from "@/server/page-routes";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";

type Props = { searchParams?: Promise<SearchParamRecord> };

export async function generateMetadata(props: Props) {
  const dataset = getLocalDataset();
  const searchParams = (await props.searchParams) ?? {};
  return datasetPageMetadata({ dataset, kind: "about", pathname: `/about`, searchParams });
}

export default async function AboutRoute(props: Props) {
  const dataset = getLocalDataset();
  const searchParams = (await props.searchParams) ?? {};
  return renderPageRoute({ dataset, pathname: `/about`, searchParams, metadataOnly: true, render: () => renderAboutPage({ dataset }) });
}
