import type { Metadata } from "next";
import { renderGlobalSearchPage } from "@/features/global-search/page";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";
import { DATASETS } from "@/lib/datasets";

type Props = { searchParams?: Promise<SearchParamRecord> };

const TITLE = "Search all datasets · PheMesh";
const DESCRIPTION = `Search phenotypes, genes, and variants across all ${DATASETS.length} datasets served by PheMesh.`;

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    siteName: "PheMesh",
    type: "website",
  },
  twitter: {
    card: "summary",
    title: TITLE,
    description: DESCRIPTION,
  },
};

export default async function GlobalSearchRoute(props: Props) {
  const searchParams = (await props.searchParams) ?? {};
  const q = Array.isArray(searchParams.q) ? searchParams.q[0] : searchParams.q;
  return renderGlobalSearchPage({ query: typeof q === "string" ? q : undefined });
}
