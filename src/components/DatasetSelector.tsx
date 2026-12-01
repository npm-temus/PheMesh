"use client";

import Link from "next/link";
import { useId, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ChevronDown, Database, Globe, LoaderCircle, TriangleAlert } from "lucide-react";
import {
  ALL_DATASETS_ABOUT_PATH,
  ALL_DATASETS_PATH,
  DATASET_ANCESTRY_GROUPS,
  datasetHref,
  datasetSwitchHref,
  datasetsWithLocal,
  getDataset,
  isAllDatasetsChromePath,
  type Dataset,
  type DatasetAncestryGroup,
} from "@/lib/datasets";
import { focusRing } from "@/lib/utils";
import { useDataset, useLocalDataset, useLocalDatasetAvailable } from "./DatasetProvider";
import { useDatasetLoads } from "./DatasetLoadStatus";

/** Not a dataset id: selector entry for the multi-dataset scope (Search & Compare variant). */
const ALL_DATASETS_OPTION = "all-datasets";

const SELECTOR_GROUP_LABELS: Record<Exclude<DatasetAncestryGroup, "Unverified">, string> = {
  "East Asian": "East Asian cohorts",
  European: "European biobanks",
  African: "African cohorts",
  "South Asian": "South Asian cohorts",
  "Admixed American": "Admixed American cohorts",
  "Multi-ancestry": "Multi-ancestry & Global Meta-analyses",
  "Middle Eastern": "Middle Eastern",
};

interface SelectorGroup {
  label: string;
  datasets: Dataset[];
}

function buildSelectorGroups(
  datasets: readonly Dataset[],
  excludeId: string | null,
): SelectorGroup[] {
  const available = datasets.filter((entry) => entry.id !== excludeId);
  const groups: SelectorGroup[] = [];

  const localDatasets = available.filter((dataset) => dataset.source === "local");
  if (localDatasets.length > 0) {
    groups.push({ label: "Local release", datasets: localDatasets });
  }

  const publicDatasets = available.filter((dataset) => dataset.source === "public");
  const assignedIds = new Set<string>();
  for (const ancestry of DATASET_ANCESTRY_GROUPS) {
    const matching = publicDatasets.filter((dataset) => dataset.ancestryGroup === ancestry);
    if (matching.length > 0) {
      groups.push({ label: SELECTOR_GROUP_LABELS[ancestry], datasets: matching });
      for (const dataset of matching) assignedIds.add(dataset.id);
    }
  }

  const ungroupedPublic = publicDatasets.filter((dataset) => !assignedIds.has(dataset.id));
  if (ungroupedPublic.length > 0) {
    groups.push({ label: "Other public cohorts", datasets: ungroupedPublic });
  }

  return groups;
}

/** True on multi-dataset pages (`/search`, `/variants/compare`, `/about/all`, or `/` when no local release is mounted), where the chrome must not claim a single study. */
function useAllDatasets(): boolean {
  return isAllDatasetsChromePath(usePathname() ?? "", useLocalDatasetAvailable());
}

