"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ArrowRight, Database, Globe, Search } from "lucide-react";
import SectionHeader from "@/components/SectionHeader";
import { buildBadgeClasses } from "@/components/build-badge";
import {
  ALL_DATASETS_PATH,
  DATASETS,
  DATASET_ANCESTRY_GROUPS,
  PUBLIC_DATASETS,
  datasetSwitchHref,
  datasetsWithLocal,
  type Dataset,
  type DatasetAncestryGroup,
  type DatasetModality,
} from "@/lib/datasets";
import { cardLift, cn, focusRing } from "@/lib/utils";

export interface DatasetDirectoryProps {
  currentDatasetId: string;
  /**
   * Runtime local dataset metadata to substitute for static `LOCAL_DATASET`.
   * Pass `null` when no local release is mounted so the local dataset is omitted.
   */
  localDataset?: Dataset | null;
}

type DirectoryFilterId =
  | "all"
  | Exclude<DatasetAncestryGroup, "Unverified">
  | "omics-imaging"
  | "local";

interface DirectoryFilterOption {
  id: DirectoryFilterId;
  label: string;
  count: number;
}

const GENERIC_METRIC = /^(?:live\s|not\s+supplied|varies)/i;

const SPECIALIZED_MODALITIES = new Set<DatasetModality>([
  "Metabolomics",
  "Imaging",
  "Biomarkers & Labs",
]);

/** Whether a dataset belongs under a filter pill. The pill counts and the filtered list both use it. */
function matchesDirectoryFilter(dataset: Dataset, filter: Exclude<DirectoryFilterId, "all">): boolean {
  if (filter === "omics-imaging") {
    return dataset.source === "public" && SPECIALIZED_MODALITIES.has(dataset.modality);
  }
  if (filter === "local") return dataset.source === "local";
  return dataset.ancestryGroup === filter;
}

function formatCompactPhenotypes(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || GENERIC_METRIC.test(trimmed)) return null;
  if (/\btraits?\b/i.test(trimmed)) {
    return trimmed.replace(/\s*\([^)]*\)\s*/g, "").trim();
  }
  return `${trimmed} traits`;
}

