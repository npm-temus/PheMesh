import "server-only";
import { publicDatasetContext, withDatasetData } from "@/lib/pheweb/dataset-context";
import Link from "@/components/DatasetLink";
import { Suspense } from "react";
import Breadcrumb from "@/components/Breadcrumb";
import ListControls from "@/components/ListControls";
import Pagination from "@/components/Pagination";
import FilterSidebar, { type Facet } from "@/components/FilterSidebar";
import PValue from "@/components/PValue";
import { SigChip } from "@/components/Significance";
import { isGenomeWideSignificant } from "@/lib/constants";
import {
  getCategories, searchPhenotypes, isPhenoSortKey,
  type PhenoSortKey,
} from "@/lib/pheweb/queries";
import { getCatalog, type PhewebLocus, type PhewebSeries } from "@/lib/pheweb/catalog";
import { GeneLinks } from "@/components/associations/GeneLinks";
import { AssociationDataUnavailable } from "@/components/associations/AssociationDataUnavailable";
import { datasetCapabilities } from "@/lib/dataset-capabilities";
import type { Dataset } from "@/lib/datasets";
import { AnalysisModeNavigation } from "@/components/AnalysisModeNavigation";
import { isNoValidRelease } from "@/lib/pheweb/paths";
import { focusRing, formatCategoryLabel } from "@/lib/utils";
const PAGE_SIZE = 25;
const MAX_ALLELE_DISPLAY = 10;

type SampleCountMode = "case-control" | "samples" | null;
type LambdaMode = "median" | "gc001" | null;

interface CatalogTableFeatures {
  showVariantsTested: boolean;
  sampleCountMode: SampleCountMode;
  hasCases: boolean;
  hasQuantitativeSamples: boolean;
  lambdaMode: LambdaMode;
  showTopVariant: boolean;
  hasBestPval: boolean;
  hasNearestGenes: boolean;
}

function categoryLabel(category: string): string {
  return formatCategoryLabel(category);
}

/** Accept `?k=a&k=b` and legacy `?k=a,b` alike without splitting valid options that contain commas. */
function parseMulti(raw: string | string[] | undefined, valid: readonly string[]): string[] {
  if (raw == null) return [];
  const validSet = new Set(valid);
  const seen = new Set<string>();
  const values = Array.isArray(raw) ? raw : [raw];
  for (const value of values) {
    if (validSet.has(value)) {
      seen.add(value);
      continue;
    }
    const trimmedValue = value.trim();
    if (validSet.has(trimmedValue)) {
      seen.add(trimmedValue);
      continue;
    }
    for (const part of value.split(",")) {
      const trimmed = part.trim();
      if (trimmed && validSet.has(trimmed)) seen.add(trimmed);
    }
  }
  return Array.from(seen);
}

