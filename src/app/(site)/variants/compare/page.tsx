import type { Metadata } from "next";
import { renderGlobalVariantComparePage } from "@/features/global-variant-compare/page";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";
import { DATASETS } from "@/lib/datasets";

type Props = { searchParams?: Promise<SearchParamRecord> };

const TITLE = `Compare variant across ${DATASETS.length} biobanks · PheMesh`;
const DESCRIPTION = `Live allele-aligned cross-biobank variant comparison, global forest plot, and effect-allele frequency spectrum across ${DATASETS.length} global biobanks.`;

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

function firstString(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return typeof value === "string" ? value : undefined;
}

export default async function GlobalVariantCompareRoute(props: Props) {
  const searchParams = (await props.searchParams) ?? {};
  return renderGlobalVariantComparePage({
    query: firstString(searchParams.q),
    build: firstString(searchParams.build),
    trait: firstString(searchParams.trait),
  });
}
