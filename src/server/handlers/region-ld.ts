import "server-only";
import type { Dataset } from "@/lib/datasets";
import { withDatasetData } from "@/lib/pheweb/dataset-context";
import { portalConfig } from "@/features/regional-page/portal";
import { NextRequest, NextResponse } from "next/server";
import { DEFAULT_LD_POPULATION, isLdPopulation } from "@/features/regional-page/contracts";
import { FAILURE_STATUS, jsonError, parseSeriesParams } from "@/features/regional-page/api";
import { PRIVATE_NO_STORE, PRIVATE_REVALIDATE } from "@/lib/private-headers";
import { loadRegionLd } from "@/features/regional-page/server";

/**
 * r² between a reference variant and the variants of one series in a window:
 * `?trait=&ancestry=&region=&ref=11:5226943:C:T&pop=SAS`. The reference panel is
 * 1000 Genomes, which the LocusZoom LD server holds; a variant it lacks answers
 * `ref_not_in_panel`, and a failure to reach it answers `service_unavailable`,
 * both as a normal 200 so the plot can say why it has no colours.
 */
export async function handleRegionLdRequest(request: NextRequest, dataset: Dataset) {
  const params = request.nextUrl.searchParams;
  const parsed = parseSeriesParams(params, dataset);
  if (!parsed.ok) return parsed.response;
  const ref = params.get("ref")?.trim() ?? "";
  if (ref.length === 0 || ref.length > 2048) return jsonError("ref is required", 400);
  const popParam = params.get("pop");
  if (popParam !== null && !isLdPopulation(popParam)) return jsonError("pop must name a 1000 Genomes population", 400);
  const pop =
    popParam !== null
      ? (popParam as typeof DEFAULT_LD_POPULATION)
      : (dataset.defaultLdPopulation ?? DEFAULT_LD_POPULATION);
  const headers = dataset.source === "local" ? PRIVATE_NO_STORE : PRIVATE_REVALIDATE;

  if (!portalConfig().enabled) return NextResponse.json({ status: "unavailable", ref, pop, reason: "disabled" }, { headers });

  const outcome = await withDatasetData(dataset, ["api", "region", "association"], () => loadRegionLd({
    dataset,
    trait: parsed.trait,
    ancestry: parsed.ancestry,
    window: parsed.window,
    ref,
    pop,
  }));
  if (outcome.status === "failed") return jsonError(outcome.code, FAILURE_STATUS[outcome.code]);
  return NextResponse.json(outcome.response, { headers });
}
