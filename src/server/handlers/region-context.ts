import "server-only";
import type { Dataset } from "@/lib/datasets";
import { NextRequest, NextResponse } from "next/server";
import { parseContextWindowParam } from "@/features/regional-page/api";
import { PRIVATE_NO_STORE } from "@/lib/private-headers";
import { loadRegionContext } from "@/features/regional-page/server";

const PUBLIC_CONTEXT_CACHE = { "Cache-Control": "public, max-age=300, stale-while-revalidate=3600" } as const;

/**
 * Gene models, recombination rate and GWAS Catalog hits for a window. They are
 * the same for every phenotype, so this asks for no series: `?region=11:4726943-5726943`.
 * The window may be wider than a plot's view (up to `CONTEXT_MAX_SPAN`), because
 * the plot asks for margin either side. Each layer reports its own status, and
 * one failing leaves the others intact.
 */
export async function handleRegionContextRequest(request: NextRequest, dataset: Dataset) {
  const parsed = parseContextWindowParam(request.nextUrl.searchParams, dataset);
  if (!parsed.ok) return parsed.response;

  const headers = dataset.source === "public" ? PUBLIC_CONTEXT_CACHE : PRIVATE_NO_STORE;
  return NextResponse.json(await loadRegionContext(dataset, parsed.window), { headers });
}
