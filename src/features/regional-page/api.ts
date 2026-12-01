import "server-only";

import { NextResponse } from "next/server";
import type { RegionWindow } from "@/features/regional-page/contracts";
import { parseRegionWindow } from "@/features/visualizations-next/region/state";
import { CONTEXT_MAX_SPAN, parseRegionLoose, spanOf, startsPastChromosome } from "@/lib/genomics/region-window";
import { isAncestrySlug, type Ancestry } from "@/lib/ancestry";
import type { Dataset } from "@/lib/datasets";
import { PRIVATE_NO_STORE } from "@/lib/private-headers";

export function jsonError(error: string, status: number): NextResponse {
  return NextResponse.json({ error }, { status, headers: PRIVATE_NO_STORE });
}

export type ParsedRegionQuery =
  | Readonly<{ ok: true; window: RegionWindow }>
  | Readonly<{ ok: false; response: NextResponse }>;

/** `?region=11:5026943-5426943`, in the forms the page URLs take (commas and a `chr` prefix are accepted). */
export function parseWindowParam(params: URLSearchParams, dataset: Dataset): ParsedRegionQuery {
  const raw = params.get("region");
  if (raw === null || raw.length === 0 || raw.length > 64) return { ok: false, response: jsonError("region is required", 400) };
  const parsed = parseRegionWindow(raw);
  if (parsed.status === "region_too_wide") return { ok: false, response: jsonError("region_too_wide", 400) };
  if (parsed.status !== "ready") return { ok: false, response: jsonError("invalid_region", 400) };
  if (!dataset.genomeBuild) return { ok: false, response: jsonError("genome_build_unconfirmed", 503) };
  if (startsPastChromosome(parsed.window, dataset.genomeBuild)) return { ok: false, response: jsonError("invalid_region", 400) };
  return { ok: true, window: parsed.window };
}

/**
 * The window of a CONTEXT request, which is wider than any view: the plot asks
 * for its view plus a view's width either side, so a pan or a zoom-out lands in
 * what is already loaded (`contextWindowFor`). The 500 kb limit belongs to the
 * association rows, which are drawn one by one; genes, a recombination curve and
 * catalog positions are few, and this is their own bound.
 */
export function parseContextWindowParam(params: URLSearchParams, dataset: Dataset): ParsedRegionQuery {
  const window = parseRegionLoose(params.get("region") ?? "");
  if (window === null) return { ok: false, response: jsonError("invalid_region", 400) };
  if (spanOf(window) > CONTEXT_MAX_SPAN) return { ok: false, response: jsonError("region_too_wide", 400) };
  if (!dataset.genomeBuild) return { ok: false, response: jsonError("genome_build_unconfirmed", 503) };
  if (startsPastChromosome(window, dataset.genomeBuild)) return { ok: false, response: jsonError("invalid_region", 400) };
  return { ok: true, window };
}

export type ParsedSeriesQuery =
  | Readonly<{ ok: true; trait: string; ancestry: Ancestry; window: RegionWindow }>
  | Readonly<{ ok: false; response: NextResponse }>;

export function parseSeriesParams(params: URLSearchParams, dataset: Dataset): ParsedSeriesQuery {
  const window = parseWindowParam(params, dataset);
  if (!window.ok) return window;
  const trait = params.get("trait")?.trim() ?? "";
  if (trait.length === 0 || trait.length > 200 || /[\u0000-\u001f\u007f]/.test(trait)) {
    return { ok: false, response: jsonError("trait is required", 400) };
  }
  /* Well-formed, not known: which strata exist is the release's to say, and a route that
     parses before it reads the catalog must not throw when there is no release. A well-formed
     name that is no stratum of the trait is answered by the loaders as `series_missing`. */
  const ancestry = params.get("ancestry") ?? "";
  if (!isAncestrySlug(ancestry)) return { ok: false, response: jsonError("ancestry must name a stratum", 400) };
  return { ok: true, trait, ancestry, window: window.window };
}

/** The HTTP status each failure to read rows is answered with. */
export const FAILURE_STATUS = {
  series_missing: 404,
  region_too_wide: 400,
  density_limit_exceeded: 413,
  no_valid_release: 503,
  source_unavailable: 503,
  source_invalid: 422,
  unknown_failure: 500,
  invalid_reference: 400,
} as const;
