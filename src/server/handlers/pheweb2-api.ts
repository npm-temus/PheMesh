import "server-only";

import type { NextRequest } from "next/server";
import { exportsEnabled } from "@/lib/exports-enabled";
import { PRIVATE_NO_STORE } from "@/lib/private-headers";
import { readCapped } from "@/lib/read-capped";
import { isNoValidRelease } from "@/lib/pheweb/paths";
import { loadPheweb2ApiResource, Pheweb2ApiError } from "@/lib/pheweb/pheweb2-api";
import { loadPheweb2BatchVariants, PHEWEB2_BATCH_LIMITS } from "@/lib/pheweb/pheweb2-batch";
import { handlePheweb2Download } from "./pheweb2-download";

const PREFIX = "/api/v1";
const API_DESCRIPTION = Object.freeze({
  name: "PheWeb2-compatible local API",
  version: "1",
  referenceCommit: "0e7dd3af9e09e78fcf644d029cdbe5a4c8079d59",
  endpoints: [
    "GET /phenotypes/", "GET /phenotypes/{phenotype}/phenotypes_list",
    "GET /phenotypes/tophits", "GET /phenotypes/interaction_list",
    "GET /phenotypes/{phenotype}/{group}/manhattan", "GET /phenotypes/{phenotype}/{group}/qq",
    "GET /phenotypes/{phenotype}/{group}/filter?min_maf=0&max_maf=0.5&indel=both",
    "GET /phenotypes/{phenotype}/{group}/region/{chrom:start-end}",
    "GET /phenotypes/{phenotype}/{group}/download", "POST /phenotypes/variants",
    "GET /variant/stratification_list", "GET /variant/category_list", "GET /variant/{variant}/{group}",
    "GET /gene/", "GET /gene/{gene}", "GET /gene/{gene}/gene_position", "GET /autocomplete/?query={query}",
  ],
  notes: [
    "Groups and scientific fields are taken from the mounted dataset; absent sex stratifications are not invented.",
    "Filtered Manhattan summaries use the supplied strongest-100000 artifact and strict derived-MAF bounds.",
    "Downloads cover the complete supplied association series; filtered downloads apply the same MAF and indel predicates to that complete series.",
    "Native prepared Manhattan and QQ responses retain their source coverage and fields.",
    "Filtered plots use default PheWeb2 binning and peak settings; custom upstream config.py overrides are not imported.",
  ],
  batchLimits: PHEWEB2_BATCH_LIMITS,
});

type Dependencies = {
  load: typeof loadPheweb2ApiResource;
  batch: typeof loadPheweb2BatchVariants;
  download: typeof handlePheweb2Download;
  exportsEnabled: () => boolean;
};
const defaults: Dependencies = {
  load: loadPheweb2ApiResource,
  batch: loadPheweb2BatchVariants,
  download: handlePheweb2Download,
  exportsEnabled,
};

function failure(status: number, code: string, message: string): Response {
  return Response.json({ data: [], message, error: code }, { status });
}

function privateResponse(response: Response, head: boolean): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", PRIVATE_NO_STORE["Cache-Control"]);
  const vary = new Set((headers.get("Vary") ?? "").split(",").map((part) => part.trim()).filter(Boolean));
  if (![...vary].some((part) => part.toLowerCase() === "cookie")) vary.add("Cookie");
  headers.set("Vary", [...vary].join(", "));
  headers.set("X-Content-Type-Options", "nosniff");
  if (head) void response.body?.cancel().catch(() => undefined);
  return new Response(head ? null : response.body, { status: response.status, statusText: response.statusText, headers });
}

