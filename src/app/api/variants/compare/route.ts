import { NextRequest, NextResponse } from "next/server";
import { LOCAL_DATASET, getDataset } from "@/lib/datasets";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import { hasLocalRelease } from "@/lib/pheweb/paths";
import { PRIVATE_NO_STORE } from "@/lib/private-headers";
import { parseCompareQuery } from "@/features/global-variant-compare/query";
import {
  describeCompareDatasets,
  runGlobalVariantCompare,
  toDatasetDescriptor,
} from "@/features/global-variant-compare/server";
import type { CompareStreamEvent } from "@/features/global-variant-compare/contracts";

export const runtime = "nodejs";

/**
 * Live 20-dataset variant comparison API.
 *
 * Queries all 19 public biobanks and any mounted local PheWeb release in
 * parallel. Responses carry `private, no-store` headers so live comparison
 * snapshots are never served stale from downstream caches.
 *
 * Query params:
 * - `q` (required): rsID (e.g. `rs7903146`) or full variant ID (`10:112998590:C:T`)
 * - `build` (optional): `GRCh38` | `GRCh37` for coordinate queries (defaults to `GRCh38`)
 * - `dataset` (optional): single dataset ID to retry/refresh in isolation
 * - `stream=1` (optional): emit progressive `application/x-ndjson` events as each cohort resolves
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const parsed = parseCompareQuery(params.get("q"), params.get("build"));
  if (!parsed.ok) {
    return NextResponse.json(
      { error: "invalid_query", message: parsed.message },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const rawDataset = params.get("dataset")?.trim() || undefined;
  if (rawDataset !== undefined && !getDataset(rawDataset)) {
    return NextResponse.json(
      { error: "unknown_dataset", message: "The requested dataset is not registered." },
      { status: 404, headers: PRIVATE_NO_STORE },
    );
  }

  const stream = params.get("stream") === "1";

  if (!stream) {
    const result = await runGlobalVariantCompare({
      query: parsed.query,
      datasetId: rawDataset,
      signal: request.signal,
    });
    return NextResponse.json(result, { headers: PRIVATE_NO_STORE });
  }

  const encoder = new TextEncoder();
  const datasets =
    rawDataset === LOCAL_DATASET.id && !hasLocalRelease()
      ? [toDatasetDescriptor(getLocalDataset())]
      : describeCompareDatasets().filter(
          (entry) => !rawDataset || entry.datasetId === rawDataset,
        );
  const queriedAt = new Date().toISOString();
  const streamAbort = new AbortController();
  const onRequestAbort = () => streamAbort.abort(request.signal.reason);
  if (request.signal.aborted) {
    streamAbort.abort(request.signal.reason);
  } else {
    request.signal.addEventListener("abort", onRequestAbort, { once: true });
  }
  let closed = false;

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: CompareStreamEvent) => {
        if (closed || streamAbort.signal.aborted) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          closed = true;
          streamAbort.abort();
        }
      };

      const closeSafely = () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // ignore already closed or errored stream
        }
      };

      send({
        type: "start",
        query: parsed.query,
        queriedAt,
        datasets,
      });

      runGlobalVariantCompare({
        query: parsed.query,
        datasetId: rawDataset,
        signal: streamAbort.signal,
        onCohort: (result) => send({ type: "cohort", result }),
      })
        .then((finalResult) => {
          send({
            type: "done",
            completedAt: finalResult.completedAt,
            snapshotId: finalResult.snapshotId,
            localReleaseId: finalResult.localReleaseId,
            localReleaseKind: finalResult.localReleaseKind,
            sources: finalResult.sources,
            bridgedRsid: finalResult.bridgedRsid,
            liftover: finalResult.liftover,
            defaultOrientation: finalResult.defaultOrientation,
          });
          closeSafely();
        })
        .catch((error) => {
          if (!streamAbort.signal.aborted) {
            console.error("[api/variants/compare] stream error:", error);
          }
          closeSafely();
        })
        .finally(() => {
          request.signal.removeEventListener("abort", onRequestAbort);
        });
    },
    cancel() {
      closed = true;
      request.signal.removeEventListener("abort", onRequestAbort);
      streamAbort.abort();
    },
  });

  return new Response(body, {
    headers: {
      ...PRIVATE_NO_STORE,
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
