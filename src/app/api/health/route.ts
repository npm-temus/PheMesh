import { NextResponse } from "next/server";
import { assertServable, catalogIsStale } from "@/lib/pheweb/catalog";

export async function GET() {
  try {
    // The probe reports liveness and local release readiness. `assertServable`
    // is O(1): it parses the catalog (memoised), takes the first series, and
    // stats that series' association file AND its tabix index. It reads no
    // association rows, because a probe that scanned would be slower than the
    // pages it guards.
    //
    // The response shape is load-bearing and must not change: the Dockerfile
    // healthcheck tests `r.ok` only, and the README documents `{ok, ready}`.
    assertServable();
    // A tree replaced under a running process keeps the old memoised catalog,
    // so readiness has to compare the stamp on disk rather than trust the pin.
    // This is the successor to `pinnedReleaseIsGone`.
    if (catalogIsStale()) {
      throw new Error("PheWeb data changed on disk since this process read it");
    }
    return NextResponse.json(
      { ok: true, ready: true },
      {
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  } catch (error) {
    if (process.env.PHEMESH_ALLOW_ZERO_LOCAL_DATA === "true") {
      return NextResponse.json(
        { ok: true, ready: true, mode: "public-only", localReady: false },
        {
          headers: {
            "Cache-Control": "no-store",
          },
        },
      );
    }
    console.error("[health] data readiness failed", error);
    return NextResponse.json(
      { ok: false, ready: false, code: "no_valid_release" },
      {
        status: 503,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": "5",
        },
      },
    );
  }
}
