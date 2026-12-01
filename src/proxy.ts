import { NextResponse, type NextRequest } from "next/server";
import { datasetForRequestPath } from "@/lib/datasets";
import { PRIVATE_NO_STORE } from "@/lib/private-headers";

function noStoreResponse(response: NextResponse): NextResponse {
  for (const [name, value] of Object.entries(PRIVATE_NO_STORE)) response.headers.set(name, value);
  return response;
}

/** JSON `{ error }` for API calls, the bare message for page navigations. */
function errorResponse(
  request: NextRequest,
  message: string,
  init: ResponseInit,
): NextResponse {
  return request.nextUrl.pathname.startsWith("/api/")
    ? NextResponse.json({ error: message }, init)
    : new NextResponse(message, init);
}

/**
 * Request boundary proxy. In Next 16 the middleware file is `proxy.ts`.
 *
 * Handles canonical trailing-slash normalization (while preserving `/api/v1/`
 * trailing-slash collection URLs for PheWeb 2 clients) and rejects requests to
 * unregistered `/datasets/<id>` or `/api/datasets/<id>` paths with 404 before
 * route dispatch.
 */
export function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  if (pathname.length > 1 && pathname.endsWith("/") && !pathname.startsWith("/api/v1/")) {
    // A NextURL clone retains its original trailing-slash formatting flag.
    const canonical = new URL(request.url);
    canonical.pathname = pathname.replace(/\/+$/, "");
    return noStoreResponse(NextResponse.redirect(canonical, 308));
  }
  const dataset = datasetForRequestPath(pathname);
  if (!dataset) {
    return noStoreResponse(errorResponse(request, "Dataset not found", { status: 404 }));
  }
  // In Next.js 16, response headers set in proxy take precedence over single-value
  // Route Handler headers (including `Cache-Control`). Let API Route Handlers own
  // their own cache policy on pass-throughs.
  if (pathname.startsWith("/api/")) {
    return NextResponse.next();
  }
  return noStoreResponse(NextResponse.next());
}

export const config = {
  // Inspect application URLs and skip Next's own asset routes, the health check,
  // and the static icon files shipped under `src/app/`.
  //
  // Do NOT exempt by file extension (`.*\\..*` or closed extension lists):
  // PheWeb identifiers can contain dots (e.g. `/gene/foo.json`, `/pheno/250.2`).
  matcher: [
    "/((?!api/health/?$|robots\\.txt/?$|_next/static/|_next/image|__nextjs|favicon\\.ico/?$|icon\\.svg/?$).*)",
  ],
};
