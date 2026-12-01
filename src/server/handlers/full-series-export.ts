import "server-only";

import type { NextRequest } from "next/server";
import { PRIVATE_NO_STORE } from "@/lib/private-headers";
import { exportsEnabled } from "@/lib/exports-enabled";
import { openFullSeries, SeriesChangedError, type OpenSeries } from "@/lib/pheweb/full-series";
import { exactKeys } from "@/features/visualizations-next/export/contracts";
import { exportFilenamePart } from "@/features/visualizations-next/export/server-response";

const headers = PRIVATE_NO_STORE;
const QUERY_KEYS = new Set(["trait", "ancestry", "format", "file"]);
const failure = (error: string, status: number) => Response.json({ error,
  ...(status === 409 ? { message: "The supplied association file changed. Refresh the phenotype page and download the current series." } : {}),
}, { status, headers });
type Dependencies = {
  enabled: () => boolean;
  open: (trait: string, ancestry: string) => Promise<OpenSeries | null>;
};
const defaults: Dependencies = {
  enabled: exportsEnabled,
  open: openFullSeries,
};

/** A bounded original-file stream, independent of plot export row limits. */
export async function handleFullSeriesExport(request: NextRequest, dependencies: Dependencies = defaults): Promise<Response> {
  if (!dependencies.enabled()) return failure("exports_disabled", 404);
  const url = new URL(request.url);
  const params = url.searchParams;
  const trait = params.get("trait"), ancestry = params.get("ancestry"), format = params.get("format"), expected = params.get("file");
  if (!exactKeys(url, QUERY_KEYS, []) || !trait || trait.length > 200 || !ancestry || ancestry.length > 128 || !["gz", "json"].includes(format ?? "") || !/^series-v1-[a-f0-9]{64}$/.test(expected ?? "")) return failure("invalid_request", 400);
  if (request.signal.aborted) return failure("cancelled", 499);
  let opened: OpenSeries | null;
  try { opened = await dependencies.open(trait, ancestry); }
  catch (error) {
    if (request.signal.aborted) return failure("cancelled", 499);
    return failure(error instanceof SeriesChangedError ? "source_changed" : "source_unavailable", error instanceof SeriesChangedError ? 409 : 503);
  }
  if (!opened) return request.signal.aborted ? failure("cancelled", 499) : failure("series_not_found", 404);
  const { handle, manifest, assertUnchanged } = opened;
  if (request.signal.aborted) { await handle.close().catch(() => undefined); return failure("cancelled", 499); }
  if (manifest.seriesId !== expected) { await handle.close().catch(() => undefined); return failure("source_changed", 409); }
  try { await assertUnchanged(); }
  catch { await handle.close().catch(() => undefined); return request.signal.aborted ? failure("cancelled", 499) : failure("source_changed", 409); }
  if (request.signal.aborted) { await handle.close().catch(() => undefined); return failure("cancelled", 499); }
  const stem = `${exportFilenamePart(trait)}-${exportFilenamePart(ancestry)}-full-series`;
  if (format === "json") {
    // The manifest was checked against the file just above; it needs no further reads.
    await handle.close();
    return Response.json(manifest, { headers: { ...headers, "Content-Disposition": `attachment; filename="${stem}.manifest.json"` } });
  }
  let offset = 0, closed = false, terminated = false;
  let closing: Promise<void> | undefined;
  const close = () => {
    if (!closing) {
      closed = true;
      request.signal.removeEventListener("abort", abort);
      closing = Promise.resolve().then(() => handle.close());
    }
    return closing;
  };
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const abort = () => {
    if (!terminated) {
      terminated = true;
      controller?.error(new DOMException("Download cancelled", "AbortError"));
    }
    void close().catch(() => undefined);
  };
  const stream = new ReadableStream<Uint8Array>({
    start(value) { controller = value; request.signal.addEventListener("abort", abort, { once: true }); if (request.signal.aborted) abort(); },
    async pull(value) {
      try {
        if (closed) return;
        await assertUnchanged();
        if (closed) return;
        const buffer = new Uint8Array(64 * 1024);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
        if (closed) return;
        if (!bytesRead) {
          await assertUnchanged();
          if (closed) return;
          await close();
          if (!terminated) { terminated = true; value.close(); }
          return;
        }
        offset += bytesRead;
        value.enqueue(buffer.subarray(0, bytesRead));
      } catch (error) {
        if (!terminated) { terminated = true; value.error(error); }
        await close().catch(() => undefined);
      }
    },
    cancel() { terminated = true; return close().catch(() => undefined); },
  });
  return new Response(stream, { headers: {
    ...headers,
    "Content-Type": "application/gzip",
    "Content-Length": String(manifest.bytes),
    "Content-Disposition": `attachment; filename="${stem}.tsv.gz"`,
    "X-Pheweb-Series-Identity": manifest.seriesId,
    ...(manifest.sha256 ? { "X-Content-SHA256": manifest.sha256 } : {}),
  } });
}
