import "server-only";
import type { Dataset } from "@/lib/datasets";
import { withDatasetData } from "@/lib/pheweb/dataset-context";
import { NextRequest, NextResponse } from "next/server";
import { FAILURE_STATUS, jsonError, parseSeriesParams } from "@/features/regional-page/api";
import { PRIVATE_NO_STORE, PRIVATE_REVALIDATE } from "@/lib/private-headers";
import { loadRegionRows } from "@/features/regional-page/server";

/**
 * The association rows of one series in one window -- the counterpart of the old
 * PheWeb `/api/region/<phenocode>/lz-results/`, which LocusZoom called on every
 * pan and zoom. `?trait=&ancestry=&region=11:5026943-5426943`.
 */
export async function handleAssociationRequest(request: NextRequest, dataset: Dataset) {
  const parsed = parseSeriesParams(request.nextUrl.searchParams, dataset);
  if (!parsed.ok) return parsed.response;

  const outcome = await withDatasetData(dataset, ["api", "region", "association"], () => loadRegionRows(parsed.trait, parsed.ancestry, parsed.window));
  if (outcome.status === "failed") return jsonError(outcome.code, FAILURE_STATUS[outcome.code]);
  const headers = dataset.source === "public" ? PRIVATE_REVALIDATE : PRIVATE_NO_STORE;
  return NextResponse.json(outcome.response, { headers });
}
