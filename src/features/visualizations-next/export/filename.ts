/**
 * Export filename sanitizers. This module carries neither "server-only" nor
 * "use client", so the export routes (Content-Disposition) and the client (an
 * anchor's `download` attribute, which wins over that header) build their
 * names from one copy.
 */

export const EXPORT_FILENAME_STEM_MAX_LENGTH = 145;

export function exportFilenamePart(value: string): string {
  const normalized = value
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/gu, "-")
    .replace(/\.{2,}/gu, "-")
    .replace(/^[^A-Za-z0-9]+/u, "")
    .replace(/[-.]+$/gu, "");
  const bounded = normalized.slice(0, 80).replace(/[-.]+$/gu, "");
  return bounded || "export";
}

export function boundExportFilenameStem(stem: string): string {
  const normalized = stem
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/gu, "-")
    .replace(/\.{2,}/gu, "-")
    .replace(/^[^A-Za-z0-9]+/u, "")
    .replace(/[-.]+$/gu, "");
  if (!normalized) return "export";
  if (normalized.length <= EXPORT_FILENAME_STEM_MAX_LENGTH) return normalized;
  const head = normalized.slice(0, 80).replace(/[-.]+$/gu, "") || "export";
  const tailBudget = EXPORT_FILENAME_STEM_MAX_LENGTH - head.length - 1;
  if (tailBudget <= 0) return head.slice(0, EXPORT_FILENAME_STEM_MAX_LENGTH);
  const tail = normalized.slice(-tailBudget).replace(/^[-.]+/gu, "").replace(/[-.]+$/gu, "");
  return tail ? `${head}-${tail}` : head;
}

/**
 * Underscore-style segment for client-built downloads (candidate loci, top
 * hits, public QQ, full-series manifest). Not interchangeable with
 * exportFilenamePart: no NFKD, "_" rather than "-", and the caller picks the
 * length and the fallback.
 */
export function safeFilenameSegment(value: string, fallback: string, maxLength: number): string {
  const cleaned = value
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/\.{2,}/g, "_")
    .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");
  const bounded = cleaned.slice(0, maxLength).replace(/[^A-Za-z0-9]+$/g, "");
  return bounded || fallback;
}
