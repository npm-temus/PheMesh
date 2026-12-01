import {
  announceVisualizationExport,
  exportFailureMessage,
  type ExportAnnouncementOptions,
} from "@/features/visualizations-next/export/export-announcements";
import { parseExportErrorBody, type ParsedExportErrorBody } from "@/features/visualizations-next/export/error-body";

export {
  VISUALIZATION_EXPORT_EVENT,
  announceVisualizationExport,
  subscribeVisualizationExport,
  type ExportAnnouncementEvent,
  type ExportAnnouncementKind,
  type ExportAnnouncementListener,
  type ExportAnnouncementOptions,
} from "@/features/visualizations-next/export/export-announcements";

export type ExportDownloadResult = "downloaded" | "cancelled";

export type ExportDownloadRequest = Readonly<{
  url: string | URL;
  filename: string;
}>;

export type ExportBlobDownloadRequest = Readonly<{
  blob: Blob;
  filename: string;
}>;

export type ExportDownloadClientOptions = Readonly<{
  announcer?: (message: string, options?: ExportAnnouncementOptions) => void;
  fetcher?: typeof fetch;
  document?: Document;
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
  scheduleRevoke?: (callback: () => void) => void;
}>;

export type ExportDownloadClient = Readonly<{
  download: (request: ExportDownloadRequest) => Promise<ExportDownloadResult>;
  downloadBlob: (request: ExportBlobDownloadRequest) => Promise<ExportDownloadResult>;
  cancel: () => void;
}>;

type ActiveDownload = Readonly<{
  id: number;
  controller: AbortController;
  filename: string;
}>;

const DEFAULT_OBJECT_URL_REVOKE_DELAY_MS = 30_000;

function safeFilename(value: string): string {
  const filename = value.trim();
  if (
    filename.length === 0 ||
    filename.length > 200 ||
    filename === "." ||
    filename === ".." ||
    /[\\/\u0000-\u001f\u007f]/u.test(filename)
  ) {
    throw new TypeError("Export filename must be a safe basename of at most 200 characters");
  }
  return filename;
}

function safeRequestUrl(value: string | URL, owner: Document): URL {
  const base = new URL(owner.baseURI);
  const target = new URL(value.toString(), base);
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    throw new TypeError("Export downloads require an HTTP or HTTPS URL");
  }
  if (target.origin !== base.origin) {
    throw new TypeError("Export downloads must use a same-origin URL");
  }
  return target;
}

const EXPORT_ERROR_CODE_COPY: Readonly<Record<string, string>> = Object.freeze({
  session_expired: "Your session has expired. Sign in again to export",
  unauthenticated: "Your session has expired. Sign in again to export",
  unauthorized: "Your session has expired. Sign in again to export",
  authentication_required: "Your session has expired. Sign in again to export",
  "authentication required": "Your session has expired. Sign in again to export",
  snapshot_required: "This result or export link has changed. Refresh the page and export again",
  snapshot_mismatch: "This result or export link has changed. Refresh the page and export again",
  release_mismatch: "This result or export link has changed. Refresh the page and export again",
  source_changed: "The underlying dataset changed. Refresh the page and export again",
  result_limit_exceeded: "This export exceeds the maximum size limit. Narrow the region or filters and try again",
  region_too_wide: "The selected region is too wide to export. Narrow the window and try again",
  region_too_dense: "This region contains too many variants to export. Narrow the window and try again",
  batch_too_large: "This export request is too large. Narrow the selection and try again",
  source_invalid: "The underlying dataset could not be validated for export",
  source_unavailable: "Export data is not available for this view",
  invalid_request: "This export request is not valid for the current view",
  exports_disabled: "Exports are currently disabled",
  series_not_found: "The requested export data could not be found",
  result_not_found: "The requested export data could not be found",
  query_busy: "The export service is busy. Wait a moment and try again",
  service_busy: "The export service is busy. Wait a moment and try again",
  query_timeout: "Preparing the export timed out. Narrow the selection or try again shortly",
});

function formatExportHttpError(status: number, body: ParsedExportErrorBody): string {
  const mappedCode = body.code ? EXPORT_ERROR_CODE_COPY[body.code] ?? null : null;

  if (status === 401) {
    if (body.message) {
      return /\bsign\s*in\b|\blog\s*in\b/iu.test(body.message)
        ? body.message
        : `${body.message}. Sign in again to export`;
    }
    return "Your session has expired. Sign in again to export";
  }

  if (status === 403) {
    return body.message ?? "You do not have permission to export this dataset";
  }

  if (status === 409) {
    if (body.message) {
      return /\brefresh\b/iu.test(body.message)
        ? body.message
        : `${body.message}. Refresh the page and export again`;
    }
    return mappedCode ?? "This result or export link has changed. Refresh the page and export again";
  }

  if (status === 413) {
    return body.message ?? mappedCode ?? "This export is too large. Narrow the selection or filters and try again";
  }

  if (status === 422) {
    return body.message ?? mappedCode ?? "This export could not be generated for the current view";
  }

  if (status === 503) {
    return body.message ?? mappedCode ?? "The export service is temporarily unavailable. Try again shortly";
  }

  if (status === 504) {
    return body.message ?? mappedCode ?? "Preparing the export timed out. Narrow the selection or try again shortly";
  }

  if (status === 404) {
    return body.message ?? mappedCode ?? "The requested export could not be found";
  }

  return body.message ?? mappedCode ?? `Export request failed with HTTP ${status}`;
}

