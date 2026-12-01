import type { Metadata } from "next";
import { renderGlobalSearchPage } from "@/features/global-search/page";
import { DATASETS, PUBLIC_DATASETS } from "@/lib/datasets";
import { hasLocalRelease } from "@/lib/pheweb/paths";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";

type Props = { searchParams?: Promise<SearchParamRecord> };

const ALL_DATASETS_TITLE = "Search all datasets · PheMesh";

export async function generateMetadata(): Promise<Metadata> {
  const localAvailable = hasLocalRelease();
  const count = localAvailable ? DATASETS.length : PUBLIC_DATASETS.length;
  const description = localAvailable
    ? `Search phenotypes, genes, and variants across all ${count} datasets served by PheMesh.`
    : `Search phenotypes, genes, and variants across all ${count} public biobank datasets served by PheMesh.`;
  return {
    title: ALL_DATASETS_TITLE,
    description,
    openGraph: {
      title: ALL_DATASETS_TITLE,
      description,
      siteName: "PheMesh",
      type: "website",
    },
    twitter: {
      card: "summary",
      title: ALL_DATASETS_TITLE,
      description,
    },
  };
}

export default async function HomeRoute(props: Props) {
  const searchParams = (await props.searchParams) ?? {};
  const q = Array.isArray(searchParams.q) ? searchParams.q[0] : searchParams.q;
  return renderGlobalSearchPage({ query: typeof q === "string" ? q : undefined });
}
