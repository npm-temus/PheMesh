import { readAfFilterState } from "@/features/visualizations-next/phenotype/filtered/filter-state";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";
import { buildPhewasFocusHref } from "@/features/visualizations-next/phewas/state";
import { buildVisualizationHref, canonicalizeVisualizationSearchParams } from "@/features/visualizations-next/url-state";
import type { Ancestry } from "@/lib/constants";
import { toSearchParams } from "@/lib/search-params";

export const phenotypePath = (trait: string): string => `/pheno/${encodeURIComponent(trait)}`;

/**
 * Where another stratum of this phenotype lives.
 *
 * It keeps the reader's AF/variant-class preset, consequence filter, and active
 * QQ view (`plot=qq`), and DROPS `focus` and `qqRank` (both name stratum-specific
 * records that may not exist in the destination stratum).
 */
export function ancestryHref(
  trait: string,
  ancestry: Ancestry,
  current: SearchParamRecord | URLSearchParams,
): string {
  const parameters = canonicalizeVisualizationSearchParams(current, ["afFilterPreset", "csq", "plot"]);
  const supplied = toSearchParams(current);
  const hasFrequency = supplied.has("afFilterPreset") || supplied.has("filterPreset");
  if (hasFrequency) parameters.set("afFilterPreset", readAfFilterState(current).preset);
  if (parameters.get("plot") !== "qq") parameters.delete("plot");
  parameters.set("ancestry", ancestry);
  return buildVisualizationHref(phenotypePath(trait), parameters, ["ancestry", "afFilterPreset", "csq", "plot"]);
}

const PLOT_MODE_ALLOWLIST = [
  "ancestry",
  "afFilterPreset",
  "csq",
  "focus",
  "plot",
  "view",
  "q",
  "sort",
  "page",
  "pageSize",
  "snapshot",
] as const;

/** Switch between Manhattan plot (default) and QQ plot while keeping stratum, Manhattan filters, focus, and table settings. */
export function plotModeHref(
  trait: string,
  ancestry: Ancestry,
  mode: "manhattan" | "qq",
  current: SearchParamRecord | URLSearchParams,
): string {
  const parameters = canonicalizeVisualizationSearchParams(current, [
    "afFilterPreset",
    "csq",
    "focus",
    "view",
    "q",
    "sort",
    "page",
    "pageSize",
    "snapshot",
  ]);
  const supplied = toSearchParams(current);
  const hasFrequency = supplied.has("afFilterPreset") || supplied.has("filterPreset");
  if (hasFrequency) parameters.set("afFilterPreset", readAfFilterState(current).preset);
  parameters.set("ancestry", ancestry);
  if (mode === "qq") parameters.set("plot", "qq");
  return buildVisualizationHref(phenotypePath(trait), parameters, PLOT_MODE_ALLOWLIST);
}

/** The variant page for one locus, opened on this phenotype. It shows every ancestry, so the stratum being viewed is not carried over. */
export function variantHref(variantId: string, trait: string): string {
  return buildPhewasFocusHref(`/variant/${encodeURIComponent(variantId)}`, trait);
}
