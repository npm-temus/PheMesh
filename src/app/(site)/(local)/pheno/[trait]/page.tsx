import { renderTraitPage } from "@/features/phenotype-page/page";
import { decodeRouteSegment, renderPageRoute, datasetPageMetadata } from "@/server/page-routes";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";

type Props = { params: Promise<{ trait: string }>; searchParams?: Promise<SearchParamRecord> };

export async function generateMetadata(props: Props) {
  const raw = await props.params;
  const dataset = getLocalDataset();
  const searchParams = (await props.searchParams) ?? {};
  const trait = raw.trait;
  return datasetPageMetadata({ dataset, kind: "pheno", identity: trait, pathname: `/pheno/${encodeURIComponent(raw.trait)}`, searchParams });
}

export default async function TraitRoute(props: Props) {
  const raw = await props.params;
  const dataset = getLocalDataset();
  const searchParams = (await props.searchParams) ?? {};
  const trait = decodeRouteSegment(raw.trait);
  return renderPageRoute({ dataset, pathname: `/pheno/${raw.trait}`, searchParams, genomic: true, render: () => renderTraitPage({ dataset, searchParams, trait }) });
}
