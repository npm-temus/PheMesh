import "server-only";
import { withDatasetData } from "@/lib/pheweb/dataset-context";
import { notFound } from "next/navigation";
import type { PhenotypeDetails } from "@/features/phenotype-page/details-strip";
import { canonicalFocus } from "@/features/phenotype-page/focus";
import { ancestryHref, phenotypePath } from "@/features/phenotype-page/links";
import { pickAncestry, unhonouredNotice } from "@/features/phenotype-page/strata";
import { RegionHero } from "@/features/regional-page/region-hero";
import { RegionUnavailable } from "@/features/regional-page/region-states";
import { RegionWorkspace, type RegionStratum } from "@/features/regional-page/region-workspace";
import { loadRegionRows } from "@/features/regional-page/server";
import { formatWindowMb, limitSpan, parseRegionLoose, spanOf, startsPastChromosome } from "@/lib/genomics/region-window";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";
import { canonicalizeVisualizationSearchParams } from "@/features/visualizations-next/url-state";
import { lambdaCaveat, type Ancestry } from "@/lib/ancestry";
import { MAX_REGION_SPAN } from "@/lib/constants";
import type { Dataset } from "@/lib/datasets";
import { isNoValidRelease } from "@/lib/pheweb/paths";
import { getAncestries, getTraitSeries } from "@/lib/pheweb/queries";
import { parseRegionSharedView } from "@/features/regional-page/shared-view";
import { INVALID_VIEW_NOTICE } from "@/features/sharing/view-state";

export async function renderRegionPage({ dataset, trait, region, searchParams: rawSearchParams }: { dataset: Dataset; trait: string; region: string; searchParams: SearchParamRecord }) {
  const requested = parseRegionLoose(region);
  if (requested === null) notFound();
  // An invalid local manifest deliberately leaves the genome build unknown.
  // Do not pass its coordinates to helpers that require a confirmed build.
  if (!dataset.genomeBuild) {
    return (
      <>
        <RegionHero label={trait} traitHref={phenotypePath(trait)} windowText="Genome build not confirmed" />
        <RegionUnavailable code="genome_build_unconfirmed" traitHref={phenotypePath(trait)} />
      </>
    );
  }
  // A window that starts after its chromosome ends is a place that does not exist, not an empty plot of one.
  if (startsPastChromosome(requested, dataset.genomeBuild)) notFound();
  const window = limitSpan(requested, dataset.genomeBuild);
  const shared = parseRegionSharedView(rawSearchParams, window, dataset.genomeBuild);
  const widened = spanOf(requested) > MAX_REGION_SPAN;

  const canonical = canonicalizeVisualizationSearchParams(rawSearchParams, ["ancestry", "focus"]);
  const asked = canonical.get("ancestry");

  let loaded;
  try {
    const sourceRegion = `${shared.sourceWindow.chrom}:${shared.sourceWindow.start}-${shared.sourceWindow.end}`;
    // One data scope for the page, so a public study's catalog is built once and QQ + region rows load in parallel.
    loaded = await withDatasetData(dataset, ["region", trait, sourceRegion, ...(asked ? [asked] : [])], async () => {
      const series = getTraitSeries(trait);
      const ancestries = getAncestries();
      if (series.length === 0) return null;
      // A name that is no stratum of this release is ignored, as an absent one is.
      const requestedAncestry: Ancestry | null = asked != null && ancestries.has(asked) ? asked : null;
      const { selected, unhonoured } = pickAncestry(series, requestedAncestry);
      return { series, ancestries, requestedAncestry, selected, unhonoured, outcome: await loadRegionRows(trait, selected, shared.sourceWindow) };
    });
  } catch (error) {
    if (!isNoValidRelease(error)) throw error;
    return (
      <>
        <RegionHero label={trait} traitHref={phenotypePath(trait)} windowText={formatWindowMb(window)} />
        <RegionUnavailable code="no_valid_release" traitHref={phenotypePath(trait)} />
      </>
    );
  }
  /* HTTP 200 + `noindex`, not 404, on purpose: this route streams (`loading.tsx`), so the status
     line is sent before this body runs and Next can only render the not-found UI into the stream.
     The phenotype page does the same for an unknown trait. */
  if (loaded === null) notFound();

  const { series, ancestries, requestedAncestry, selected, unhonoured, outcome } = loaded;
  const current = series.find((row) => row.ancestry === selected)!;
  const focus = shared.state ? null : canonicalFocus(canonical.get("focus") ?? null);
  const traitHref = ancestryHref(trait, selected, new URLSearchParams());

  if (outcome.status === "failed") {
    return (
      <>
        <RegionHero label={current.traitLabel} traitHref={traitHref} windowText={formatWindowMb(window)} />
        <RegionUnavailable code={outcome.code} traitHref={traitHref} />
      </>
    );
  }

  const strata: RegionStratum[] = ancestries.list.map(({ id, label, color }) => ({
    ancestry: id,
    label,
    color,
    analysed: series.some((row) => row.ancestry === id),
  }));
  const details: Partial<Record<Ancestry, PhenotypeDetails>> = {};
  for (const row of series) {
    details[row.ancestry] = {
      category: row.category,
      trait,
      phenocode: row.phenocode,
      ancestryLabel: ancestries.label(row.ancestry),
      ancestry: row.ancestry,
      lambda: row.lambdaGC,
      numSamples: row.numSamples,
      numCases: row.numCases,
      numControls: row.numControls,
      ...(row.sourceTest ? { sourceTest: row.sourceTest } : {}),
      pooledCaveat: ancestries.isPooled(row.ancestry) ? lambdaCaveat(ancestries, row.ancestry) : null,
    };
  }
  const unhonouredText = unhonoured ? unhonouredNotice(unhonoured, selected, ancestries) : null;
  const notices = [
    shared.notice ?? (shared.requested && rawSearchParams.ancestry !== undefined && requestedAncestry === null ? INVALID_VIEW_NOTICE : null),
    widened ? "That region is wider than the 500 kb the plot can draw, so it opened on the middle 500 kb." : null,
  ].filter((text): text is string => text !== null);

  return (
    <>
      <RegionHero label={current.traitLabel} traitHref={traitHref} windowText={formatWindowMb(window)} />
      <RegionWorkspace
        key={`${trait}|${selected}|${window.chrom}:${window.start}-${window.end}|${focus ?? ""}|${JSON.stringify(shared.state)}|${shared.expectedSnapshot ?? ""}`}
        trait={trait}
        traitLabel={current.traitLabel}
        initialAncestry={selected}
        strata={strata}
        details={details}
        initialWindow={window}
        initialRows={outcome.response}
        initialFocus={focus}
        initialView={shared.state}
        expectedSnapshot={shared.expectedSnapshot}
        note={notices.length > 0 ? notices.map((text) => <p key={text} className="m-0">{text}</p>) : undefined}
        unhonouredNote={unhonouredText ? <p className="m-0">{unhonouredText}</p> : undefined}
      />
    </>
  );
}
