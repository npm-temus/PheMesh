import type { Metadata } from "next";
import { renderGlobalSearchPage } from "@/features/global-search/page";
import { renderHomePage } from "@/features/site-pages/home";
import { renderPageRoute, datasetPageMetadata } from "@/server/page-routes";
import { PUBLIC_DATASETS } from "@/lib/datasets";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import { hasLocalRelease } from "@/lib/pheweb/paths";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";

type Props = { searchParams?: Promise<SearchParamRecord> };

const ALL_DATASETS_TITLE = "Search all datasets · PheMesh";
const ALL_DATASETS_DESCRIPTION = `Search phenotypes, genes, and variants across all ${PUBLIC_DATASETS.length} public biobank datasets served by PheMesh.`;

function allDatasetsMetadata(): Metadata {
  return {
    title: ALL_DATASETS_TITLE,
    description: ALL_DATASETS_DESCRIPTION,
    openGraph: {
      title: ALL_DATASETS_TITLE,
      description: ALL_DATASETS_DESCRIPTION,
      siteName: "PheMesh",
      type: "website",
    },
    twitter: {
      card: "summary",
      title: ALL_DATASETS_TITLE,
      description: ALL_DATASETS_DESCRIPTION,
    },
  };
}

export async function generateMetadata(props: Props) {
  const searchParams = (await props.searchParams) ?? {};
  if (!hasLocalRelease()) return allDatasetsMetadata();
  const dataset = getLocalDataset();
  return datasetPageMetadata({ dataset, kind: "home", pathname: `/`, searchParams });
}

export default async function HomeRoute(props: Props) {
  const searchParams = (await props.searchParams) ?? {};
  if (!hasLocalRelease()) {
    const q = Array.isArray(searchParams.q) ? searchParams.q[0] : searchParams.q;
    return renderGlobalSearchPage({ query: typeof q === "string" ? q : undefined });
  }
  const dataset = getLocalDataset();
  return renderPageRoute({ dataset, pathname: `/`, searchParams, overview: true, render: () => renderHomePage({ dataset }) });
}
