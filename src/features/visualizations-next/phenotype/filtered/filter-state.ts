import type { SearchParamRecord } from "@/features/visualizations-next/contracts";
import { buildVisualizationHref, canonicalizeVisualizationSearchParams } from "@/features/visualizations-next/url-state";
import { normalizeConsequenceCategory, type ConsequenceCategory } from "@/lib/consequences";
import { toSearchParams } from "@/lib/search-params";
import { parseAfBound } from "@/lib/association-filters/frequency";
import { normalizeAfFilterPreset, parseAfFilterPreset, variantMatchesAfFilterPreset, type AfFilterPresetId, type FilterableVariant } from "@/lib/association-filters/presets";

const RETIRED_MAF_BANDS = new Set(["0-0.005", "0.005-0.01", "0.01-0.05", "0.05-0.5"]);

function isValidRetiredMafBand(band: string): boolean {
  if (RETIRED_MAF_BANDS.has(band)) return true;
  const custom = /^custom:([^:]+):([^:]+)$/.exec(band);
  if (!custom) return false;
  const min = parseAfBound(custom[1]);
  const max = parseAfBound(custom[2]);
  return min !== null && max !== null && min >= 0 && min < max && max <= 0.5;
}

export function readAfFilterState(input: SearchParamRecord | URLSearchParams): {
  preset: AfFilterPresetId;
  frequencyNotice: "legacy_reset" | "invalid_reset" | null;
} {
  const params = toSearchParams(input);
  const nextValues = params.getAll("afFilterPreset");
  if (nextValues.length > 1) {
    return { preset: "all:all", frequencyNotice: "invalid_reset" };
  }
  if (nextValues.length === 1) {
    const parsed = parseAfFilterPreset(nextValues[0]);
    return { preset: parsed?.id ?? "all:all", frequencyNotice: parsed ? null : "invalid_reset" };
  }
  const legacyValues = params.getAll("filterPreset");
  if (legacyValues.length === 0) {
    return { preset: "all:all", frequencyNotice: null };
  }
  if (legacyValues.length > 1) {
    return { preset: "all:all", frequencyNotice: "invalid_reset" };
  }
  const legacy = legacyValues[0];
  if (legacy.length > 96) {
    return { preset: "all:all", frequencyNotice: "invalid_reset" };
  }
  const match = /^(all|snv|indel):(.+)$/.exec(legacy);
  if (!match) {
    return { preset: "all:all", frequencyNotice: "invalid_reset" };
  }
  if (match[2] === "all") {
    return { preset: `${match[1]}:all` as AfFilterPresetId, frequencyNotice: null };
  }
  if (isValidRetiredMafBand(match[2])) {
    return { preset: `${match[1]}:all` as AfFilterPresetId, frequencyNotice: "legacy_reset" };
  }
  return { preset: "all:all", frequencyNotice: "invalid_reset" };
}

export function buildAfFilterPresetHref(pathname: string, current: SearchParamRecord | URLSearchParams, preset: AfFilterPresetId, focusedVariant: FilterableVariant | null = null, consequenceCategory?: ConsequenceCategory): string {
  const parameters = canonicalizeVisualizationSearchParams(current);
  const normalized = normalizeAfFilterPreset(preset);
  parameters.set("afFilterPreset", normalized);
  const category = consequenceCategory ?? normalizeConsequenceCategory(parameters.get("csq"));
  if (category === "all")
    parameters.delete("csq");
  else
    parameters.set("csq", category);
  if (parameters.has("focus") && (!focusedVariant || !variantMatchesAfFilterPreset(focusedVariant, normalized, category)))
    parameters.delete("focus");
  return buildVisualizationHref(pathname, parameters);
}
