"use client";

import { useMemo, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from "lucide-react";
import Link from "@/components/DatasetLink";
import { useDataset } from "@/components/DatasetProvider";
import PValue from "@/components/PValue";
import { GeneLinks } from "@/components/associations/GeneLinks";
import { variantRegionHref } from "@/features/regional-page/links";
import {
  buildTopHitsExport,
  buildTopHitsProvenanceExport,
  saveFile,
  type TopHitsExportContext,
  type TopHitsExportFormat,
} from "@/features/top-hits/export";
import {
  DEFAULT_TOP_HITS_FILTER,
  DEFAULT_TOP_HITS_PAGE_SIZE,
  NO_VALUE,
  TOP_HITS_PAGE_SIZES,
  TOP_HITS_SORT_KEYS,
  TOP_HITS_SORT_LABEL,
  describeTopHitsFilters,
  filterAndSortTopHits,
  formatTopHitAf,
  formatTopHitEffect,
  hasActiveTopHitsFilters,
  isTopHitsPageSize,
  isTopHitsSortKey,
  mhcWindowForBuild,
  paginateTopHits,
  summarizeTopHits,
  type TopHitRow,
  type TopHitsFilter,
  type TopHitsPageSize,
} from "@/features/top-hits/model";
import { control, linkButton, PAGER_ICON_BUTTON } from "@/features/variant-page/controls";
import { ExportMenu, type ExportItem } from "@/features/variant-page/export-menu";
import { formatCount, plural } from "@/features/variant-page/format";
import { createAncestryLookup, type AncestryInfo } from "@/lib/ancestry";
import { isGenomeWideSignificant } from "@/lib/constants";
import { datasetGroupLabel } from "@/lib/datasets";
import type { GenomeBuild } from "@/lib/genomics/genome-build";
import type { PhewebTopHit } from "@/lib/pheweb/catalog";
import type { ReleaseKind } from "@/lib/pheweb/provenance";
import { isPValueUnderflow } from "@/lib/pvalues";
import { cn, focusRing, formatCategoryLabel } from "@/lib/utils";

/** AA-safe pale hover tint (matches LociTable and contrast.test.ts). */
const ROW_HOVER = "hover:bg-[#f9f8fc]";

const MAX_ALLELE_DISPLAY = 12;

function truncateAllele(allele: string): string {
  return allele.length > MAX_ALLELE_DISPLAY
    ? `${allele.slice(0, MAX_ALLELE_DISPLAY - 1)}…`
    : allele;
}

function variantDisplay(hit: Pick<PhewebTopHit, "chrom" | "pos" | "ref" | "alt">): {
  short: string;
  full: string;
  truncated: boolean;
} {
  const posText = formatCount(hit.pos);
  const full = `${hit.chrom}:${posText} ${hit.ref}/${hit.alt}`;
  const refShort = truncateAllele(hit.ref);
  const altShort = truncateAllele(hit.alt);
  const truncated = refShort !== hit.ref || altShort !== hit.alt;
  return {
    short: truncated ? `${hit.chrom}:${posText} ${refShort}/${altShort}` : full,
    full,
    truncated,
  };
}

function collapsedTooltip(row: TopHitRow, groupPluralLower: string): string {
  if (row.collapsedTraits.length > 0) {
    const listed = row.collapsedTraits.join(", ");
    if (row.collapsedCount > row.collapsedTraits.length) {
      return `Also associated with: ${listed} (${formatCount(row.collapsedCount)} additional ${plural(row.collapsedCount, "row", "rows")})`;
    }
    return `Also associated with: ${listed}`;
  }
  return `${formatCount(row.collapsedCount)} additional ${plural(row.collapsedCount, "association", "associations")} for this variant across other ${groupPluralLower}`;
}

function collapsedBadgeLabel(row: TopHitRow): string {
  if (row.collapsedTraits.length === 0) {
    return `+${formatCount(row.collapsedCount)} ${plural(row.collapsedCount, "group", "groups")}`;
  }
  if (row.collapsedCount > row.collapsedTraits.length) {
    return `+${formatCount(row.collapsedTraits.length)} ${plural(row.collapsedTraits.length, "trait", "traits")} · ${formatCount(row.collapsedCount)} rows`;
  }
  return `+${formatCount(row.collapsedCount)} ${plural(row.collapsedCount, "trait", "traits")}`;
}

export interface TopHitsExplorerProps {
  hits: readonly PhewebTopHit[];
  total: number;
  cap: number;
  /** Plain serializable ancestry records (never pass `AncestryLookup` across Server→Client). */
  ancestries: readonly AncestryInfo[];
  genomeBuild: GenomeBuild | null;
  publicSource: boolean;
  datasetId: string;
  releaseId: string;
  releaseKind: ReleaseKind;
}

export function TopHitsExplorer({
  hits,
  total,
  cap,
  ancestries,
  genomeBuild,
  publicSource,
  datasetId,
  releaseId,
  releaseKind,
}: TopHitsExplorerProps) {
  const dataset = useDataset();
  const groupSingular = datasetGroupLabel(dataset, false);
  const groupPlural = datasetGroupLabel(dataset, true);
  const groupPluralLower = groupPlural.toLowerCase();

  const ancestryLookup = useMemo(() => createAncestryLookup(ancestries), [ancestries]);
  const ancestryOrder = useMemo(() => ancestries.map((entry) => entry.id), [ancestries]);

  const summary = useMemo(
    () => summarizeTopHits(hits, total, genomeBuild, ancestryOrder),
    [hits, total, genomeBuild, ancestryOrder],
  );

  const [filter, setFilter] = useState<TopHitsFilter>(DEFAULT_TOP_HITS_FILTER);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<TopHitsPageSize>(DEFAULT_TOP_HITS_PAGE_SIZE);

  const updateFilter = (patch: Partial<TopHitsFilter>) => {
    setFilter((current) => ({ ...current, ...patch }));
    setPage(1);
  };

  const clearFilters = () => {
    setFilter((current) => ({ ...DEFAULT_TOP_HITS_FILTER, sort: current.sort }));
    setPage(1);
  };

  const ordered = useMemo(
    () => filterAndSortTopHits(hits, filter, genomeBuild),
    [hits, filter, genomeBuild],
  );
  const paged = useMemo(
    () => paginateTopHits(ordered, page, pageSize),
    [ordered, page, pageSize],
  );

  const filtersActive = hasActiveTopHitsFilters(filter);
  const filterLine = useMemo(
    () => describeTopHitsFilters(filter, (id) => ancestryLookup.label(id)),
    [filter, ancestryLookup],
  );

  const showAncestryColumn = ancestries.length > 1 || summary.ancestriesPresent.length > 1;
  const singleCohortLabel =
    !showAncestryColumn && summary.ancestriesPresent.length === 1
      ? ancestryLookup.label(summary.ancestriesPresent[0].id)
      : !showAncestryColumn && ancestries.length === 1
        ? ancestries[0].label
        : null;

  const showCategorySelect = summary.categories.length > 1;
  const showAncestrySelect = summary.ancestriesPresent.length > 1;
  const showChromSelect = summary.chromosomes.length > 1;
  const showUniqueToggle = summary.loaded > summary.uniqueVariants;
  const showMhcToggle = summary.mhcCount > 0;
  const hasFacetSelects = showCategorySelect || showAncestrySelect || showChromSelect;
  const hasSmartToggles = showUniqueToggle || showMhcToggle;
  const hasFilterRow = hasFacetSelects || hasSmartToggles;

  const mhcWindow = mhcWindowForBuild(genomeBuild);
  const mhcStartMb = mhcWindow.start / 1_000_000;
  const mhcEndMb = mhcWindow.end / 1_000_000;
  const mhcTitle = `Exclude extended MHC region (chr6:${mhcStartMb}-${mhcEndMb} Mb${genomeBuild ? `, ${genomeBuild}` : ""}; ${formatCount(summary.mhcCount)} ${plural(summary.mhcCount, "locus", "loci")})`;

  const exportItems = useMemo<ExportItem[]>(() => {
    const baseContext = {
      datasetId,
      releaseId,
      releaseKind,
      genomeBuild,
      rowsLoaded: summary.loaded,
      totalLoci: summary.total,
      hasValidSe: summary.hasValidSe,
    };
    const allContext: TopHitsExportContext = {
      ...baseContext,
      scope: "all",
      filterSummary: null,
    };
    const filteredContext: TopHitsExportContext = {
      ...baseContext,
      scope: "filtered",
      filterSummary: filterLine,
    };
    const download = (
      format: TopHitsExportFormat,
      rows: readonly PhewebTopHit[],
      context: TopHitsExportContext,
    ) => {
      saveFile(buildTopHitsExport(format, rows, context));
    };

    if (!filtersActive) {
      return [
        { label: "Top hits · TSV", onSelect: () => download("tsv", ordered, allContext) },
        { label: "Top hits · CSV", onSelect: () => download("csv", ordered, allContext) },
        { label: "Top hits · JSON + metadata", onSelect: () => download("json", ordered, allContext) },
        {
          label: "Provenance · JSON",
          onSelect: () => saveFile(buildTopHitsProvenanceExport(ordered, allContext)),
        },
      ];
    }

    const items: ExportItem[] = [];
    if (ordered.length > 0) {
      const countLabel = formatCount(ordered.length);
      items.push(
        { label: `Filtered (${countLabel}) · TSV`, onSelect: () => download("tsv", ordered, filteredContext) },
        { label: `Filtered (${countLabel}) · CSV`, onSelect: () => download("csv", ordered, filteredContext) },
        { label: `Filtered (${countLabel}) · JSON + metadata`, onSelect: () => download("json", ordered, filteredContext) },
      );
    }
    const loadedLabel = formatCount(summary.loaded);
    items.push(
      { label: `All loaded (${loadedLabel}) · TSV`, onSelect: () => download("tsv", hits, allContext) },
      { label: `All loaded (${loadedLabel}) · CSV`, onSelect: () => download("csv", hits, allContext) },
      { label: `All loaded (${loadedLabel}) · JSON + metadata`, onSelect: () => download("json", hits, allContext) },
      {
        label: "Provenance · JSON",
        onSelect: () =>
          saveFile(
            buildTopHitsProvenanceExport(
              ordered.length > 0 ? ordered : hits,
              ordered.length > 0 ? filteredContext : allContext,
            ),
          ),
      },
    );
    return items;
  }, [
    datasetId,
    releaseId,
    releaseKind,
    genomeBuild,
    summary.loaded,
    summary.total,
    summary.hasValidSe,
    filterLine,
    filtersActive,
    ordered,
    hits,
  ]);

  const exportNote = filtersActive
    ? `Filtered exports include the ${formatCount(ordered.length)} matching ${plural(ordered.length, "row", "rows")} with active filter provenance; “All loaded” exports all ${formatCount(summary.loaded)} loaded loci.`
    : `Exports all ${formatCount(summary.loaded)} loaded loci with provenance columns. Invalid SE ≤ 0 values are exported blank.`;

  if (hits.length === 0) {
    return (
      <div className="mt-6 rounded-[6px] border border-[#e2e4e8] bg-white p-8 text-center text-sm text-muted-foreground">
        No distinct candidate loci have a representative association at the
        top-hits threshold.
      </div>
    );
  }

  const first = ordered.length === 0 ? 0 : paged.start + 1;
  const last = paged.start + paged.rows.length;
  const repeatCount = summary.loaded - summary.uniqueVariants;
  const strongestAtFloor =
    summary.strongestPval !== null && isPValueUnderflow(summary.strongestPval);

  const headerSubtitleParts: string[] = [];
  if (filtersActive) {
    headerSubtitleParts.push(
      `${formatCount(ordered.length)} matching ${plural(ordered.length, "locus", "loci")} of ${formatCount(summary.loaded)}`,
    );
  } else {
    headerSubtitleParts.push(
      `Showing ${formatCount(first)}-${formatCount(last)} of ${formatCount(summary.loaded)} ${plural(summary.loaded, "locus", "loci")}`,
    );
  }
  if (singleCohortLabel) headerSubtitleParts.push(singleCohortLabel);
  if (genomeBuild) headerSubtitleParts.push(genomeBuild);

  return (
    <div className="mt-6 space-y-4">
      {/* Compact 4-metric KPI summary strip */}
      <dl
        aria-label="Top hits summary"
        className="grid grid-cols-2 gap-3 lg:grid-cols-4"
      >
        <div className="rounded-[6px] border border-[#e2e4e8] bg-white px-4 py-3">
          <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#4b5563]">
            Peak loci
          </dt>
          <dd className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="font-mono text-xl font-bold leading-tight tabular-nums text-foreground">
              {formatCount(summary.loaded)}
            </span>
            {summary.truncated ? (
              <span className="inline-flex items-center rounded bg-[#f4f5f8] px-1.5 py-0.5 text-[11px] font-medium text-[#4b5563]">
                of {formatCount(summary.total)} · capped
              </span>
            ) : publicSource ? (
              <span className="text-xs text-muted-foreground">Public summary</span>
            ) : (
              <span className="text-xs text-muted-foreground">All release loci</span>
            )}
          </dd>
        </div>

        <div className="rounded-[6px] border border-[#e2e4e8] bg-white px-4 py-3">
          <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#4b5563]">
            Unique variants
          </dt>
          <dd className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="font-mono text-xl font-bold leading-tight tabular-nums text-foreground">
              {formatCount(summary.uniqueVariants)}
            </span>
            <span className="text-xs text-muted-foreground">
              {repeatCount > 0
                ? showAncestryColumn
                  ? `${formatCount(repeatCount)} across traits & groups`
                  : `${formatCount(repeatCount)} shared across traits`
                : "1 locus per variant"}
            </span>
          </dd>
        </div>

        <div className="rounded-[6px] border border-[#e2e4e8] bg-white px-4 py-3">
          <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#4b5563]">
            Phenotypes
          </dt>
          <dd className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="font-mono text-xl font-bold leading-tight tabular-nums text-foreground">
              {formatCount(summary.uniquePhenotypes)}
            </span>
            <span className="text-xs text-muted-foreground">
              {summary.categories.length > 1
                ? `${formatCount(summary.categories.length)} categories`
                : showAncestryColumn
                  ? `${formatCount(summary.ancestriesPresent.length)} ${groupPluralLower}`
                  : singleCohortLabel ?? "represented"}
            </span>
          </dd>
        </div>

        <div className="rounded-[6px] border border-[#e2e4e8] bg-white px-4 py-3">
          <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#4b5563]">
            Strongest signal
          </dt>
          <dd className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <PValue
              pval={summary.strongestPval}
              size="stat"
              typographic
              significant={isGenomeWideSignificant(summary.strongestPval)}
            />
            <span className="text-xs text-muted-foreground">
              {strongestAtFloor ? "at display floor" : "lead locus"}
            </span>
          </dd>
        </div>
      </dl>

      {/* Main interactive table card */}
      <section
        aria-labelledby="top-hits-heading"
        className="min-w-0 rounded-[6px] border border-[#e2e4e8] bg-white"
      >
        {/* Card header */}
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 pb-3 pt-3.5">
          <div className="min-w-0">
            <h2 id="top-hits-heading" className="text-base font-bold leading-[1.3] text-foreground">
              Peak associations
            </h2>
            <p className="mt-[3px] text-xs text-muted-foreground">
              {headerSubtitleParts.join(" · ")}
            </p>
          </div>
          <ExportMenu items={exportItems} note={exportNote} />
        </div>

        {/* Toolbar: search + sort on line 1, conditional facets & smart toggles on line 2 */}
        <div className="space-y-2.5 border-t border-[#e2e4e8] px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-0 flex-[1_1_260px]">
              <SearchIcon
                className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <input
                type="search"
                aria-label="Search top hits"
                maxLength={200}
                placeholder="Search variant, rsID, gene, or phenotype…"
                value={filter.query}
                onChange={(event) => updateFilter({ query: event.target.value })}
                className="min-h-11 w-full rounded-[6px] border border-[#e2e4e8] bg-white pl-9 pr-3 text-sm text-foreground placeholder:text-muted-foreground focus-visible:border-[#584199] focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-[#584199] sm:min-h-[38px]"
              />
            </div>

            <label className="inline-flex items-center gap-2 text-[13px] text-[#4b5563]">
              Sort
              <select
                aria-label="Sort top hits"
                value={filter.sort}
                onChange={(event) => {
                  if (isTopHitsSortKey(event.target.value)) {
                    updateFilter({ sort: event.target.value });
                  }
                }}
                className={cn(control, "pl-3 text-foreground", focusRing)}
              >
                {TOP_HITS_SORT_KEYS.map((key) => (
                  <option key={key} value={key}>
                    {TOP_HITS_SORT_LABEL[key]}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {hasFilterRow ? (
            <div className="flex flex-wrap items-center gap-2">
              {showCategorySelect ? (
                <select
                  aria-label="Filter by category"
                  value={filter.category}
                  onChange={(event) => updateFilter({ category: event.target.value })}
                  className={cn(control, "max-w-[230px] pl-3 text-foreground", focusRing)}
                >
                  <option value="">All categories</option>
                  {summary.categories.map((cat) => (
                    <option key={cat.name} value={cat.name}>
                      {`${formatCategoryLabel(cat.name)} (${formatCount(cat.count)})`}
                    </option>
                  ))}
                </select>
              ) : null}

              {showAncestrySelect ? (
                <select
                  aria-label={`Filter by ${groupSingular.toLowerCase()}`}
                  value={filter.ancestry}
                  onChange={(event) => updateFilter({ ancestry: event.target.value })}
                  className={cn(control, "max-w-[220px] pl-3 text-foreground", focusRing)}
                >
                  <option value="">{`All ${groupPluralLower}`}</option>
                  {summary.ancestriesPresent.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {`${ancestryLookup.label(entry.id)} (${formatCount(entry.count)})`}
                    </option>
                  ))}
                </select>
              ) : null}

              {showChromSelect ? (
                <select
                  aria-label="Filter by chromosome"
                  value={filter.chrom}
                  onChange={(event) => updateFilter({ chrom: event.target.value })}
                  className={cn(control, "pl-3 text-foreground", focusRing)}
                >
                  <option value="">All chr</option>
                  {summary.chromosomes.map((chr) => (
                    <option key={chr.name} value={chr.name}>
                      {`chr${chr.name} (${formatCount(chr.count)})`}
                    </option>
                  ))}
                </select>
              ) : null}

              {hasFacetSelects && hasSmartToggles ? (
                <span aria-hidden="true" className="mx-0.5 hidden h-5 w-px bg-[#e2e4e8] sm:inline-block" />
              ) : null}

              {showUniqueToggle ? (
                <button
                  type="button"
                  aria-pressed={filter.uniqueVariants}
                  title={
                    showAncestryColumn
                      ? `Collapse repeated variants across traits and ${groupPluralLower} to their single strongest association`
                      : "Collapse repeated variants across traits to their single strongest association"
                  }
                  onClick={() => updateFilter({ uniqueVariants: !filter.uniqueVariants })}
                  className={cn(
                    control,
                    "inline-flex items-center gap-2 whitespace-nowrap px-3 text-foreground",
                    filter.uniqueVariants && "border-[#584199] bg-[#584199]/[.035]",
                    focusRing,
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "relative h-4 w-7 flex-none rounded-md",
                      filter.uniqueVariants ? "bg-[#584199]" : "bg-[#c3c8d2]",
                    )}
                  >
                    <span
                      className={cn(
                        "absolute top-0.5 size-3 rounded-sm bg-white transition-[left] duration-150 motion-reduce:transition-none",
                        filter.uniqueVariants ? "left-3.5" : "left-0.5",
                      )}
                    />
                  </span>
                  Unique variants
                  <span className="font-mono text-xs font-medium text-muted-foreground">
                    {formatCount(summary.uniqueVariants)}
                  </span>
                </button>
              ) : null}

              {showMhcToggle ? (
                <button
                  type="button"
                  aria-pressed={filter.excludeMhc}
                  title={mhcTitle}
                  onClick={() => updateFilter({ excludeMhc: !filter.excludeMhc })}
                  className={cn(
                    control,
                    "inline-flex items-center gap-2 whitespace-nowrap px-3 text-foreground",
                    filter.excludeMhc && "border-[#584199] bg-[#584199]/[.035]",
                    focusRing,
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "relative h-4 w-7 flex-none rounded-md",
                      filter.excludeMhc ? "bg-[#584199]" : "bg-[#c3c8d2]",
                    )}
                  >
                    <span
                      className={cn(
                        "absolute top-0.5 size-3 rounded-sm bg-white transition-[left] duration-150 motion-reduce:transition-none",
                        filter.excludeMhc ? "left-3.5" : "left-0.5",
                      )}
                    />
                  </span>
                  Exclude MHC
                  <span className="font-mono text-xs font-medium text-muted-foreground">
                    {formatCount(summary.mhcCount)}
                  </span>
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* Active filter summary line */}
        {filterLine !== null ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-[#eceef2] bg-[#fafbff] px-4 py-2 text-xs leading-normal text-[#4b5563]">
            <span>{filterLine}</span>
            <button
              type="button"
              onClick={clearFilters}
              className={cn("min-h-11 px-1 sm:min-h-[30px]", linkButton, focusRing)}
            >
              Clear all filters
            </button>
          </div>
        ) : null}

        {/* Semantic scrollable table OR friendly no-match empty state */}
        {ordered.length === 0 ? (
          <div className="border-t border-[#e2e4e8] px-4 py-12 text-center">
            <p className="text-sm font-medium text-foreground">
              No top hits match your current filters.
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Try broadening your search or clearing active filters.
            </p>
            <button
              type="button"
              onClick={clearFilters}
              className={cn(
                "mt-3 inline-flex min-h-11 items-center rounded-[6px] border border-[#e2e4e8] bg-white px-3.5 text-xs font-semibold text-[#2d5da1] hover:bg-muted hover:text-[#584199] sm:min-h-[34px]",
                focusRing,
              )}
            >
              Clear all filters
            </button>
          </div>
        ) : (
          <div
            className="overflow-x-auto border-t border-[#e2e4e8]"
            role="region"
            aria-label="Top associations"
            tabIndex={0}
          >
            <table className={cn("w-full text-sm", showAncestryColumn ? "min-w-[900px]" : "min-w-[800px]")}>
              <caption className="sr-only">
                Representative associations for distinct candidate loci
              </caption>
              <thead className="bg-[#f6f7f9] text-left text-xs font-semibold text-[#4b5563]">
                <tr>
                  <th
                    scope="col"
                    aria-sort={filter.sort === "position" ? "ascending" : undefined}
                    title="REF/ALT; Effect and AF are for the effect (ALT) allele"
                    className="px-4 py-2.5"
                  >
                    Variant
                  </th>
                  <th
                    scope="col"
                    aria-sort={filter.sort === "gene" ? "ascending" : undefined}
                    className="px-4 py-2.5"
                  >
                    Nearest gene
                  </th>
                  <th
                    scope="col"
                    aria-sort={filter.sort === "phenotype" ? "ascending" : undefined}
                    className="px-4 py-2.5"
                  >
                    Phenotype
                  </th>
                  {showAncestryColumn ? (
                    <th scope="col" className="whitespace-nowrap px-4 py-2.5">
                      {groupSingular}
                    </th>
                  ) : null}
                  <th
                    scope="col"
                    aria-sort={filter.sort === "pval" ? "ascending" : undefined}
                    className="whitespace-nowrap px-4 py-2.5 text-right"
                  >
                    P-value
                  </th>
                  <th
                    scope="col"
                    aria-sort={filter.sort === "effect" ? "descending" : undefined}
                    title="Effect size (β or log-OR) and standard error for the effect (ALT) allele"
                    className="whitespace-nowrap px-4 py-2.5 text-right"
                  >
                    Effect (SE)
                  </th>
                  <th
                    scope="col"
                    aria-sort={filter.sort === "af" ? "descending" : undefined}
                    title="Effect (ALT) allele frequency"
                    className="whitespace-nowrap px-4 py-2.5 text-right"
                  >
                    AF
                  </th>
                  <th
                    scope="col"
                    aria-sort={filter.sort === "sig" ? "descending" : undefined}
                    title="Genome-wide significant variants (p ≤ 5×10⁻⁸) in this locus"
                    className="whitespace-nowrap px-4 py-2.5 text-right"
                  >
                    Sig. in locus
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eceef2]">
                {paged.rows.map((hit, index) => {
                  const variant = variantDisplay(hit);
                  const effect = formatTopHitEffect(hit.beta, hit.se, hit.pval, {
                    expectSe: summary.hasValidSe,
                  });
                  const afText = formatTopHitAf(hit.af);
                  const ancestryInfo = showAncestryColumn ? ancestryLookup.info(hit.ancestry) : null;
                  const categoryLabel = hit.category?.trim() ? formatCategoryLabel(hit.category) : null;
                  const hasMetaLine = Boolean(categoryLabel) || hit.collapsedCount > 0;
                  const hasVariantSubline = hit.rsids.length > 0 || genomeBuild !== null;

                  return (
                    <tr
                      key={`${hit.trait}|${hit.ancestry}|${hit.variantId}-${paged.start + index}`}
                      className={ROW_HOVER}
                    >
                      <td className="min-w-[185px] px-4 py-3 align-top">
                        <Link
                          href={`/variant/${encodeURIComponent(hit.variantId)}`}
                          prefetch={false}
                          title={variant.truncated ? variant.full : undefined}
                          className="block max-w-[230px] break-words font-mono text-[12.5px] font-medium text-[#2d5da1] hover:text-[#584199] hover:underline"
                        >
                          {variant.short}
                        </Link>
                        {hasVariantSubline ? (
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                            {hit.rsids.length > 0 ? (
                              <span
                                className="font-mono text-[11.5px] text-muted-foreground"
                                title={hit.rsids.length > 1 ? hit.rsids.join(", ") : undefined}
                              >
                                {hit.rsids[0]}
                                {hit.rsids.length > 1 ? ` +${hit.rsids.length - 1}` : ""}
                              </span>
                            ) : null}
                            {genomeBuild ? (
                              <Link
                                href={variantRegionHref(
                                  hit.trait,
                                  hit.ancestry,
                                  { chrom: hit.chrom, pos: hit.pos, id: hit.variantId },
                                  genomeBuild,
                                )}
                                prefetch={false}
                                className="text-[11.5px] font-semibold text-[#2d5da1] hover:text-[#584199] hover:underline"
                              >
                                Regional plot
                              </Link>
                            ) : null}
                          </div>
                        ) : null}
                      </td>

                      <td className="max-w-[190px] break-words px-4 py-3 align-top text-[12.5px]">
                        <GeneLinks
                          genes={hit.nearestGenes}
                          context={{ trait: hit.trait, ancestry: hit.ancestry, focus: hit.variantId }}
                          linkClassName="font-medium text-[#2d5da1] hover:text-[#584199]"
                        />
                      </td>

                      <td className="min-w-[200px] max-w-[340px] px-4 py-3 align-top">
                        <Link
                          href={`/pheno/${encodeURIComponent(hit.trait)}?ancestry=${encodeURIComponent(hit.ancestry)}`}
                          prefetch={false}
                          className="font-medium leading-snug text-[#2d5da1] hover:text-[#584199] hover:underline"
                        >
                          {hit.traitLabel}
                        </Link>
                        {hasMetaLine ? (
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            {categoryLabel ? (
                              <span className="text-[11.5px] text-muted-foreground">
                                {categoryLabel}
                              </span>
                            ) : null}
                            {hit.collapsedCount > 0 ? (
                              <span
                                title={collapsedTooltip(hit, groupPluralLower)}
                                className="inline-flex items-center rounded-md border border-[#584199]/25 bg-[#584199]/[.06] px-2 py-0.5 text-[11px] font-semibold leading-none text-[#4c3585]"
                              >
                                {collapsedBadgeLabel(hit)}
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                      </td>

                      {showAncestryColumn && ancestryInfo ? (
                        <td className="whitespace-nowrap px-4 py-3 align-top text-xs text-foreground">
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              aria-hidden="true"
                              className="size-2 shrink-0 rounded-full"
                              style={{ backgroundColor: ancestryInfo.color }}
                            />
                            <span>{ancestryInfo.label}</span>
                          </span>
                        </td>
                      ) : null}

                      <td className="whitespace-nowrap px-4 py-3 align-top text-right">
                        <PValue
                          pval={hit.pval}
                          size="table"
                          typographic
                          significant={isGenomeWideSignificant(hit.pval)}
                        />
                      </td>

                      <td className="whitespace-nowrap px-4 py-3 align-top text-right font-mono text-[12.5px] tabular-nums">
                        {effect.direction === "missing" ? (
                          <span className="text-muted-foreground">{NO_VALUE}</span>
                        ) : (
                          <>
                            <span>{effect.betaText}</span>
                            {effect.seText !== null ? (
                              <span className="text-muted-foreground"> ({effect.seText})</span>
                            ) : effect.seUnavailableReason === "underflow" ? (
                              <span
                                className="text-muted-foreground"
                                title="Standard error unavailable (p-value underflow)"
                              >
                                {" "}({NO_VALUE})
                              </span>
                            ) : effect.seUnavailableReason === "invalid" ? (
                              <span
                                className="text-muted-foreground"
                                title="Standard error unavailable (non-positive value)"
                              >
                                {" "}({NO_VALUE})
                              </span>
                            ) : null}
                          </>
                        )}
                      </td>

                      <td
                        className={cn(
                          "whitespace-nowrap px-4 py-3 align-top text-right font-mono text-[12.5px] tabular-nums",
                          afText === NO_VALUE && "text-muted-foreground",
                        )}
                      >
                        {afText}
                      </td>

                      <td
                        className={cn(
                          "whitespace-nowrap px-4 py-3 align-top text-right font-mono text-[12.5px] tabular-nums",
                          hit.numSignificantInPeak == null && "text-muted-foreground",
                        )}
                      >
                        {hit.numSignificantInPeak == null
                          ? NO_VALUE
                          : formatCount(hit.numSignificantInPeak)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination footer */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-t border-[#e2e4e8] px-4 py-3 text-[13px]">
          <p aria-live="polite" className="m-0 text-[#4b5563]">
            {ordered.length === 0
              ? "0 matching loci"
              : `Rows ${formatCount(first)}-${formatCount(last)} of ${formatCount(ordered.length)}${filtersActive ? " matching" : ""} ${plural(ordered.length, "locus", "loci")}`}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-2 text-[#4b5563]">
              Rows
              <select
                aria-label="Rows per page"
                value={pageSize}
                onChange={(event) => {
                  const next = Number(event.target.value);
                  if (isTopHitsPageSize(next)) {
                    setPageSize(next);
                    setPage(1);
                  }
                }}
                className={cn(control, "pl-3 text-foreground", focusRing)}
              >
                {TOP_HITS_PAGE_SIZES.map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              aria-label="Previous page"
              disabled={paged.page <= 1}
              onClick={() => setPage((current) => Math.max(1, current - 1))}
              className={PAGER_ICON_BUTTON}
            >
              <ChevronLeftIcon className="size-4" aria-hidden="true" />
            </button>
            <span className="min-w-20 text-center font-mono text-[12.5px] tabular-nums">
              {paged.page} / {paged.pages}
            </span>
            <button
              type="button"
              aria-label="Next page"
              disabled={paged.page >= paged.pages}
              onClick={() => setPage((current) => Math.min(paged.pages, current + 1))}
              className={PAGER_ICON_BUTTON}
            >
              <ChevronRightIcon className="size-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Methodological footer note */}
        <p className="m-0 border-t border-[#eceef2] px-4 py-3 text-xs leading-[1.55] text-muted-foreground">
          Each row is a locus&rsquo;s strongest association. Variants are shown as REF/ALT; Effect and AF refer to the ALT allele. &ldquo;Sig. in locus&rdquo; counts genome-wide-significant variants (p &le; 5&times;10⁻⁸) in that locus.
          {summary.hasUnderflowSe
            ? " Standard errors reported as 0 or omitted on underflowed p-values (< 10⁻³⁰⁰) are shown as —."
            : ""}
          {summary.truncated
            ? ` Filtering, sorting, and paging cover the strongest ${formatCount(summary.loaded)} of ${formatCount(summary.total)} loci (cap ${formatCount(cap)}).`
            : ""}
        </p>
      </section>
    </div>
  );
}
