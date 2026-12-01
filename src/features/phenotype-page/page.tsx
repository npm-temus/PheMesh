import "server-only";
import { withDatasetData, publicDatasetContext } from "@/lib/pheweb/dataset-context";
import { datasetIdentity } from "@/lib/pheweb/result-snapshots";
import { candidateLociSnapshot } from "@/features/phenotype-page/loci-snapshot";
import { requireGenomeBuild } from "@/features/visualizations-next/contracts";
import { notFound } from "next/navigation";
import { AboutSection } from "@/features/phenotype-page/about-section";
import { AncestryTiles } from "@/features/phenotype-page/ancestry-tiles";
import { canonicalFocus } from "@/features/phenotype-page/focus";
import { ancestryHref, plotModeHref } from "@/features/phenotype-page/links";
import { isAtFloor, qOf, type Locus } from "@/features/phenotype-page/locus";
import { PhenotypeExplorer } from "@/features/phenotype-page/phenotype-explorer";
import { PhenotypeHero } from "@/features/phenotype-page/phenotype-hero";
import { LOCI_CAP, loadTraitLoci, relatedLinks } from "@/features/phenotype-page/server";
import { RetryableAssociationDataUnavailable } from "@/components/associations/RetryableAssociationDataUnavailable";
import { buildStrata, pickAncestry, unhonouredNotice } from "@/features/phenotype-page/strata";
import { CapabilityNotice } from "@/features/visualizations-next/components/capability-notice";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";
import type { FilteredWorkspaceData } from "@/features/visualizations-next/phenotype/filtered/contracts";
import { LazyQqWorkspace as QqWorkspace } from "@/features/phenotype-page/lazy-qq-workspace";
import { loadFilteredManhattanWorkspace, loadQqWorkspace, normalizePhenotypePageSearchParams, resolvePhenotypePlot } from "@/features/visualizations-next/phenotype/server";
import { canonicalizeVisualizationSearchParams } from "@/features/visualizations-next/url-state";
import Link from "next/link";
import DatasetLink from "@/components/DatasetLink";
import { comparisonHref } from "@/features/comparison/state";
import { cn, focusRing } from "@/lib/utils";
import { loadAssociationPageData } from "@/lib/associations/page-data";
import type { Ancestry } from "@/lib/ancestry";
import { getAncestries, getReleaseId, getTraitSeries } from "@/lib/pheweb/queries";
import { publicFocusVariant } from "@/lib/pheweb/public-adapter";
import type { PublicQqStatus } from "@/lib/pheweb/public-model";
import type { SeriesRow } from "@/lib/pheweb/tabix";
import { datasetGroupLabel, type Dataset } from "@/lib/datasets";
import { DEFAULT_PHENOTYPE_VIEW, parsePhenotypeSharedView, phenotypeViewHref } from "@/features/phenotype-page/shared-view";
import { CopyCurrentView } from "@/features/sharing/copy-current-view";
import { INVALID_VIEW_NOTICE, sourceChangedNotice } from "@/features/sharing/view-state";
import { LinkIcon } from "lucide-react";
import { fullSeriesDownloadLinks } from "@/lib/pheweb/full-series";
import { exportsEnabled } from "@/lib/exports-enabled";
import { upstreamStatisticsLink } from "@/lib/pheweb/upstream-download";
import { AnalysisModeNavigation } from "@/components/AnalysisModeNavigation";
import { ResolvedAnalysisModeNavigation } from "@/features/analysis-navigation/ResolvedAnalysisModeNavigation";
import { Suspense } from "react";
import { datasetCapabilities } from "@/lib/dataset-capabilities";
import { isNoValidRelease } from "@/lib/pheweb/paths";

const NO_VALID_RELEASE = {
  status: "unavailable",
  code: "no_valid_release",
  metadata: null,
} as const;

