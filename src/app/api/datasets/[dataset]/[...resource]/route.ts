import { NextRequest, NextResponse } from "next/server";
import { PRIVATE_NO_STORE } from "@/lib/private-headers";
import { getDataset, type Dataset } from "@/lib/datasets";
import { InvalidPublicData } from "@/lib/pheweb/public-model";
import { PublicSourceError } from "@/lib/pheweb/public-http";
import { handleAssociationRequest as association } from "@/server/handlers/region-association";
import { handleRegionContextRequest as context } from "@/server/handlers/region-context";
import { handleRegionLdRequest as ld } from "@/server/handlers/region-ld";
import { handleAutocompleteRequest as autocomplete } from "@/server/handlers/search-autocomplete";
import { handlePublicExport } from "@/server/handlers/public-exports";
import { handleComparisonRequest, handleComparisonExport } from "@/features/comparison/api";

const HANDLERS = {
  comparison: handleComparisonRequest,
  "comparison/export": handleComparisonExport,
  "region/association": association,
  "region/context": context,
  "region/ld": ld,
  "search/autocomplete": autocomplete,
  "visualizations/phenotype/export": (request: NextRequest, dataset: Dataset) => handlePublicExport(request, dataset, "phenotype"),
  "visualizations/region/export": (request: NextRequest, dataset: Dataset) => handlePublicExport(request, dataset, "region"),
  "visualizations/phewas/export": (request: NextRequest, dataset: Dataset) => handlePublicExport(request, dataset, "phewas"),
};
const headers = PRIVATE_NO_STORE;

export async function GET(
  request: NextRequest,
  props: { params: Promise<{ dataset: string; resource: string[] }> },
) {
  const params = await props.params;
  const candidate = getDataset(params.dataset);
  const dataset = candidate?.source === "public" ? candidate : null;
  if (!dataset || params.resource.some((segment) => segment.includes("/") || segment.includes("\\")))
    return NextResponse.json({ error: "source_not_supplied" }, { status: 404, headers });
  const resource = params.resource.join("/");
  if (!Object.hasOwn(HANDLERS, resource) || (!dataset.genomeBuild && resource.startsWith("region/")))
    return NextResponse.json({ error: "source_not_supplied" }, { status: 404, headers });
  try {
    return await HANDLERS[resource as keyof typeof HANDLERS](request, dataset);
  } catch (error) {
    if (error instanceof PublicSourceError && error.reason === "not_found")
      return NextResponse.json({ error: "result_not_found" }, { status: 404, headers });
    if (error instanceof InvalidPublicData)
      return NextResponse.json({ error: "source_invalid" }, { status: 422, headers });
    if (error instanceof PublicSourceError)
      return NextResponse.json({ error: "source_unavailable" }, { status: 503, headers });
    console.error("[api/datasets] request failed", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500, headers });
  }
}