export function DatasetSelector({ recovery = false }: { recovery?: boolean }) {
  const current = useDataset();
  const everywhere = useAllDatasets();
  const local = useLocalDataset();
  const localAvailable = useLocalDatasetAvailable();
  const loads = useDatasetLoads();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [targetId, setTargetId] = useState(current.id);
  const statusId = useId();
  const rawTarget = getDataset(targetId);
  const target = rawTarget?.source === "local" ? local : rawTarget;
  const availableDatasets = datasetsWithLocal(local, localAvailable);
  const groups = buildSelectorGroups(availableDatasets, recovery ? current.id : null);
  const unselectedLocal = !recovery && !everywhere && !localAvailable && current.source === "local";

  return (
    <div className={recovery ? "min-w-0" : "flex w-full min-w-0 max-w-full flex-wrap items-center gap-2 sm:w-auto"}>
    <label
      className={recovery
        ? "relative inline-flex min-h-11 w-full min-w-0 items-center gap-2 rounded-md border border-border bg-white pl-3 text-foreground focus-within:outline-2 focus-within:outline-transparent focus-within:ring-2 focus-within:ring-[#584199] forced-colors:focus-within:outline-[Highlight]"
        : "relative inline-flex min-h-11 w-full min-w-0 max-w-full items-center gap-2 rounded-[6px] border border-white/20 bg-white/[0.06] pl-3 text-white normal-case tracking-normal transition-colors hover:border-white/35 hover:bg-white/[0.11] focus-within:outline-2 focus-within:outline-transparent focus-within:ring-2 focus-within:ring-white/70 forced-colors:focus-within:outline-[Highlight] sm:min-h-7 sm:w-auto sm:rounded-[5px] sm:pl-2.5"}
      aria-busy={pending}
    >
      {pending ? <LoaderCircle size={13} aria-hidden="true" className="shrink-0 motion-safe:animate-spin" /> : <Database
        size={13}
        aria-hidden="true"
        className="shrink-0 opacity-70"
      />}
      {recovery ? null : <span className="hidden text-[11px] font-medium text-white/60 sm:inline">Dataset</span>}
      <select
        aria-label={recovery ? "Choose another dataset" : "Dataset"}
        aria-describedby={pending ? statusId : undefined}
        value={
          pending
            ? targetId
            : recovery || unselectedLocal
              ? ""
              : everywhere
                ? ALL_DATASETS_OPTION
                : current.id
        }
        onChange={(event) => {
          if (event.target.value === ALL_DATASETS_OPTION) {
            if (!everywhere || pending) {
              setTargetId(ALL_DATASETS_OPTION);
              startTransition(() => router.push(ALL_DATASETS_PATH));
            }
            return;
          }
          const selected = getDataset(event.target.value);
          // On multi-dataset views the URL names no study, so every choice is a move.
          if (selected && (everywhere || selected.id !== current.id || (pending && selected.id !== targetId))) {
            setTargetId(selected.id);
            startTransition(() => router.push(datasetSwitchHref(selected)));
          }
        }}
        // The label supplies the keyboard focus ring around the whole picker.
        style={{ backgroundImage: "none", outline: "2px solid transparent" }}
        className={recovery
          ? "min-h-11 w-full min-w-0 cursor-pointer appearance-none rounded-md bg-transparent py-2 pl-1 pr-8 text-sm font-medium outline-2 outline-transparent"
          : "min-h-11 w-0 min-w-0 flex-1 cursor-pointer appearance-none rounded bg-transparent py-1 pl-1 pr-8 text-xs font-semibold outline-2 outline-transparent sm:min-h-7 sm:w-auto sm:max-w-[360px] sm:flex-initial sm:py-0.5 sm:pr-7"}
      >
        {recovery ? <option value="" disabled>Select a dataset</option> : (
          <>
            {unselectedLocal ? <option value="" disabled hidden>Select a dataset</option> : null}
            <option value={ALL_DATASETS_OPTION} className="bg-white font-medium text-foreground">
              All datasets ({availableDatasets.length} biobanks)
            </option>
          </>
        )}
        {groups.map((group) => (
          <optgroup
            key={group.label}
            label={group.label}
            className="bg-white font-semibold text-foreground"
          >
            {group.datasets.map((dataset) => (
              <option
                key={dataset.id}
                value={dataset.id}
                className="bg-white font-normal text-foreground"
              >
                {dataset.name}{loads[dataset.id]?.failed ? " · Last load failed" : ""}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <ChevronDown
        size={13}
        aria-hidden="true"
        className={recovery
          ? "pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 forced-colors:hidden"
          : "pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 forced-colors:hidden sm:right-2.5"}
      />
    </label>
    {pending ? (
      <span id={statusId} role="status" className={recovery ? "mt-2 block text-xs text-muted-foreground" : "text-[11px] normal-case tracking-normal text-white/80"}>
        Opening {targetId === ALL_DATASETS_OPTION ? "all datasets" : target?.shortName ?? "dataset"}…
      </span>
    ) : !recovery && !everywhere && loads[current.id]?.failed ? (
      <span className="inline-flex items-center gap-1 text-[11px] normal-case tracking-normal text-amber-200" title="The last attempt to load this study failed. Other views may still work.">
        <TriangleAlert size={12} aria-hidden="true" /> Last load failed
      </span>
    ) : null}
    </div>
  );
}

export function DatasetAccessStatus() {
  const dataset = useDataset();
  const localAvailable = useLocalDatasetAvailable();
  const everywhere = useAllDatasets();
  const isLocal = dataset.source === "local";
  const Icon = isLocal ? Database : Globe;
  if (everywhere) {
    return (
      <span className="inline-flex items-center gap-1.5 normal-case tracking-normal">
        <Globe size={13} aria-hidden="true" className="shrink-0 opacity-80" />
        All datasets
      </span>
    );
  }
  if (isLocal && !localAvailable) {
    return (
      <span className="inline-flex items-center gap-1.5 normal-case tracking-normal">
        <Database size={13} aria-hidden="true" className="shrink-0 opacity-80" />
        No local dataset
      </span>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-2 normal-case tracking-normal">
      <span className="inline-flex items-center gap-1.5">
        <Icon size={13} aria-hidden="true" className="shrink-0 opacity-80" />
        {isLocal ? "Local dataset" : "Public dataset"}
      </span>
      {dataset.genomeBuild ? (
        <span
          title={`Reference genome build: ${dataset.genomeBuild}`}
          className="inline-flex items-center rounded-[4px] border border-white/15 bg-white/[0.08] px-1.5 py-[2px] font-mono text-[10.5px] font-medium leading-none tracking-[0.02em] text-white/85"
        >
          {dataset.genomeBuild}
        </span>
      ) : null}
    </span>
  );
}

export function DatasetBrand() {
  const dataset = useDataset();
  const localAvailable = useLocalDatasetAvailable();
  const everywhere = useAllDatasets();
  const hideLocalBadge = !everywhere && dataset.source === "local" && !localAvailable;
  const everywhereHref = localAvailable ? ALL_DATASETS_PATH : "/";
  return (
    <Link
      href={everywhere ? everywhereHref : datasetSwitchHref(dataset)}
      aria-label={everywhere ? "Search all datasets" : hideLocalBadge ? "PheMesh home" : `${dataset.name} home`}
      className={`group inline-flex min-w-0 max-w-[70%] items-center gap-2.5 rounded-[6px] py-0.5 leading-none md:max-w-none ${focusRing}`}
    >
      <span className="shrink-0 text-[15.5px] font-bold tracking-[-0.015em] text-foreground transition-colors group-hover:text-[#584199]">
        PheMesh
      </span>
      {hideLocalBadge ? null : (
        <>
          <span aria-hidden="true" className="h-4 w-px shrink-0 bg-[#d5d8df]" />
          <span className="min-w-0 truncate whitespace-nowrap rounded-md border border-[#e2e4e8] bg-[#f4f5f8] px-2.5 py-0.5 text-[11.5px] font-medium text-foreground/75 transition-colors group-hover:border-[#584199]/30 group-hover:bg-[#584199]/[0.06] group-hover:text-[#584199]">
            {everywhere ? "All datasets" : dataset.shortName}
          </span>
        </>
      )}
    </Link>
  );
}

export function DatasetGenomeBuild() {
  const dataset = useDataset();
  const localAvailable = useLocalDatasetAvailable();
  const everywhere = useAllDatasets();
  if (everywhere || (dataset.source === "local" && !localAvailable)) {
    return <span>Genome build varies by dataset</span>;
  }
  return (
    <span>
      {dataset.genomeBuild
        ? `Genome build ${dataset.genomeBuild}`
        : "Genome build not reported"}
    </span>
  );
}

export function DatasetAboutLink() {
  const dataset = useDataset();
  const everywhere = useAllDatasets();
  return (
    <Link
      href={everywhere ? ALL_DATASETS_ABOUT_PATH : datasetHref(dataset, "about")}
      prefetch={false}
      className={`font-semibold text-[#584199] hover:underline ${focusRing}`}
    >
      About
    </Link>
  );
}
