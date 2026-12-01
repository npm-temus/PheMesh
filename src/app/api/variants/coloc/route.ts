import { NextRequest, NextResponse } from "next/server";
import { getDataset } from "@/lib/datasets";
import { PRIVATE_NO_STORE } from "@/lib/private-headers";
import { parseColocSearchParams } from "@/features/global-coloc/contracts";
import { runGlobalColoc } from "@/features/global-coloc/server";

export const runtime = "nodejs";

/**
 * Live 500 kb cross-build, cross-ancestry Wakefield `coloc.abf` + joint credible-set
 * narrowing API.
 *
 * Query params:
 * - `dataset1`, `trait1` (required), `stratum1` (optional)
 * - `dataset2`, `trait2` (required), `stratum2` (optional)
 * - `chrom`, `pos` (required; center coordinate on `build` or `dataset1`'s genome build)
 * - `ref`, `alt` (optional; queried variant alleles on `build` for speculative parallel 1000G LD prefetch)
 * - `build` (optional): `GRCh38` | `GRCh37`
 * - `windowKb` (optional): 10..500 (default 500)
 * - `minCsCoverage` (optional): 0.50..0.95 (default 0.80; minimum pre-intersection 95% credible-set mass retained)
 * - `allowHla` (optional): `true` | `false` (default `false`)
 * - `allowOverlap` (optional): `true` | `false` (default `false`; fail-closed `OVERLAP_FORBIDDEN` when overlapping cohorts are requested unless overridden for diagnostics)
 * - `allowPvalTruncated` (optional): `true` | `false` (default `false`; fail-closed `PVAL_TRUNCATED_SUMMARY_STATS` when quantitative upstream summary statistics appear truncated at p <= 0.055 unless overridden for diagnostics)
 * - `includeLd` (optional): `true` | `false` (default `true`)
 */
export async function GET(request: NextRequest) {
  const parsed = parseColocSearchParams(request.nextUrl.searchParams);
  if (!parsed.ok) {
    return NextResponse.json(
      { error: "invalid_query", message: parsed.message },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  if (!getDataset(parsed.query.dataset1) || !getDataset(parsed.query.dataset2)) {
    return NextResponse.json(
      { error: "unknown_dataset", message: "One or both requested datasets are not registered." },
      { status: 404, headers: PRIVATE_NO_STORE },
    );
  }

  const result = await runGlobalColoc(parsed.query, { signal: request.signal });
  return NextResponse.json(result, { headers: PRIVATE_NO_STORE });
}
