import { NextRequest, NextResponse } from "next/server";
import { jsonError } from "@/features/regional-page/api";
import { PRIVATE_NO_STORE } from "@/lib/private-headers";
import { MAX_LOOKUP_RSIDS, isRsid } from "@/features/variant-page/lookup-contracts";
import { loadVariantLinks } from "@/features/variant-page/lookups";
import { parseDecodedVariantId } from "@/lib/variants";

/**
 * The outside links worth adding to a variant's page, as the old PheWeb page added them once it
 * had loaded: `?variant=11:5227002:T:A&rsid=rs334` answers which of ClinVar, PubMed and Open
 * Targets know the variant (see `lookups.ts`). A service that could not be asked, or that has
 * nothing, is simply absent from the answer, so a failure is a normal 200 and the page shows
 * fewer links, not an error. With `VARIANT_LOOKUPS_ENABLED=false` nothing is asked.
 *
 * `searchParams` arrive decoded, so the variant goes straight to `parseDecodedVariantId`.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const variant = parseDecodedVariantId(params.get("variant") ?? "");
  if (variant === null) return jsonError("variant must be chrom:pos:ref:alt", 400);
  const rsids = params.getAll("rsid");
  if (rsids.length > MAX_LOOKUP_RSIDS || !rsids.every(isRsid)) {
    return jsonError(`rsid must be at most ${MAX_LOOKUP_RSIDS} rsIDs such as rs334`, 400);
  }

  return NextResponse.json(
    await loadVariantLinks({ variant, rsids }, { signal: request.signal }),
    { headers: PRIVATE_NO_STORE },
  );
}
