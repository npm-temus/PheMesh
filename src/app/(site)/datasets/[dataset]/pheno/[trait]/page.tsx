import { renderTraitPage } from "@/features/phenotype-page/page";
import { publicMetadataDataset, publicRouteDataset, decodeRouteSegment, renderPageRoute, datasetPageMetadata } from "@/server/page-routes";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";

type Props = { params: Promise<{ dataset: string; trait: string }>; searchParams?: Promise<SearchParamRecord> };

export async function generateMetadata(props: Props) {
  const raw = await props.params;
  const dataset = publicMetadataDataset(raw.dataset);
  const searchParams = (await props.searchParams) ?? {};
  const trait = raw.trait;
  return datasetPageMetadata({ dataset, kind: "pheno", identity: trait, pathname: `/datasets/${dataset.id}/pheno/${encodeURIComponent(raw.trait)}`, searchParams });
}

export default async function TraitRoute(props: Props) {
  const raw = await props.params;
  const dataset = publicRouteDataset(raw.dataset);
  const searchParams = (await props.searchParams) ?? {};
  const trait = decodeRouteSegment(raw.trait);
  return renderPageRoute({ dataset, pathname: `/datasets/${dataset.id}/pheno/${raw.trait}`, searchParams, genomic: true, render: () => renderTraitPage({ dataset, searchParams, trait }) });
}
