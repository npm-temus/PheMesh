import { parseExportErrorBody } from "@/features/visualizations-next/export/error-body";
import { announceExportFailure as announceFailure } from "@/features/visualizations-next/export/export-announcements";
import { safeFilenameSegment } from "@/features/visualizations-next/export/filename";

export type FullSeriesLinks = Readonly<{ data: string; manifest: string; seriesId: string }>;
export type StudyDownload = Readonly<{ href: string; label: string }>;

export type FullSeriesDownloadOptions = Readonly<{
  fetcher?: typeof fetch;
  document?: Document;
}>;

const announcedErrors = new WeakSet<object>();

export function isAnnouncedFullSeriesError(error: unknown): boolean {
  return typeof error === "object" && error !== null && announcedErrors.has(error);
}

function markAnnounced(error: unknown): void {
  if (typeof error === "object" && error !== null) announcedErrors.add(error);
}

/** Announce once per error: an error the export client already announced is marked, not repeated. */
function announceExportFailure(error: unknown, doc: Document): void {
  if (isAnnouncedFullSeriesError(error)) return;
  announceFailure(error, doc);
  markAnnounced(error);
}

function validateFullSeriesUrl(href: string): URL {
  const url = new URL(href, window.location.origin);
  if (!href.startsWith("/") || href.startsWith("//") || url.origin !== window.location.origin || url.pathname !== "/api/visualizations/series/export")
    throw new TypeError("A full-series download must use the local series endpoint");
  return url;
}

function fullSeriesManifestFilename(url: URL): string {
  const trait = safeFilenameSegment(url.searchParams.get("trait") ?? "", "trait", 64);
  const ancestry = safeFilenameSegment(url.searchParams.get("ancestry") ?? "", "series", 64);
  return `${trait}-${ancestry}-full-series.manifest.json`;
}

async function formatPrecheckHttpError(response: Response): Promise<string> {
  const body = await parseExportErrorBody(response);
  if (response.status === 401) {
    if (body.message) {
      return /\bsign\s*in\b|\blog\s*in\b/iu.test(body.message) ? body.message : `${body.message}. Sign in again to export`;
    }
    return "Your session has expired. Sign in again to export";
  }
  if (response.status === 403) {
    return body.message ?? "You do not have permission to export this dataset";
  }
  if (response.status === 404) {
    return body.message ?? "The requested export could not be found";
  }
  if (response.status === 409) {
    if (body.message) {
      return /\brefresh\b/iu.test(body.message) ? body.message : `${body.message}. Refresh the page and export again`;
    }
    return "The supplied association file changed. Refresh the phenotype page and download the current series";
  }
  if (response.status === 503) {
    return body.message ?? "The export service is temporarily unavailable. Try again shortly";
  }
  if (response.status === 504) {
    return body.message ?? "Preparing the export timed out. Try again shortly";
  }
  return body.message ?? `Export request failed with HTTP ${response.status}`;
}

/** Native navigation in a new tab; the browser's download manager streams large attachments. */
function clickThrough(href: string, download: boolean): void {
  const anchor = document.createElement("a");
  anchor.href = href;
  if (download) anchor.download = "";
  anchor.target = "_blank";
  anchor.rel = "noopener noreferrer";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

/** The server supplies this allowlisted study link; native navigation also streams large attachments. */
export function openStudyDownload(href: string): void {
  const url = new URL(href);
  if (url.protocol !== "https:" || url.username || url.password) throw new TypeError("A study download needs a safe HTTPS URL");
  clickThrough(url.href, false);
}

/**
 * Validate a full-series `.tsv.gz` link with a same-origin HEAD pre-check so
 * 409/401/404/503 responses surface visibly instead of downloading raw JSON,
 * then stream the attachment through the browser's native download anchor.
 */
export async function downloadFullSeriesData(
  href: string,
  options: FullSeriesDownloadOptions = {},
): Promise<void> {
  const doc = options.document ?? document;
  let url: URL;
  try {
    url = validateFullSeriesUrl(href);
  } catch (error) {
    announceExportFailure(error, doc);
    throw error;
  }
  const fetcher = options.fetcher ?? (typeof globalThis.fetch === "function" ? globalThis.fetch : null);
  if (fetcher) {
    let response: Response;
    try {
      response = await fetcher(url.href, {
        method: "HEAD",
        credentials: "same-origin",
      });
    } catch (error) {
      announceExportFailure(error, doc);
      throw error;
    }
    if (!response.ok && response.status !== 405) {
      const error = new Error(await formatPrecheckHttpError(response));
      announceExportFailure(error, doc);
      throw error;
    }
  }
  try {
    clickThrough(url.href, true);
  } catch (error) {
    announceExportFailure(error, doc);
    throw error;
  }
}

/** Download the full-series provenance manifest via the export client so HTTP/JSON errors surface cleanly. */
export async function downloadFullSeriesManifest(
  href: string,
  options: FullSeriesDownloadOptions = {},
): Promise<void> {
  const doc = options.document ?? document;
  let url: URL;
  try {
    url = validateFullSeriesUrl(href);
  } catch (error) {
    announceExportFailure(error, doc);
    throw error;
  }
  let createExportDownloadClient: typeof import("@/features/visualizations-next/export/download-client")["createExportDownloadClient"];
  try {
    ({ createExportDownloadClient } = await import("@/features/visualizations-next/export/download-client"));
  } catch (error) {
    announceExportFailure(error, doc);
    throw error;
  }
  const client = createExportDownloadClient({
    fetcher: options.fetcher,
    document: doc,
  });
  try {
    await client.download({
      url: url.href,
      filename: fullSeriesManifestFilename(url),
    });
  } catch (error) {
    markAnnounced(error);
    throw error;
  }
}
