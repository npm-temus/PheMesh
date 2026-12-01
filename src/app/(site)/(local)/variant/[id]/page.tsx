import { renderVariantPage } from "@/features/variant-page/page";
import { decodeRouteSegment, renderPageRoute, datasetPageMetadata } from "@/server/page-routes";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";

type Props = { params: Promise<{ id: string }>; searchParams?: Promise<SearchParamRecord> };

export async function generateMetadata(props: Props) {
  const raw = await props.params;
  const dataset = getLocalDataset();
  const searchParams = (await props.searchParams) ?? {};
  const id = raw.id;
  return datasetPageMetadata({ dataset, kind: "variant", identity: id, pathname: `/variant/${encodeURIComponent(raw.id)}`, searchParams });
}

export default async function VariantRoute(props: Props) {
  const raw = await props.params;
  const dataset = getLocalDataset();
  const searchParams = (await props.searchParams) ?? {};
  const id = decodeRouteSegment(raw.id);
  return renderPageRoute({ dataset, pathname: `/variant/${raw.id}`, searchParams, genomic: true, render: () => renderVariantPage({ dataset, searchParams, id }) });
}