export function createExportDownloadClient(
  options: ExportDownloadClientOptions = {},
): ExportDownloadClient {
  const owner = options.document ?? document;
  const fetcher = options.fetcher ?? fetch;
  const announce = options.announcer ?? ((message: string, announcementOptions?: ExportAnnouncementOptions) => {
    announceVisualizationExport(message, owner, announcementOptions);
  });
  const createObjectURL = options.createObjectURL ?? ((blob: Blob) => URL.createObjectURL(blob));
  const revokeObjectURL = options.revokeObjectURL ?? ((url: string) => URL.revokeObjectURL(url));
  const scheduleRevoke = options.scheduleRevoke ?? ((callback: () => void) => {
    globalThis.setTimeout(callback, DEFAULT_OBJECT_URL_REVOKE_DELAY_MS);
  });
  let sequence = 0;
  let active: ActiveDownload | null = null;

  const isCurrent = (run: ActiveDownload): boolean => active?.id === run.id && !run.controller.signal.aborted;

  const clear = (run: ActiveDownload): void => {
    if (active?.id === run.id) active = null;
  };

  const failValidation = (error: unknown): never => {
    announce(`Export failed: ${exportFailureMessage(error, "Unknown download error")}.`, { politeness: "assertive", isError: true });
    throw error;
  };

  const begin = (filename: string, phase: "preparing" | "downloading" = "preparing"): ActiveDownload => {
    active?.controller.abort();
    const run = {
      id: ++sequence,
      controller: new AbortController(),
      filename,
    };
    active = run;
    announce(`${phase === "preparing" ? "Preparing" : "Downloading"} export: ${filename}.`);
    return run;
  };

  const deliver = (blob: Blob, run: ActiveDownload): ExportDownloadResult => {
    if (!isCurrent(run)) return "cancelled";
    if (blob.size === 0) throw new Error("The export response was empty");
    const href = createObjectURL(blob);
    let clicked = false;
    const anchor = owner.createElement("a");
    try {
      anchor.href = href;
      anchor.download = run.filename;
      anchor.rel = "noopener";
      anchor.hidden = true;
      owner.body.append(anchor);
      anchor.click();
      clicked = true;
    } finally {
      anchor.remove();
      if (clicked) {
        try {
          scheduleRevoke(() => revokeObjectURL(href));
        } catch {
          revokeObjectURL(href);
        }
      } else {
        revokeObjectURL(href);
      }
    }
    if (!isCurrent(run)) return "cancelled";
    announce(`Export complete: ${run.filename}.`);
    clear(run);
    return "downloaded";
  };

  const handleFailure = (error: unknown, run: ActiveDownload): ExportDownloadResult => {
    if (!isCurrent(run) || run.controller.signal.aborted) return "cancelled";
    announce(`Export failed: ${exportFailureMessage(error, "Unknown download error")}.`, { politeness: "assertive", isError: true });
    clear(run);
    throw error;
  };

  const download = async (request: ExportDownloadRequest): Promise<ExportDownloadResult> => {
    let filename: string;
    let target: URL;
    try {
      filename = safeFilename(request.filename);
      target = safeRequestUrl(request.url, owner);
    } catch (error) {
      return failValidation(error);
    }
    const run = begin(filename);
    try {
      const response = await fetcher(target, {
        credentials: "same-origin",
        signal: run.controller.signal,
      });
      if (!isCurrent(run)) return "cancelled";
      if (!response.ok) {
        const errorBody = await parseExportErrorBody(response);
        if (!isCurrent(run)) return "cancelled";
        throw new Error(formatExportHttpError(response.status, errorBody));
      }
      announce(`Downloading export: ${filename}.`);
      const blob = await response.blob();
      return deliver(blob, run);
    } catch (error) {
      return handleFailure(error, run);
    }
  };

  const downloadBlob = async (request: ExportBlobDownloadRequest): Promise<ExportDownloadResult> => {
    let filename: string;
    try {
      filename = safeFilename(request.filename);
      if (!(request.blob instanceof Blob)) throw new TypeError("Generated export must be a Blob");
    } catch (error) {
      return failValidation(error);
    }
    const run = begin(filename, "downloading");
    try {
      await Promise.resolve();
      return deliver(request.blob, run);
    } catch (error) {
      return handleFailure(error, run);
    }
  };

  const cancel = (): void => {
    const current = active;
    if (!current) return;
    current.controller.abort();
    active = null;
    sequence += 1;
    announce(`Export cancelled: ${current.filename}.`);
  };

  return Object.freeze({ download, downloadBlob, cancel });
}