function formatCompactVariants(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || GENERIC_METRIC.test(trimmed)) return null;
  const millionMatch = /^([~<>]?\s*\d+(?:\.\d+)?)\s+million$/i.exec(trimmed);
  if (millionMatch) {
    return `${millionMatch[1].replace(/\s+/g, "")}M variants`;
  }
  const exactNumber = Number(trimmed.replace(/,/g, ""));
  if (Number.isFinite(exactNumber) && exactNumber >= 1_000_000) {
    const millions = exactNumber / 1_000_000;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M variants`;
  }
  if (Number.isFinite(exactNumber) && exactNumber >= 1_000) {
    const thousands = exactNumber / 1_000;
    return `${Number.isInteger(thousands) ? thousands : thousands.toFixed(0)}K variants`;
  }
  return `${trimmed} variants`;
}

function formatConcreteParticipants(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || GENERIC_METRIC.test(trimmed)) return null;
  return `${trimmed} participants`;
}

function formatCardCounts(dataset: Dataset): string | null {
  const parts = [
    formatConcreteParticipants(dataset.participants),
    formatCompactPhenotypes(dataset.phenotypes),
    formatCompactVariants(dataset.variants),
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.slice(0, 2).join(" · ") : null;
}

function ancestryDotColor(ancestry: DatasetAncestryGroup): string {
  switch (ancestry) {
    case "East Asian":
      return "bg-[#882255]";
    case "European":
      return "bg-[#0072B2]";
    case "African":
      return "bg-[#117733]";
    case "South Asian":
      return "bg-[#6A3D9A]";
    case "Admixed American":
      return "bg-[#B45309]";
    case "Multi-ancestry":
      return "bg-[#007A66]";
    case "Middle Eastern":
      return "bg-[#C45100]";
    default:
      return "bg-[#596170]";
  }
}

/**
 * Surfaces all other available cohorts on the landing page with lightweight
 * ancestry/modality filters so researchers can switch studies or launch a
 * cross-dataset query without scanning an unstructured wall of cards.
 */
export function DatasetDirectory({ currentDatasetId, localDataset }: DatasetDirectoryProps) {
  const [filter, setFilter] = useState<DirectoryFilterId>("all");

  const datasets = useMemo(
    () =>
      localDataset === null
        ? [...PUBLIC_DATASETS]
        : localDataset
          ? datasetsWithLocal(localDataset)
          : DATASETS,
    [localDataset],
  );

  const otherDatasets = useMemo(
    () => datasets.filter((dataset) => dataset.id !== currentDatasetId),
    [datasets, currentDatasetId],
  );

  const filterOptions = useMemo<DirectoryFilterOption[]>(() => {
    const options: DirectoryFilterOption[] = [
      { id: "all", label: "All", count: otherDatasets.length },
    ];
    const addOption = (id: Exclude<DirectoryFilterId, "all">, label: string) => {
      const count = otherDatasets.filter((dataset) => matchesDirectoryFilter(dataset, id)).length;
      if (count > 0) options.push({ id, label, count });
    };

    for (const ancestry of DATASET_ANCESTRY_GROUPS) {
      addOption(ancestry, ancestry);
    }
    addOption("omics-imaging", "Omics & Imaging");
    addOption("local", "Local");

    return options;
  }, [otherDatasets]);

  const activeFilter = filterOptions.find((option) => option.id === filter)?.id ?? "all";

  const visibleDatasets = useMemo(
    () =>
      activeFilter === "all"
        ? otherDatasets
        : otherDatasets.filter((dataset) => matchesDirectoryFilter(dataset, activeFilter)),
    [otherDatasets, activeFilter],
  );

  if (otherDatasets.length === 0) return null;

  return (
    <section
      aria-label="Explore other datasets"
      className="app-container border-t border-[#e8e5f0] py-12"
    >
      <SectionHeader
        eyebrow="Multi-cohort browser"
        title="Explore other datasets"
        description={`Switch cohorts or search across all ${datasets.length} available studies at once.`}
        action={
          <Link
            href={ALL_DATASETS_PATH}
            prefetch={false}
            className={cn(
              "group inline-flex items-center gap-1.5 rounded-sm text-[13.5px] font-semibold text-[#584199] transition-colors hover:text-[#44317a]",
              focusRing,
            )}
          >
            <span>Search all {datasets.length} datasets</span>
            <ArrowRight
              size={15}
              aria-hidden="true"
              className="transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:group-hover:translate-x-0"
            />
          </Link>
        }
      />

      <div className="mt-5 flex flex-wrap items-center justify-between gap-2.5">
        <div
          role="group"
          aria-label="Filter other datasets"
          className="flex flex-wrap items-center gap-1.5"
        >
          {filterOptions.map((option) => {
            const active = activeFilter === option.id;
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(option.id)}
                className={cn(
                  "inline-flex min-h-[32px] cursor-pointer items-center gap-1.5 rounded-[5px] border px-2.5 py-1 text-[12px] font-medium leading-tight transition-[background-color,border-color,color] duration-150 forced-colors:border-[CanvasText] [@media(pointer:coarse)]:min-h-[40px]",
                  active
                    ? "border-[#b7a4dc] bg-[#f3eff8] font-semibold text-[#442f80] forced-colors:outline-2 forced-colors:outline-[Highlight] forced-colors:-outline-offset-2"
                    : "border-[#e0dde6] bg-white text-[#464050] hover:border-[#c8bddc] hover:bg-[#f8f6fc] hover:text-[#584199]",
                  focusRing,
                )}
              >
                <span>{option.label}</span>
                <span
                  className={cn(
                    "font-mono text-[11px] tabular-nums",
                    active ? "text-[#584199]" : "text-[#716b79]",
                  )}
                >
                  {option.count}
                </span>
              </button>
            );
          })}
        </div>

        <p
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className={activeFilter === "all" ? "sr-only" : "text-[12px] text-[#716b79]"}
        >
          {activeFilter === "all"
            ? `Showing all ${otherDatasets.length} other cohorts`
            : `Showing ${visibleDatasets.length} of ${otherDatasets.length} other cohorts`}
        </p>
      </div>

      <ul className="mt-4 grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3">
        {visibleDatasets.map((dataset) => {
          const isLocal = dataset.source === "local";
          const countsLabel = formatCardCounts(dataset);
          const showAncestry = dataset.ancestryGroup !== "Unverified";
          const titleId = `directory-card-title-${dataset.id}`;
          const descId = `directory-card-desc-${dataset.id}`;

          return (
            <li key={dataset.id} className="min-w-0">
              <Link
                href={datasetSwitchHref(dataset)}
                prefetch={false}
                aria-labelledby={titleId}
                aria-describedby={descId}
                className={cn(
                  "group flex h-full flex-col justify-between rounded-md border border-[#e0dde6] bg-white p-4 shadow-[0_1px_2px_rgba(27,24,38,0.03)] sm:p-5",
                  cardLift,
                  "hover:border-[#584199]/45 hover:shadow-[0_10px_24px_-10px_rgba(40,24,84,0.16)] forced-colors:border-[CanvasText]",
                  focusRing,
                )}
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <span
                      id={titleId}
                      className="font-heading text-[15px] font-bold leading-snug text-[#29262f] transition-colors group-hover:text-[#584199]"
                    >
                      {dataset.name}
                    </span>
                    <ArrowRight
                      size={16}
                      aria-hidden="true"
                      className="mt-0.5 shrink-0 text-[#716b79] transition-[transform,color] duration-150 group-hover:translate-x-0.5 group-hover:text-[#584199] motion-reduce:group-hover:translate-x-0"
                    />
                  </div>
                  <p id={descId} className="mt-2 line-clamp-2 text-[13px] leading-[1.55] text-[#5e5868]">
                    {dataset.description}
                  </p>
                </div>

                <div className="mt-4 space-y-2 border-t border-[#f0edf5] pt-3 text-[11.5px]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={cn(
                        "inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[11px] font-medium forced-colors:border-[CanvasText]",
                        buildBadgeClasses(dataset.genomeBuild),
                      )}
                    >
                      {dataset.genomeBuild ?? "Build N/A"}
                    </span>

                    {showAncestry ? (
                      <span className="inline-flex items-center gap-1.5 rounded border border-[#e2dce9] bg-[#f8f6fc] px-1.5 py-0.5 text-[11px] font-medium text-[#463d54] forced-colors:border-[CanvasText]">
                        <span
                          aria-hidden="true"
                          className={cn(
                            "h-1.5 w-1.5 shrink-0 rounded-full forced-colors:bg-[CanvasText]",
                            ancestryDotColor(dataset.ancestryGroup),
                          )}
                        />
                        {dataset.ancestryGroup}
                      </span>
                    ) : null}

                    {!isLocal ? (
                      <span className="inline-flex items-center rounded border border-[#e3e5ec] bg-[#f5f6f9] px-1.5 py-0.5 text-[11px] font-medium text-[#4e5361] forced-colors:border-[CanvasText]">
                        {dataset.modality}
                      </span>
                    ) : null}

                    {isLocal ? (
                      <span className="inline-flex items-center gap-1 rounded border border-[#e5dfef] bg-[#f3eff8] px-1.5 py-0.5 text-[11px] font-medium text-[#5b4875] forced-colors:border-[CanvasText]">
                        <Database size={11} strokeWidth={1.8} aria-hidden="true" />
                        Local
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded border border-[#e2e8f0] bg-[#f8fafc] px-1.5 py-0.5 text-[11px] font-medium text-[#4e5361] forced-colors:border-[CanvasText]">
                        <Globe size={11} strokeWidth={1.8} aria-hidden="true" />
                        Public
                      </span>
                    )}
                  </div>

                  {countsLabel ? (
                    <div className="text-[11.5px] font-medium tabular-nums text-[#6b6475]">
                      {countsLabel}
                    </div>
                  ) : null}
                </div>
              </Link>
            </li>
          );
        })}

        <li className="col-span-full min-w-0">
          <Link
            href={ALL_DATASETS_PATH}
            prefetch={false}
            className={cn(
              "group flex h-full flex-col justify-between gap-4 rounded-md border border-[#584199]/22 bg-[#f7f5fb] p-4 shadow-[0_1px_2px_rgba(27,24,38,0.03)] sm:flex-row sm:items-center sm:p-5",
              cardLift,
              "hover:border-[#584199]/45 hover:bg-[#f3eff8] hover:shadow-[0_10px_24px_-10px_rgba(40,24,84,0.16)] forced-colors:border-[CanvasText]",
              focusRing,
            )}
          >
            <div className="flex min-w-0 items-start gap-3.5">
              <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-[#584199]/20 bg-white text-[#584199]">
                <Search size={16} strokeWidth={2.1} aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <span className="block font-heading text-[15px] font-bold leading-snug text-[#39276b] transition-colors group-hover:text-[#584199]">
                  Search across all {datasets.length} datasets
                </span>
                <p className="mt-1 max-w-[62ch] text-[13px] leading-[1.55] text-[#554e60]">
                  Query a phenotype, gene, rsID, or variant across every available study side by side.
                </p>
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-nowrap">
              <span className="inline-flex items-center rounded border border-[#584199]/20 bg-white px-2 py-0.5 font-mono text-[11px] font-medium text-[#4d3d73]">
                GRCh37 &amp; GRCh38
              </span>
              <span className="inline-flex items-center gap-1.5 rounded border border-[#584199]/25 bg-white px-3 py-1.5 text-[12px] font-semibold text-[#584199] transition-colors group-hover:border-[#584199] group-hover:bg-[#584199] group-hover:text-white">
                <span>Open search</span>
                <ArrowRight
                  size={14}
                  aria-hidden="true"
                  className="transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:group-hover:translate-x-0"
                />
              </span>
            </div>
          </Link>
        </li>
      </ul>
    </section>
  );
}
