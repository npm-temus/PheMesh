import "server-only";
import Link from "@/components/DatasetLink";
import { AssociationDataUnavailable } from "@/components/associations/AssociationDataUnavailable";
import { MAX_REGION_SPAN } from "@/lib/constants";
import type { Dataset } from "@/lib/datasets";
import { datasetHref } from "@/lib/datasets";
import { parseRegionLoose, spanOf, startsPastChromosome } from "@/lib/genomics/region-window";
import { withDatasetData } from "@/lib/pheweb/dataset-context";
import { isNoValidRelease } from "@/lib/pheweb/paths";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";
import { loadComparisonInScope, readComparisonChoices } from "./server";
import { parseComparisonQuery, parseComparisonView } from "./state";
import { ComparisonExplorer } from "./explorer";
import { datasetCapabilities } from "@/lib/dataset-capabilities";
import { searchParamsFromRecord } from "@/lib/search-params";
import { PhenotypeHero } from "@/features/phenotype-page/phenotype-hero";

export async function renderComparisonPage({ dataset, trait, region, searchParams }: { dataset: Dataset; trait: string; region?: string; searchParams: SearchParamRecord }) {
  if (!datasetCapabilities(dataset).comparisons.additive) return <div className="app-container py-8"><h1 className="text-2xl font-bold">Group comparison unavailable</h1><p className="mt-3">This source does not supply a confirmed genome build and supported additive comparison contract.</p></div>;
  const parsedRegion = region !== undefined ? parseRegionLoose(region) : null;
  const invalidRegion = region !== undefined && (
    !parsedRegion ||
    !dataset.genomeBuild ||
    spanOf(parsedRegion) > MAX_REGION_SPAN ||
    startsPastChromosome(parsedRegion, dataset.genomeBuild)
  );
  const params = searchParamsFromRecord(searchParams);
  params.set("mode", region !== undefined ? "region" : "miami"); params.set("trait", trait); if (region !== undefined) params.set("region", region);
  const requested = params.has("left") || params.has("right");
  const query = requested && !invalidRegion ? parseComparisonQuery(params, dataset) : null;
  let loaded;
  try {
    // One data scope per render so public studies build their catalog once across choices and comparison results.
    loaded = await withDatasetData(dataset, ["region", trait], async () => {
      const choices = readComparisonChoices(trait);
      const declaredIds = new Set(choices.groups.map((group) => group.id));
      const declaredQuery = query && query.groups.every((group) => declaredIds.has(group)) ? query : null;
      return {
        choices,
        undeclaredGroups: query !== null && declaredQuery === null,
        result: declaredQuery ? await loadComparisonInScope(dataset, declaredQuery) : null,
      };
    });
  } catch (error) {
    if (!isNoValidRelease(error)) throw error;
    return <>
      <PhenotypeHero label={trait} eyebrow={region !== undefined ? "Regional comparison" : "Miami comparison"} subtitle={`${dataset.name} · ${dataset.genomeBuild ?? "Genome build not supplied"} · Same-study main additive associations`} linkToLoci={false} />
      <div className="app-container py-8">
        <AssociationDataUnavailable />
      </div>
    </>;
  }
  const { choices, undeclaredGroups, result } = loaded;
  const shared = parseComparisonView(params, query?.window?.chrom);
  const action = region !== undefined ? datasetHref(dataset, "compare", trait, region) : datasetHref(dataset, "compare", trait);
  return <>
    <PhenotypeHero label={choices.label} eyebrow={region !== undefined ? "Regional comparison" : "Miami comparison"} subtitle={`${dataset.name} · ${dataset.genomeBuild ?? "Genome build not supplied"} · Same-study main additive associations`} linkToLoci={false} />
    <div className="app-container grid gap-6 py-8">
    <Link href={datasetHref(dataset, "pheno", trait)} prefetch={false} className="w-fit text-sm font-semibold text-[#584199] hover:underline">Back to phenotype</Link>
    <form action={action} method="get" className="flex flex-wrap items-end gap-3 rounded border border-[#e2e4e8] bg-white p-4">
      {(["left", "right"] as const).map((side, index) => {
        const selected = params.get(side) ?? choices.groups[index]?.id ?? "";
        const declared = choices.groups.some((group) => group.id === selected);
        return <label key={side} className="grid gap-1 text-sm">{index === 0 ? "First analysis group" : "Second analysis group"}<select key={selected} name={side} required defaultValue={selected} className="min-h-11 max-w-full rounded border border-[#e2e4e8] px-3" aria-label={index === 0 ? "First analysis group" : "Second analysis group"}>{!declared && selected ? <option value={selected}>{selected} (not declared in this source)</option> : null}{choices.groups.map((group) => <option key={group.id} value={group.id}>{group.label}</option>)}</select></label>;
      })}
      <button type="submit" disabled={choices.groups.length < 2 || invalidRegion} className="min-h-11 rounded bg-[#584199] px-4 font-semibold text-white disabled:opacity-40">Compare groups</button>
    </form>
    {choices.groups.length < 2 ? <p role="status">This dataset does not declare two analysis groups to compare.</p> : invalidRegion ? <p role="alert">The requested region is invalid or wider than 500 kb. Choose two distinct analysis groups and a valid region of at most 500 kb. The requested comparison was not substituted.</p> : undeclaredGroups ? <p role="alert">One or both requested analysis groups are not declared in this dataset. Choose two distinct declared analysis groups to compare. The requested comparison was not substituted.</p> : requested && !query ? <p role="alert">Choose two distinct analysis groups and a valid region of at most 500 kb. The requested comparison was not substituted.</p> : !requested ? <p role="status">Select two analysis groups and choose Compare groups.</p> : null}
    {result ? <ComparisonExplorer key={JSON.stringify([result.datasetId, result.query, result.snapshot.snapshotId, shared.view, shared.expectedSnapshot ?? ""])} initial={result} initialView={shared.view} expectedSnapshot={shared.expectedSnapshot} invalidView={shared.invalid} /> : null}
    </div>
  </>;
}
