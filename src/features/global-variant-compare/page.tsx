import "server-only";

import { parseCompareQuery, parseGenomeBuildParam } from "./query";
import { describeCompareDatasets } from "./server";
import { GlobalVariantCompareWorkspace } from "./workspace";

export async function renderGlobalVariantComparePage({
  query,
  build,
  trait,
}: {
  readonly query: string | undefined;
  readonly build: string | undefined;
  readonly trait: string | undefined;
}) {
  const datasets = describeCompareDatasets();
  const resolvedBuild = parseGenomeBuildParam(build) ?? "GRCh38";
  const parsed = parseCompareQuery(query, resolvedBuild);

  return (
    <GlobalVariantCompareWorkspace
      datasets={datasets}
      initialQuery={(query ?? "").trim()}
      initialBuild={resolvedBuild}
      initialTraitFilter={(trait ?? "").trim()}
      initialError={!parsed.ok && parsed.problem === "invalid" ? parsed.message : null}
      initialParsed={parsed.ok ? parsed.query : null}
    />
  );
}