function locusFromSeriesRow(row: SeriesRow, sig: number | null): Locus {
  const caseAf = row.extraStats?.case_af;
  const controlAf = row.extraStats?.control_af;
  return {
    id: row.variantId,
    chrom: row.chrom,
    pos: row.pos,
    ref: row.ref,
    alt: row.alt,
    rsids: row.rsids,
    genes: row.nearestGenes,
    p: row.pval,
    q: qOf(row.pval),
    atFloor: isAtFloor(row.pval),
    beta: row.beta,
    se: row.se,
    af: row.af,
    maf: row.maf,
    sig,
    ...(row.consequence != null ? { consequence: row.consequence } : {}),
    ...(caseAf != null ? { caseAf } : {}),
    ...(controlAf != null ? { controlAf } : {}),
    ...(row.numSamples != null ? { numSamples: row.numSamples } : {}),
    ...(row.sourceTest != null ? { sourceTest: row.sourceTest } : {}),
    isLocus: false,
  };
}

export async function renderTraitPage({ dataset, trait, searchParams: requestedSearchParams = {} }: { dataset: Dataset; trait: string; searchParams?: SearchParamRecord }) {
  if (dataset.source === "public" && dataset.publicApi === "remote_tabix") {
    const cloudHostLabel =
      dataset.remoteTabixFormat === "gwas_ssf"
        ? "NHGRI-EBI GWAS Catalog HTTPS"
        : "AWS S3";
    return (
      <>
        <PhenotypeHero label={trait} genomeBuild={dataset.genomeBuild ?? undefined} linkToLoci={false} />
        <div className="app-container pt-7">
          <div className="mx-auto max-w-[640px] rounded-lg border border-border bg-card p-5 text-sm text-foreground">
            <h2 className="text-base font-semibold">Cloud Tabix Archive — Regional &amp; Cross-Biobank Mode</h2>
            <p className="mt-2 text-muted-foreground">
              {dataset.name} streams 500 kb association slices on demand via {cloudHostLabel} HTTP byte-range Tabix without
              precomputed genome-wide Manhattan JSON files. Use{" "}
              <Link href="/variants/compare" className="font-medium text-primary underline">
                Cross-Biobank Variant Compare &amp; Live Colocalization
              </Link>{" "}
              to query <code className="rounded bg-muted px-1 py-0.5 text-xs">{trait}</code> directly.
            </p>
          </div>
        </div>
      </>
    );
  }
  const requestedParam = canonicalizeVisualizationSearchParams(requestedSearchParams, ["ancestry"]).get("ancestry");
  const shared = parsePhenotypeSharedView(requestedSearchParams);
  const { focus: requestedFocus, filterPreset, consequenceCategory, frequencyNotice } = normalizePhenotypePageSearchParams(requestedSearchParams);
  const plotMode = resolvePhenotypePlot(requestedSearchParams);
  const localQqMode = plotMode === "qq" && dataset.source !== "public";
  const publicQqMode = plotMode === "qq" && dataset.source === "public";
  /* CANONICAL, because the explorer compares `initialFocus` with the loci's
     canonical ids: `?focus=chr15-48134287-A-G` named a real candidate locus and
     was reported as "not a candidate locus". The plot loader canonicalises for
     itself; this is the same spelling for everything else. */
  const focus = shared.requested ? shared.focus : canonicalFocus(requestedFocus);

  let series;
  let ancestries;
  try {
    ({ series, ancestries } = await withDatasetData(dataset, ["phenotypes"], async () => ({ series: getTraitSeries(trait), ancestries: getAncestries() })));
  } catch (error) {
    if (!isNoValidRelease(error)) throw error;
    return (
      <>
        <PhenotypeHero label={trait} genomeBuild={dataset.genomeBuild ?? undefined} linkToLoci={false} />
        <div className="app-container pt-7">
          {/* `viz-next` supplies the card tokens the notice is built from;
              outside it the card is transparent with a black border. */}
          <div className="viz-next mx-auto max-w-[560px]">
            <CapabilityNotice issue={NO_VALID_RELEASE} />
          </div>
        </div>
      </>
    );
  }
  /* HTTP 200 + `noindex`, not 404, on purpose: this route streams (`loading.tsx`
     here and in `(site)/`), so the status line is sent before this body runs and
     Next can only render the not-found UI into the stream, marked `noindex`. A
     real 404 would need a `proxy` check; see "Status Codes" in
     node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/loading.md.
     /gene/NOT_A_REAL_GENE does the same. */
  if (series.length === 0) notFound();
  /* VALIDATED, not merely read. Everything below treats this as the name of a
     stratum, and the notice further down states as fact that no result for it
     exists in this release -- so an arbitrary `?ancestry=` string was rendered
     back as a factual negative claim about the cohort. A value that names no
     stratum of THIS release (the release's to say, hence checked here and not
     where the URL is read) is not a request the page can fail to honour; it is
     ignored exactly like an absent one. */
  const requestedAncestry: Ancestry | null =
    requestedParam != null && ancestries.has(requestedParam) ? requestedParam : null;

  /* Only a stratum that was analysed AND returned an association is shown for a
     request; anything else falls back (a 404 for a stratum that simply was not
     run is a lie) and is announced below, so `?ancestry=eur` on an
     EAS-only trait cannot read as a result for the stratum asked for. */
  const { selected: selectedAncestry, unhonoured } = pickAncestry(series, requestedAncestry);
  const selected = series.find((s) => s.ancestry === selectedAncestry)!;
  const ancestryLabel = ancestries.label(selectedAncestry);
  const label = selected.traitLabel;

  /* Everything below reads the release's data, and any of it can throw (an
     unreadable object, a failed scan). `notFound()` is NOT called inside: the
     wrapper catches whatever is thrown, which would turn it into "unavailable".
     The label is known from the in-memory catalog, so the page can still say
     which phenotype this is. */
  const skipPublicQq = dataset.source === "public" && plotMode === "manhattan";
  const phenoView = skipPublicQq
    ? (["pheno", trait, selectedAncestry, "manhattan"] as const)
    : (["pheno", trait, selectedAncestry] as const);
  const pageData = await withDatasetData(dataset, phenoView, () => loadAssociationPageData("phenotype", async () => {
    // Public candidates derive from the already validated catalog/plot response.
    const loadedSeries = dataset.source === "public" ? getTraitSeries(trait) : series;
    const { loci, leadFor } = loadTraitLoci(trait, selectedAncestry);
    const strata = buildStrata(loadedSeries.length > 0 ? loadedSeries : series, leadFor, ancestries);
    const selectedGroup = strata.find((group) => group.ancestry === selectedAncestry)!;
    const candidateProvenance = candidateLociSnapshot({
      dataset: datasetIdentity(dataset), genomeBuild: requireGenomeBuild(dataset.genomeBuild), trait,
      group: { id: selectedAncestry, pooled: selectedGroup.pooled, sourceCode: publicDatasetContext()?.stratifications?.get(selectedAncestry) ?? null },
      loci, total: selectedGroup.candidate, cap: LOCI_CAP, scope: datasetCapabilities(dataset).coverage,
    });
    const publicCtx = dataset.source === "public" ? publicDatasetContext() : undefined;
    const qqMatchesStratum = !skipPublicQq && publicCtx !== undefined && publicCtx.plotStratum === selectedAncestry;
    const publicQq = plotMode === "qq" && qqMatchesStratum ? (publicCtx.qq ?? null) : null;
    const publicQqStatus: PublicQqStatus | undefined = plotMode === "qq" && qqMatchesStratum ? publicCtx.qqStatus : undefined;
    const needsPublicQqFocus =
      publicQqMode && focus !== null && !loci.some((locus) => locus.id === focus) && publicCtx !== undefined;
    const [workspace, resolvedFocus, qqWorkspace, fullSeries] = await Promise.all([
      localQqMode || publicQqMode
        ? Promise.resolve(null)
        : loadFilteredManhattanWorkspace({
            dataset,
            trait,
            ancestry: selectedAncestry,
            focus,
            preset: filterPreset,
            consequenceCategory,
          }),
      needsPublicQqFocus
        ? publicFocusVariant(publicCtx, trait, selectedAncestry, focus)
        : Promise.resolve(null),
      localQqMode
        ? loadQqWorkspace({ dataset, trait, ancestry: selectedAncestry })
        : Promise.resolve(null),
      !localQqMode && datasetCapabilities(dataset).exports.fullSeries && exportsEnabled()
        ? fullSeriesDownloadLinks(trait, selectedAncestry).catch(() => null)
        : Promise.resolve(null),
    ]);
    const focusedLocus = resolvedFocus?.row ? locusFromSeriesRow(resolvedFocus.row, resolvedFocus.sig) : null;
    const initialFocusStatus: FilteredWorkspaceData["focusStatus"] | null = resolvedFocus?.focusStatus ?? null;
    const loadedSelected = loadedSeries.find((row) => row.ancestry === selectedAncestry);
    const hasConditionalMainEffect =
      loadedSelected?.sourceTest === "ADD-CONDTL" ||
      loci.some((locus) => locus.sourceTest === "ADD-CONDTL") ||
      (workspace?.status === "ready" && workspace.data.model.points.some((point) => point.sourceTest === "ADD-CONDTL"));
    return {
      loci,
      strata,
      candidateProvenance,
      workspace,
      focusedLocus,
      initialFocusStatus,
      qqWorkspace,
      publicQq,
      publicQqStatus,
      related: relatedLinks(trait, selectedAncestry),
      releaseId: getReleaseId(),
      fullSeries,
      sourceDownload: exportsEnabled() ? upstreamStatisticsLink(dataset, trait, selectedAncestry) : null,
      sourceTest: hasConditionalMainEffect ? "ADD-CONDTL" : (loadedSelected?.sourceTest ?? null),
    };
  }));
  if (pageData.state === "unavailable") {
    return (
      <>
        <PhenotypeHero
          label={label}
          category={selected.category}
          code={trait}
          genomeBuild={dataset.genomeBuild ?? undefined}
          sourceTest={selected.sourceTest ?? null}
          samples={{ total: selected.numSamples, cases: selected.numCases, controls: selected.numControls }}
          linkToLoci={false}
        />
        <AnalysisModeNavigation dataset={dataset} trait={trait} active="additive" additiveGroup={selectedAncestry} className="app-container pt-4" />
        <RetryableAssociationDataUnavailable />
      </>
    );
  }
  const { loci, strata, candidateProvenance, workspace, focusedLocus, initialFocusStatus, qqWorkspace, publicQq, publicQqStatus, related, releaseId, fullSeries, sourceDownload, sourceTest } = pageData.data;
  const selectedGroup = strata.find((group) => group.ancestry === selectedAncestry);

  /* The AF preset, consequence filter, and active QQ view survive a stratum
     switch; `focus` and `qqRank` do not (both belong to THIS stratum). */
  const preserved = new URLSearchParams();
  if (filterPreset !== "all:all") preserved.set("afFilterPreset", filterPreset);
  if (consequenceCategory !== "all") preserved.set("csq", consequenceCategory);
  if (plotMode === "qq") preserved.set("plot", "qq");

  /* Switching between Manhattan and QQ tabs stays within the same stratum, so
     preserve focus and table state (`q`, `sort`, `page`, `pageSize`, `view`).
     Drop `snapshot`: Manhattan and QQ carry distinct snapshot IDs, so carrying
     one across tabs would trigger a false "source results have changed" alert. */
  const plotPreserved = new URLSearchParams(preserved);
  if (focus) plotPreserved.set("focus", focus);
  for (const [key, value] of canonicalizeVisualizationSearchParams(requestedSearchParams, [
    "view",
    "q",
    "sort",
    "page",
    "pageSize",
  ])) {
    plotPreserved.set(key, value);
  }

  const about = (
    <AboutSection
      key="about-section"
      strata={strata}
      related={related}
      ancestryLabel={ancestryLabel}
      ancestries={ancestries}
      category={selected.category}
      publicSummary={dataset.source === "public"}
      analysisGroups={dataset.publicApi === "pheweb2"}
    />
  );

  const otherGroup =
    strata.find((row) => row.ancestry !== selectedAncestry && row.status === "ok")?.ancestry ??
    strata.find((row) => row.ancestry !== selectedAncestry && row.status !== "missing")?.ancestry;
  const genomeBuild = requireGenomeBuild(dataset.genomeBuild);
  const requestedQqRank = canonicalizeVisualizationSearchParams(requestedSearchParams, ["qqRank"]).get("qqRank");
  const sharedViewNotice =
    shared.notice ??
    (shared.requested && requestedSearchParams.ancestry !== undefined && requestedAncestry === null
      ? INVALID_VIEW_NOTICE
      : null);
  const localQqSnapshotId =
    localQqMode && qqWorkspace?.status === "ready"
      ? (qqWorkspace.metadata.provenance.snapshotId ?? candidateProvenance.snapshotId)
      : null;
  const localQqChangedNotice = sourceChangedNotice(shared.expectedSnapshot, localQqSnapshotId);
  const localQqViewHref =
    localQqMode && qqWorkspace?.status === "ready" && localQqSnapshotId
      ? phenotypeViewHref({
          dataset,
          trait,
          ancestry: selectedAncestry,
          selected: focus,
          preset: filterPreset,
          consequence: consequenceCategory,
          plot: "qq",
          qqRank: requestedQqRank,
          table: shared.state ?? DEFAULT_PHENOTYPE_VIEW,
          snapshotId: localQqSnapshotId,
        })
      : null;

  const plotSwitcher = (
    <nav key="plot-switcher" aria-label="Plot view" className="inline-flex rounded-[6px] border border-[#e2e4e8] bg-white">
      <DatasetLink
        key="manhattan"
        href={plotModeHref(trait, selectedAncestry, "manhattan", plotPreserved)}
        prefetch={false}
        scroll={false}
        aria-current={plotMode === "manhattan" ? "page" : undefined}
        className={cn(
          "inline-flex min-h-11 items-center px-3.5 text-[13px] font-semibold first:rounded-l-[5px] last:rounded-r-[5px] hover:no-underline focus-visible:relative focus-visible:z-10 sm:min-h-[38px]",
          plotMode === "manhattan" ? "bg-[#584199]/[.08] text-[#584199]" : "text-foreground hover:bg-muted",
          focusRing,
        )}
      >
        Manhattan plot
      </DatasetLink>
      <DatasetLink
        key="qq"
        href={plotModeHref(trait, selectedAncestry, "qq", plotPreserved)}
        prefetch={false}
        scroll={false}
        aria-current={plotMode === "qq" ? "page" : undefined}
        className={cn(
          "inline-flex min-h-11 items-center border-l border-[#e2e4e8] px-3.5 text-[13px] font-semibold first:rounded-l-[5px] last:rounded-r-[5px] hover:no-underline focus-visible:relative focus-visible:z-10 sm:min-h-[38px]",
          plotMode === "qq" ? "bg-[#584199]/[.08] text-[#584199]" : "text-foreground hover:bg-muted",
          focusRing,
        )}
      >
        QQ plot
      </DatasetLink>
    </nav>
  );

  return (
    <>
      <PhenotypeHero
        label={label}
        category={selected.category}
        code={trait}
        genomeBuild={genomeBuild}
        sourceTest={sourceTest}
        samples={{
          total: selectedGroup?.numSamples ?? selected.numSamples,
          cases: selectedGroup?.numCases ?? selected.numCases,
          controls: selectedGroup?.numControls ?? selected.numControls,
        }}
        linkToLoci={!localQqMode}
        jumpAction={localQqMode && qqWorkspace?.status === "ready" ? { href: "#qq-sampled-ranks", label: "Sampled ranks" } : undefined}
      />
      {datasetCapabilities(dataset).interactions.phenotypeSummary ? (
        <Suspense fallback={<AnalysisModeNavigation dataset={dataset} trait={trait} active="additive" additiveGroup={selectedAncestry} className="app-container pt-4" />}>
          <ResolvedAnalysisModeNavigation dataset={dataset} trait={trait} active="additive" group={selectedAncestry} className="app-container pt-4" />
        </Suspense>
      ) : null}
      {frequencyNotice ? <p role="status" className="app-container pt-4 text-sm">{frequencyNotice === "legacy_reset" ? "This link used the former minor allele frequency filter. The source allele frequency filter has been reset to All variants." : "The allele frequency filter in this link was invalid and has been reset to All variants."}</p> : null}
      <section aria-label={datasetGroupLabel(dataset)} className="pt-4">
        <div className="app-container">
          <AncestryTiles
            groupLabel={datasetGroupLabel(dataset)}
            strata={strata}
            active={selectedAncestry}
            hrefFor={(ancestry) => ancestryHref(trait, ancestry, preserved)}
          />
          {unhonoured ? (
            <p role="status" className="mt-4 rounded-[6px] border border-[#e2e4e8] bg-muted px-4 py-3 text-sm">
              {unhonouredNotice(unhonoured, selectedAncestry, ancestries)}
            </p>
          ) : null}
        </div>
      </section>

      {localQqMode && qqWorkspace ? (
        <div className="app-container pt-3.5">
          {sharedViewNotice ? (
            <p role="status" className="mb-3.5 rounded-[6px] border border-[#e2e4e8] bg-muted px-4 py-3 text-sm">
              {sharedViewNotice}
            </p>
          ) : null}
          {localQqChangedNotice ? (
            <p role="status" className="mb-3.5 rounded-[6px] border border-[#e2e4e8] bg-muted px-4 py-3 text-sm">
              {localQqChangedNotice}
            </p>
          ) : null}
          <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
            {plotSwitcher}
            <div className="flex flex-wrap items-center gap-2.5">
              {localQqViewHref ? (
                <CopyCurrentView href={localQqViewHref} />
              ) : (
                <button
                  type="button"
                  disabled
                  className={cn(
                    "inline-flex min-h-11 items-center gap-1.5 rounded-[6px] border border-[#e2e4e8] bg-white px-3 text-[13px] font-semibold disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-[38px]",
                    focusRing,
                  )}
                >
                  <LinkIcon aria-hidden="true" className="size-3.5" />
                  Copy current view
                </button>
              )}
              {otherGroup && datasetCapabilities(dataset).comparisons.additive ? (
                <Link
                  prefetch={false}
                  className={cn(
                    "inline-flex min-h-11 items-center rounded-[6px] border border-[#e2e4e8] bg-white px-3 text-[13px] font-semibold hover:bg-muted hover:no-underline sm:min-h-[38px]",
                    focusRing,
                  )}
                  href={comparisonHref(dataset, { mode: "miami", trait, groups: [selectedAncestry, otherGroup], window: null })}
                >
                  Compare analysis groups
                </Link>
              ) : null}
            </div>
          </div>
          <Suspense
            fallback={
              <div className="grid items-start gap-6 min-[1100px]:grid-cols-[minmax(0,1fr)_352px]">
                <div className="grid h-[420px] place-items-center rounded-[6px] border border-[#e2e4e8] bg-white text-[13px] text-muted-foreground">
                  Preparing the QQ plot&hellip;
                </div>
                <div className="hidden h-[360px] rounded-[6px] border border-[#e2e4e8] bg-white min-[1100px]:block" aria-hidden="true" />
              </div>
            }
          >
            <QqWorkspace
              key={`${trait}|${selectedAncestry}`}
              result={qqWorkspace}
              ancestryLabel={ancestryLabel}
              searchParams={requestedSearchParams}
            />
          </Suspense>
          <div className="mt-8">
            {about}
          </div>
          <dl className="mt-6 flex flex-wrap gap-x-6 gap-y-1 border-t border-[#e2e4e8] pt-4 text-xs text-muted-foreground">
            <div className="flex gap-1">
              <dt>Genome build</dt>
              <dd className="font-mono text-foreground/70">{genomeBuild}</dd>
            </div>
            <div className="flex gap-1">
              <dt>Data release</dt>
              <dd className="font-mono text-foreground/70">{releaseId}</dd>
            </div>
          </dl>
        </div>
      ) : (
        /* Keyed by stratum: the selection, search and paging belong to ONE
           stratum's loci, and a stratum switch is a server navigation that would
           otherwise keep this instance, and its selection, alive. */
        <PhenotypeExplorer
          key={`${trait}|${selectedAncestry}`}
          trait={trait}
          traitLabel={label}
          ancestry={selectedAncestry}
          strata={strata}
          loci={loci}
          candidateProvenance={candidateProvenance}
          cap={LOCI_CAP}
          result={workspace}
          initialFocus={focus}
          focusedLocus={focusedLocus}
          initialFocusStatus={initialFocusStatus}
          initialView={shared.state}
          sharedViewNotice={sharedViewNotice}
          expectedSnapshot={shared.expectedSnapshot}
          fullSeries={fullSeries}
          sourceDownload={sourceDownload}
          releaseId={releaseId}
          plotMode={plotMode}
          plotSwitcher={plotSwitcher}
          publicQq={plotMode === "qq" ? publicQq : null}
          publicQqStatus={plotMode === "qq" ? publicQqStatus : undefined}
          about={about}
        />
      )}
    </>
  );
}