/** Decode the URL once at the boundary; reject separators inside an identity. */
function resourceFor(url: URL): string[] {
  if (url.pathname !== PREFIX && !url.pathname.startsWith(`${PREFIX}/`)) {
    throw new Pheweb2ApiError(404, "not_found", "API resource not found.");
  }
  const path = url.pathname.slice(PREFIX.length).replace(/^\//, "").replace(/\/$/, "");
  if (!path) return [];
  const parts = path.split("/");
  if (parts.length > 6) throw new Pheweb2ApiError(404, "not_found", "API resource not found.");
  return parts.map((part) => {
    let decoded: string;
    try { decoded = decodeURIComponent(part); }
    catch { throw new Pheweb2ApiError(400, "invalid_request", "A path segment has invalid encoding."); }
    if (!decoded || decoded.length > 2048 || /[\\/\u0000-\u001f\u007f]/u.test(decoded) || decoded === "." || decoded === "..") {
      throw new Pheweb2ApiError(400, "invalid_request", "A path segment is invalid.");
    }
    return decoded;
  });
}

function validateQuery(resource: readonly string[], params: URLSearchParams): void {
  const allowed = resource.length === 1 && resource[0] === "autocomplete"
    ? new Set(["query"])
    : resource.length === 4 && resource[0] === "phenotypes" && ["filter", "download"].includes(resource[3])
      ? new Set(["min_maf", "max_maf", "indel"])
      : new Set<string>();
  for (const key of params.keys()) {
    if (!allowed.has(key) || params.getAll(key).length !== 1) {
      throw new Pheweb2ApiError(400, "invalid_request", "Query parameters must be supported by the resource and supplied once.");
    }
  }
}

async function execute(request: NextRequest, dependencies: Dependencies): Promise<Response> {
  if (request.signal.aborted) return failure(499, "cancelled", "The request was cancelled.");
  const url = new URL(request.url), resource = resourceFor(url);
  const isBatch = resource.length === 2 && resource[0] === "phenotypes" && resource[1] === "variants";
  const allow = isBatch ? "POST, OPTIONS" : "GET, HEAD, OPTIONS";
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { Allow: allow } });
  if (request.method === "POST" && isBatch) {
    if (url.search) throw new Pheweb2ApiError(400, "invalid_request", "Batch requests do not accept query parameters.");
    if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return failure(415, "unsupported_media_type", "Use application/json for a variant batch.");
    }
    const body = await readCapped(new Response(request.body), PHEWEB2_BATCH_LIMITS.bodyBytes);
    if (!body) return failure(413, "batch_too_large", "The batch request body is too large.");
    let payload: unknown;
    try { payload = JSON.parse(body.text); }
    catch { return failure(400, "invalid_request", "The request body must be valid JSON."); }
    return Response.json(await dependencies.batch(payload, { signal: request.signal }));
  }
  if (!["GET", "HEAD"].includes(request.method) || isBatch) {
    const response = failure(405, "method_not_allowed", "This HTTP method is not supported for the resource.");
    response.headers.set("Allow", allow);
    return response;
  }
  validateQuery(resource, url.searchParams);
  if (!resource.length || (resource.length === 1 && resource[0] === "docs")) {
    if (url.search) throw new Pheweb2ApiError(400, "invalid_request", "API documentation does not accept query parameters.");
    return Response.json(API_DESCRIPTION);
  }
  if (resource.length === 4 && resource[0] === "phenotypes" && resource[3] === "download") {
    if (!dependencies.exportsEnabled()) return failure(404, "exports_disabled", "Downloads are disabled.");
    return dependencies.download(request, resource[1], resource[2]);
  }
  const result = await dependencies.load(resource, url.searchParams, { signal: request.signal });
  return Response.json(result.data, { status: result.status, headers: result.headers });
}

export async function handlePheweb2ApiRequest(request: NextRequest, overrides: Partial<Dependencies> = {}): Promise<Response> {
  let response: Response;
  try { response = await execute(request, { ...defaults, ...overrides }); }
  catch (error) {
    if (request.signal.aborted) response = failure(499, "cancelled", "The request was cancelled.");
    else if (error instanceof Pheweb2ApiError) {
      response = failure(error.status, error.code, error.message);
      if (error.status === 503 && error.code === "service_busy") response.headers.set("Retry-After", "5");
    }
    else if (typeof error === "object" && error !== null && "code" in error && error.code === "SOURCE_INVALID") {
      response = failure(422, "source_invalid", "The supplied association data contains an invalid scientific value.");
    }
    else if (isNoValidRelease(error)) response = failure(503, "source_unavailable", "The local dataset is unavailable.");
    else {
      console.error("[api/v1]", error);
      response = failure(500, "internal_error", "Internal server error.");
    }
  }
  return privateResponse(response, request.method === "HEAD");
}
