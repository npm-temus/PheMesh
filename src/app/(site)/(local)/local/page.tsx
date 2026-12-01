import { renderHomePage } from "@/features/site-pages/home";
import { datasetPageMetadata, renderPageRoute } from "@/server/page-routes";
import { LOCAL_DATASET_HOME_PATH } from "@/lib/datasets";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";

type Props = { searchParams?: Promise<SearchParamRecord> };

export async function generateMetadata(props: Props) {
  const searchParams = (await props.searchParams) ?? {};
  const dataset = getLocalDataset();
  return datasetPageMetadata({ dataset, kind: "home", pathname: LOCAL_DATASET_HOME_PATH, searchParams });
}

export default async function LocalHomeRoute(props: Props) {
  const searchParams = (await props.searchParams) ?? {};
  const dataset = getLocalDataset();
  return renderPageRoute({
    dataset,
    pathname: LOCAL_DATASET_HOME_PATH,
    searchParams,
    overview: true,
    render: () => renderHomePage({ dataset }),
  });
}
