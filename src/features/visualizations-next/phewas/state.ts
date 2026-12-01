import type { SearchParamRecord } from "@/features/visualizations-next/contracts";
import type { PhewasRequestedState } from "@/features/visualizations-next/phewas/contracts";
import { buildVisualizationHref, canonicalizeVisualizationSearchParams } from "@/features/visualizations-next/url-state";

const PHEWAS_SEARCH_PARAMS = ["focus"] as const;

function normalizedValue(value: string | null): string | null {
  const normalized = value?.trim() ?? "";
  return normalized.length > 0 ? normalized : null;
}

/**
 * The variant page's whole shareable state is which phenotype is selected. A link
 * from the earlier page may still carry `ancestry` and `mode`; they are not read,
 * and the allowlist drops them from any URL rebuilt from this state.
 */
export function parsePhewasRequestedState(
  input: SearchParamRecord | URLSearchParams,
): PhewasRequestedState {
  const focus = normalizedValue(canonicalizeVisualizationSearchParams(input, PHEWAS_SEARCH_PARAMS).get("focus"));
  return focus ? { focus } : {};
}

export function buildPhewasFocusHref(pathname: string, focus: string | null): string {
  const params = new URLSearchParams();
  const value = normalizedValue(focus);
  if (value) params.set("focus", value);
  return buildVisualizationHref(pathname, params, PHEWAS_SEARCH_PARAMS);
}

export function buildCanonicalPhewasVariantHref(
  canonicalVariantId: string,
  input: SearchParamRecord | URLSearchParams,
): string {
  return buildPhewasFocusHref(
    `/variant/${encodeURIComponent(canonicalVariantId)}`,
    parsePhewasRequestedState(input).focus ?? null,
  );
}