/** Match client `searchParams.get()`: repeated scalar params take the first value. */
function firstParam(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

function sampleCountModeFromSeries(series: readonly PhewebSeries[]): SampleCountMode {
  if (series.some((entry) => entry.numCases != null || entry.numControls != null)) {
    return "case-control";
  }
  if (series.some((entry) => entry.numSamples != null)) {
    return "samples";
  }
  return null;
}

function lambdaModeFromSeries(series: readonly PhewebSeries[]): LambdaMode {
  if (series.some((entry) => entry.lambdaGC != null)) return "median";
  if (series.some((entry) => entry.gcLambdaAtHundredth != null)) return "gc001";
  return null;
}

function tableFeaturesFromSeries(dataset: Dataset, series: readonly PhewebSeries[]): CatalogTableFeatures {
  const sampleCountMode = sampleCountModeFromSeries(series);
  return {
    showVariantsTested:
      dataset.source === "public" ? false : series.some((entry) => entry.numVariantsTested != null),
    sampleCountMode,
    hasCases: series.some((entry) => entry.numCases != null),
    hasQuantitativeSamples: series.some(
      (entry) => entry.numCases == null && entry.numControls == null && entry.numSamples != null,
    ),
    lambdaMode: lambdaModeFromSeries(series),
    showTopVariant: series.some((entry) => entry.best != null),
    hasBestPval:
      series.length === 0
        ? true
        : series.some((entry) => entry.best?.pval != null && Number.isFinite(entry.best.pval)),
    hasNearestGenes: series.some((entry) => (entry.best?.nearestGenes.length ?? 0) > 0),
  };
}

function defaultSortKeyForFeatures(features: CatalogTableFeatures): PhenoSortKey {
  return features.hasBestPval ? "best_pval" : "num_peaks";
}

/** Read table capabilities from the full dataset catalog so columns and sort options never flicker across pages or empty filters. */
function catalogSeriesForDataset(dataset: Dataset): readonly PhewebSeries[] | undefined {
  try {
    return dataset.source === "public"
      ? publicDatasetContext()?.catalog.series
      : getCatalog().series;
  } catch (error) {
    if (isNoValidRelease(error)) return undefined;
    throw error;
  }
}

function availableSortKeys(features: CatalogTableFeatures): ReadonlySet<PhenoSortKey> {
  const keys = new Set<PhenoSortKey>(["num_peaks", "trait"]);
  if (features.hasBestPval) keys.add("best_pval");
  if (features.hasCases) keys.add("num_cases");
  if (
    features.sampleCountMode === "samples" ||
    (features.sampleCountMode === "case-control" && features.hasQuantitativeSamples)
  ) {
    keys.add("num_samples");
  }
  if (features.showVariantsTested) keys.add("num_tested");
  return keys;
}

function resolveTableMinWidth(features: CatalogTableFeatures, showCategory: boolean): string {
  const weight =
    520 +
    (showCategory ? 110 : 0) +
    (features.sampleCountMode === "case-control" ? 130 : features.sampleCountMode === "samples" ? 85 : 0) +
    (features.showVariantsTested ? 105 : 0) +
    (features.lambdaMode !== null ? 64 : 0) +
    (features.showTopVariant ? 155 : 0);
  if (weight > 1040) return "min-w-[1040px]";
  if (weight > 950) return "min-w-[960px]";
  if (weight > 860) return "min-w-[880px]";
  if (weight > 760) return "min-w-[800px]";
  if (weight > 640) return "min-w-[700px]";
  return "min-w-[580px]";
}

function truncateAllele(allele: string): string {
  return allele.length > MAX_ALLELE_DISPLAY
    ? `${allele.slice(0, MAX_ALLELE_DISPLAY - 1)}…`
    : allele;
}

function TopVariantCell({ locus }: { locus: PhewebLocus | null }) {
  if (!locus) return <span className="text-muted-foreground">—</span>;
  const posText = locus.pos.toLocaleString("en-US");
  const full = `${locus.chrom}:${posText} ${locus.ref}/${locus.alt}`;
  const refShort = truncateAllele(locus.ref);
  const altShort = truncateAllele(locus.alt);
  const truncated = refShort !== locus.ref || altShort !== locus.alt;
  const display = truncated ? `${locus.chrom}:${posText} ${refShort}/${altShort}` : full;
  return (
    <div>
      <Link
        href={`/variant/${encodeURIComponent(locus.variantId)}`}
        prefetch={false}
        title={truncated ? `${full} — open variant PheWAS` : `Open variant PheWAS for ${full}`}
        className={`whitespace-nowrap rounded-[2px] font-mono text-[12px] font-medium leading-5 text-[#2d5da1] transition-colors hover:text-[#584199] hover:underline ${focusRing}`}
      >
        {display}
      </Link>
      {locus.rsids.length > 0 && (
        <div
          className="mt-0.5 whitespace-nowrap font-mono text-[11px] leading-tight text-muted-foreground"
          title={locus.rsids.length > 1 ? locus.rsids.join(", ") : undefined}
        >
          {locus.rsids[0]}
          {locus.rsids.length > 1 ? ` +${locus.rsids.length - 1}` : ""}
        </div>
      )}
    </div>
  );
}

function formatLambdaValue(value: number | null): string | null {
  return value != null && Number.isFinite(value) ? value.toFixed(2) : null;
}

function SampleCountCell({
  series,
  mode,
}: {
  series: PhewebSeries;
  mode: Exclude<SampleCountMode, null>;
}) {
  if (mode === "samples") {
    if (series.numSamples == null) {
      return <span className="text-muted-foreground">—</span>;
    }
    return (
      <span className="font-medium text-foreground">
        {series.numSamples.toLocaleString("en-US")}
      </span>
    );
  }
  if (series.numCases != null || series.numControls != null) {
    return (
      <span>
        <span className={series.numCases != null ? "font-medium text-foreground" : "text-muted-foreground"}>
          {series.numCases != null ? series.numCases.toLocaleString("en-US") : "—"}
        </span>
        <span className="text-muted-foreground">{" / "}</span>
        <span className="text-muted-foreground">
          {series.numControls != null ? series.numControls.toLocaleString("en-US") : "—"}
        </span>
      </span>
    );
  }
  if (series.numSamples != null) {
    return (
      <span className="text-muted-foreground" title="Total samples">
        {series.numSamples.toLocaleString("en-US")}
      </span>
    );
  }
  return <span className="text-muted-foreground">—</span>;
}

export async function renderPhenotypesPage({ dataset, searchParams: params }: { dataset: Dataset; searchParams: Record<string, string | string[] | undefined> }) {
  const publicSource = dataset.source === "public";
  const capabilities = datasetCapabilities(dataset);
  const q = firstParam(params.q) ?? "";
  const rawSort = firstParam(params.sortBy) ?? "";
  const explicitSortBy: PhenoSortKey | null = isPhenoSortKey(rawSort) ? rawSort : null;
  const rawPage = Number(firstParam(params.page) ?? "1");
  const requestedPage = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const sigOnly = firstParam(params.sig) === "1";

  /* An unreadable data directory is an expected operational state, not a fault.
     Both reads below go through `getPhewebPaths`, which stamps
     `code: "NO_VALID_RELEASE"` when the tree is absent or incomplete — so this
     page answers it with the app's own notice the way the home, about and trait
     pages do, instead of handing the error boundary a raw fault. This
     classifies only that coded failure and adds no readiness gate of its own;
     anything without the code keeps propagating. */
  let allCategories: ReturnType<typeof getCategories>;
  let results: ReturnType<typeof searchPhenotypes>;
  let page = requestedPage;
  let totalPages = 1;
  let features: CatalogTableFeatures = {
    showVariantsTested: false,
    sampleCountMode: null,
    hasCases: false,
    hasQuantitativeSamples: false,
    lambdaMode: null,
    showTopVariant: false,
    hasBestPval: true,
    hasNearestGenes: false,
  };
  let sortBy: PhenoSortKey = explicitSortBy ?? "best_pval";
  try {
    ({ allCategories, results, page, totalPages, features, sortBy } = await withDatasetData(dataset, ["phenotypes"], async () => {
      const allCategories = getCategories();
      const categories = parseMulti(params.cat, allCategories.map((c) => c.category));
      const catalogSeries = catalogSeriesForDataset(dataset);
      const catalogFeatures = catalogSeries ? tableFeaturesFromSeries(dataset, catalogSeries) : null;
      const initialDefaultSort: PhenoSortKey = catalogFeatures
        ? defaultSortKeyForFeatures(catalogFeatures)
        : "best_pval";
      const initialAllowed = catalogFeatures ? availableSortKeys(catalogFeatures) : null;
      const initialSortBy: PhenoSortKey =
        explicitSortBy && (!initialAllowed || initialAllowed.has(explicitSortBy))
          ? explicitSortBy
          : initialDefaultSort;
      const initial = searchPhenotypes({
        q,
        categories,
        sigOnly,
        sortBy: initialSortBy,
        page: requestedPage,
        limit: PAGE_SIZE,
      });
      const totalPages = Math.max(1, Math.ceil(initial.total / PAGE_SIZE));
      const page = Math.min(requestedPage, totalPages);
      const features = catalogFeatures ?? tableFeaturesFromSeries(dataset, initial.rows);
      const allowedSortKeys = availableSortKeys(features);
      const fallbackSortBy = defaultSortKeyForFeatures(features);
      const effectiveSortBy: PhenoSortKey =
        explicitSortBy && allowedSortKeys.has(explicitSortBy)
          ? explicitSortBy
          : fallbackSortBy;
      const results =
        effectiveSortBy !== initialSortBy || (page !== requestedPage && initial.rows.length === 0 && initial.total > 0)
          ? searchPhenotypes({ q, categories, sigOnly, sortBy: effectiveSortBy, page, limit: PAGE_SIZE })
          : initial;
      return { allCategories, results, page, totalPages, features, sortBy: effectiveSortBy };
    }));
  } catch (error) {
    if (!isNoValidRelease(error)) throw error;
    return (
      <div className="app-container pt-5 pb-8">
        <div className="[&_nav]:mb-1.5 [&_nav]:text-xs">
          <Breadcrumb items={[{ label: "Home", href: "/" }, { label: "Phenotypes" }]} />
        </div>
        <div className="mb-5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2">
          <h1 className="font-heading text-[22px] font-bold leading-tight tracking-tight text-foreground">
            Phenotypes
          </h1>
          <AnalysisModeNavigation dataset={dataset} active="additive" />
        </div>
        <AssociationDataUnavailable />
      </div>
    );
  }
  const { rows, total } = results;
  const {
    showVariantsTested,
    sampleCountMode,
    hasCases,
    hasQuantitativeSamples,
    lambdaMode,
    showTopVariant,
    hasBestPval,
    hasNearestGenes,
  } = features;
  const showCategory = allCategories.some((entry) => Boolean(entry.category.trim()));
  const tableMinWidth = resolveTableMinWidth(features, showCategory);
  const showLargestNSort =
    sampleCountMode === "samples" ||
    (sampleCountMode === "case-control" && hasQuantitativeSamples);

  const facets: Facet[] = [
    {
      kind: "toggle",
      param: "sig",
      label: "Genome-wide significant only",
      description: "p ≤ 5×10⁻⁸",
    },
  ];
  if (allCategories.length > 0) {
    facets.push({
      kind: "multi",
      param: "cat",
      title: "Category",
      options: allCategories.map((c) => ({
        value: c.category,
        label: categoryLabel(c.category),
        count: c.count,
      })),
    });
  }

  return (
    <div className="app-container pt-5 pb-8">
      <div className="[&_nav]:mb-1.5 [&_nav]:text-xs">
        <Breadcrumb items={[{ label: "Home", href: "/" }, { label: "Phenotypes" }]} />
      </div>
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="font-heading text-[22px] font-bold leading-tight tracking-tight text-foreground">
            Phenotypes
          </h1>
          <span className="inline-flex items-center rounded-md border border-[#e2e4e8] bg-[#f4f5f8] px-2.5 py-0.5 font-mono text-xs font-medium tabular-nums text-[#525866]">
            {total.toLocaleString("en-US")} {total === 1 ? "phenotype" : "phenotypes"}
          </span>
          {dataset.genomeBuild && (
            <span className="inline-flex items-center rounded-md border border-[#e2e4e8] bg-white px-2 py-0.5 font-mono text-[11.5px] font-medium text-[#525866]">
              {dataset.genomeBuild}
            </span>
          )}
        </div>
        <AnalysisModeNavigation dataset={dataset} active="additive" />
      </div>

      <div className="flex flex-col gap-6 md:flex-row">
        <aside className="md:w-64 lg:w-[272px] md:flex-shrink-0 md:sticky md:top-[68px] md:max-h-[calc(100vh-84px)] md:overflow-y-auto md:self-start">
          <Suspense fallback={null}><FilterSidebar facets={facets} /></Suspense>
        </aside>

        <div className="min-w-0 flex-1">
          <Suspense fallback={null}>
            <ListControls
              q={q} sortBy={sortBy} page={page} total={total}
              limit={PAGE_SIZE} entityNoun="phenotypes" searchEntityType="trait"
              searchPlaceholder={
                showTopVariant
                  ? "Search phenotypes, codes, categories, genes, or lead variants…"
                  : "Search phenotypes, codes, or categories…"
              }
              sortOptions={[
                ...(hasBestPval ? [{ key: "best_pval", label: "Best P-value", defaultOrder: "asc" as const }] : []),
                { key: "num_peaks", label: "Most loci", defaultOrder: "desc" as const },
                { key: "trait", label: "Name", defaultOrder: "asc" as const },
                ...(hasCases ? [{ key: "num_cases", label: "Most cases", defaultOrder: "desc" as const }] : []),
                ...(showLargestNSort ? [{ key: "num_samples", label: "Largest N", defaultOrder: "desc" as const }] : []),
                ...(showVariantsTested ? [{ key: "num_tested", label: "Most variants tested", defaultOrder: "desc" as const }] : []),
              ]}
            />
          </Suspense>

          <p className="mb-3 text-xs text-muted-foreground">
            {publicSource
              ? capabilities.stratifiedGroups
                ? "Each row is one phenotype, shown for the analysis group with its strongest association."
                : "Each row is one phenotype from the selected study cohort."
              : "Each row is one phenotype, shown for the ancestry with its strongest association."}{" "}
            Signal counts loci with p ≤ 5×10<sup>−8</sup>;{" "}
            {showTopVariant
              ? "top variant, best p-value, and nearest genes refer to the lead locus"
              : hasNearestGenes
                ? "nearest genes refer to the best variant"
                : "open a phenotype to inspect its Manhattan plot, lead loci, and nearest genes"}.
            {lambdaMode === "median"
              ? <> λ<sub>GC</sub> is median genomic inflation (0.5 quantile).</>
              : lambdaMode === "gc001"
                ? <> GC λ<sub>0.01</sub> is reported at the 0.01 tail quantile (reflects both polygenicity and inflation, not median λ<sub>GC</sub>).</>
                : null}
          </p>

          {rows.length === 0 ? (
            <div className="mt-2 rounded-md border border-[#e2e4e8] bg-white px-6 py-10 text-center shadow-[0_1px_2px_rgba(16,24,40,0.03)]">
              <p className="font-heading text-sm font-semibold text-foreground">
                No phenotypes match these filters.
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Try broadening your search terms or clearing active sidebar filters.
              </p>
            </div>
          ) : (
            <div
              className="overflow-x-auto rounded-md border border-[#e2e4e8] bg-white shadow-[0_1px_2px_rgba(16,24,40,0.03)]"
              role="region"
              aria-label="Phenotype results"
              tabIndex={0}
            >
              <table className={`w-full ${tableMinWidth} text-sm`}>
                <caption className="sr-only">Phenotype association results</caption>
                <thead className="border-b border-[#e2e4e8] bg-[#f8f9fb] text-left font-heading text-[11px] font-semibold uppercase tracking-[0.05em] text-[#525866]">
                  <tr>
                    <th scope="col" className="py-2.5 pl-4 pr-3">Phenotype</th>
                    {showCategory && <th scope="col" className="w-[1%] whitespace-nowrap px-3 py-2.5">Category</th>}
                    {sampleCountMode !== null && (
                      <th scope="col" className="w-[1%] whitespace-nowrap px-3 py-2.5 text-right">
                        {sampleCountMode === "case-control" ? "Cases / Controls" : "Samples"}
                      </th>
                    )}
                    {showVariantsTested && <th scope="col" className="w-[1%] whitespace-nowrap px-3 py-2.5 text-right">Variants tested</th>}
                    {lambdaMode !== null && (
                      <th
                        scope="col"
                        title={
                          lambdaMode === "median"
                            ? "Median genomic inflation factor (λ₀.₅)"
                            : "Genomic control λ at the 0.01 (1%) tail quantile — reflects both polygenic signal and inflation, not median λ_GC"
                        }
                        className="w-[1%] whitespace-nowrap px-3 py-2.5 text-right"
                      >
                        {lambdaMode === "median" ? (
                          <><span className="normal-case">λ</span><sub className="ml-px text-[9px] font-semibold">GC</sub></>
                        ) : (
                          <>GC <span className="normal-case">λ</span><sub className="ml-px text-[9px] font-semibold">0.01</sub></>
                        )}
                      </th>
                    )}
                    <th scope="col" className="w-[1%] whitespace-nowrap px-3 py-2.5">Signal</th>
                    {showTopVariant && (
                      <th
                        scope="col"
                        title={dataset.genomeBuild ? `Strongest variant (${dataset.genomeBuild}, REF/ALT)` : "Strongest variant (REF/ALT)"}
                        className="w-[1%] whitespace-nowrap px-3 py-2.5"
                      >
                        Top variant
                      </th>
                    )}
                    <th scope="col" className="w-[1%] whitespace-nowrap px-3 py-2.5 text-right">Best P-value</th>
                    <th scope="col" className="w-[16%] min-w-[136px] max-w-[220px] whitespace-nowrap py-2.5 pl-3 pr-4">Nearest gene</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#eaecf0]">
                  {/* `s` is the phenotype's strongest series (`strongestSeries`): every figure
                      on the row, the gene links and the stratum the name opens are its. The
                      id under the name is the TRAIT, which for a series in a prefixed stratum
                      is not its phenocode (`B_fan8_height_value`): a list that no longer names
                      ancestry must not show one in its ids. */}
                  {rows.map((s) => {
                    const formattedCategory = s.category?.trim() ? categoryLabel(s.category.trim()) : null;
                    const lambdaText =
                      lambdaMode === "median"
                        ? formatLambdaValue(s.lambdaGC)
                        : lambdaMode === "gc001"
                          ? formatLambdaValue(s.gcLambdaAtHundredth)
                          : null;
                    return (
                    <tr key={s.trait} className="group transition-colors hover:bg-[#f9f8fc]">
                      <th scope="row" className="min-w-52 py-2.5 pl-4 pr-3 text-left align-top font-normal">
                        <Link
                          href={`/pheno/${encodeURIComponent(s.trait)}?ancestry=${s.ancestry}`}
                          prefetch={false}
                          className={`rounded-[2px] font-heading text-[13.5px] font-semibold leading-snug text-[#1f2937] transition-colors group-hover:text-[#584199] hover:text-[#584199] hover:underline ${focusRing}`}>
                          {s.traitLabel}
                        </Link>
                        <div className="mt-0.5 break-all font-mono text-[11px] leading-tight text-muted-foreground">
                          {s.trait}
                        </div>
                      </th>
                      {showCategory && (
                        <td className="w-[1%] whitespace-nowrap px-3 py-2.5 align-top">
                          {formattedCategory ? (
                            <span
                              title={formattedCategory}
                              className="inline-flex max-w-[200px] items-center rounded-md border border-[#e5e7eb] bg-[#f4f5f8] px-2 py-0.5 text-[11.5px] font-medium leading-4 text-[#374151]"
                            >
                              <span className="truncate">{formattedCategory}</span>
                            </span>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </td>
                      )}
                      {sampleCountMode !== null && (
                        <td className="w-[1%] whitespace-nowrap px-3 py-2.5 text-right align-top font-mono text-[12px] leading-5 tabular-nums">
                          <SampleCountCell series={s} mode={sampleCountMode} />
                        </td>
                      )}
                      {showVariantsTested && (
                        <td className="w-[1%] whitespace-nowrap px-3 py-2.5 text-right align-top font-mono text-[12px] leading-5 tabular-nums text-muted-foreground">
                          {s.numVariantsTested?.toLocaleString("en-US") ?? "—"}
                        </td>
                      )}
                      {lambdaMode !== null && (
                        <td className="w-[1%] whitespace-nowrap px-3 py-2.5 text-right align-top font-mono text-[12px] leading-5 tabular-nums text-foreground/80">
                          {lambdaText ?? <span className="text-muted-foreground">—</span>}
                        </td>
                      )}
                      <td className="w-[1%] whitespace-nowrap px-3 py-2.5 align-top">
                        <SigChip count={s.numPeaks} />
                      </td>
                      {showTopVariant && (
                        <td className="w-[1%] whitespace-nowrap px-3 py-2.5 align-top">
                          <TopVariantCell locus={s.best} />
                        </td>
                      )}
                      <td className="w-[1%] whitespace-nowrap px-3 py-2.5 text-right align-top leading-5">
                        <PValue
                          pval={s.best?.pval ?? null}
                          size="table"
                          typographic
                          significant={isGenomeWideSignificant(s.best?.pval)}
                          className="text-[12.5px]"
                        />
                      </td>
                      <td className="w-[16%] min-w-[136px] max-w-[220px] break-words py-2.5 pl-3 pr-4 align-top text-[12px] leading-5">
                        <GeneLinks
                          genes={s.best?.nearestGenes ?? []}
                          context={s.best ? { trait: s.trait, ancestry: s.ancestry, focus: s.best.variantId } : undefined}
                          linkClassName="font-medium text-[#2d5da1] hover:text-[#584199]"
                        />
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <Suspense fallback={null}>
            <Pagination page={page} totalPages={totalPages} />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
