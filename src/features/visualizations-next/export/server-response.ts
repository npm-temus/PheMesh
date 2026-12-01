import "server-only";
import { createHash } from "node:crypto";
import { PRIVATE_NO_STORE } from "@/lib/private-headers";
import type { ExportContentScope, ExportFormat, ExportMetadata, JsonValue } from "@/features/visualizations-next/export-metadata";
import {
  assertDelimitedColumns,
  quoteDelimitedCell,
  type DelimitedCell,
  type DelimitedRow,
} from "@/features/visualizations-next/export/delimited";
import {
  EXPORT_FILENAME_STEM_MAX_LENGTH,
  boundExportFilenameStem,
  exportFilenamePart,
} from "@/features/visualizations-next/export/filename";

// Server callers keep importing these from here; client code imports ./filename directly.
export { EXPORT_FILENAME_STEM_MAX_LENGTH, boundExportFilenameStem, exportFilenamePart };

export const MAX_EXPORT_STREAM_CHUNK_BYTES = 64 * 1024;
const ENCODE_BLOCK_CHARS = 48 * 1024;
const encoder = new TextEncoder();

export const SCIENTIFIC_EXPORT_METADATA_COLUMNS = Object.freeze([
  "release_id", "export_scope", "dataset_id", "release_kind", "snapshot_id", "genome_build",
] as const);

function compareCodePoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => compareCodePoints(left, right))
        .map(([key, item]) => [key, stableValue(item)]),
    );
  }
  return value;
}

export function stableJson(value: unknown): string {
  return JSON.stringify(stableValue(value));
}

function deterministicExportEtagWithResolvedJson(
  input: {
    schema: string;
    family: string;
    format: ExportFormat;
    scope: ExportContentScope;
    releaseId: string;
    normalizedState: Readonly<Record<string, JsonValue>>;
  },
  resolvedStateJson: string,
): string {
  // Keys in exact code-point order matching `stableJson(input)`.
  const identity =
    `{"family":${stableJson(input.family)}` +
    `,"format":${stableJson(input.format)}` +
    `,"normalizedState":${stableJson(input.normalizedState)}` +
    `,"releaseId":${stableJson(input.releaseId)}` +
    `,"resolvedState":${resolvedStateJson}` +
    `,"schema":${stableJson(input.schema)}` +
    `,"scope":${stableJson(input.scope)}}`;
  return `"export-${createHash("sha256").update(identity).digest("hex")}"`;
}

export function deterministicExportEtag(input: {
  schema: string;
  family: string;
  format: ExportFormat;
  scope: ExportContentScope;
  releaseId: string;
  normalizedState: Readonly<Record<string, JsonValue>>;
  resolvedState?: unknown;
}): string {
  const identity = stableJson(input);
  return `"export-${createHash("sha256").update(identity).digest("hex")}"`;
}

export function exportErrorResponse(
  code: "query_busy" | "query_timeout" | "source_invalid" | "invalid_request" | "release_mismatch" | "result_limit_exceeded" | "source_unavailable" | "cancelled" | "unknown_failure" | "exports_disabled" | "snapshot_required" | "snapshot_mismatch",
  status: number,
): Response {
  const headers: Record<string, string> = {
    ...PRIVATE_NO_STORE,
    "X-Content-Type-Options": "nosniff",
  };
  if (code === "cancelled") return new Response(null, { status, headers });
  if (code === "query_busy") headers["Retry-After"] = "5";
  return Response.json(
    { schemaVersion: "visualization-export-v1", status: "error", code,
      ...(code === "snapshot_required" || code === "snapshot_mismatch" ? { message: "This result or export link has changed. Refresh the page and export again." } : {}),
    },
    { status, headers },
  );
}

/** The 409 for an export link that names no page-time snapshot, or one the evidence just loaded no longer matches. */
export function snapshotConflict(expected: string | null | undefined, actual: string | null | undefined): Response | null {
  if (!expected) return exportErrorResponse("snapshot_required", 409);
  return expected === actual ? null : exportErrorResponse("snapshot_mismatch", 409);
}

function safeFilename(value: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(value) || value.includes("..")) {
    throw new TypeError("Export filename is unsafe");
  }
  const dot = value.lastIndexOf(".");
  if (dot > 0 && dot < value.length - 1) {
    const stem = value.slice(0, dot);
    const ext = value.slice(dot);
    if (ext.length <= 15 && stem.length > EXPORT_FILENAME_STEM_MAX_LENGTH) {
      const bounded = `${boundExportFilenameStem(stem)}${ext}`;
      if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/u.test(bounded) && !bounded.includes("..")) {
        return bounded;
      }
    }
  }
  if (value.length > 160) {
    throw new TypeError("Export filename is unsafe");
  }
  return value;
}

type TokenFactory = () => Generator<Uint8Array, void, void>;

function scalarCell(value: unknown): DelimitedCell {
  if (
    value !== null &&
    typeof value !== "string" &&
    typeof value !== "number" &&
    typeof value !== "boolean"
  ) {
    throw new TypeError("Export row values must be scalar");
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new TypeError("Export row numbers must be finite");
  }
  return value;
}

function reusableFrozenScalarRow(row: Readonly<object>): row is DelimitedRow {
  if (!Object.isFrozen(row)) return false;
  const prototype = Object.getPrototypeOf(row);
  if (prototype !== Object.prototype && prototype !== null) return false;
  if (Object.getOwnPropertySymbols(row).length > 0) return false;
  const record = row as Readonly<Record<string, unknown>>;
  for (const key in record) {
    if (Object.hasOwn(record, key)) scalarCell(record[key]);
  }
  return true;
}

function canonicalScalarRow(row: Readonly<object>): DelimitedRow {
  if (row === null || typeof row !== "object" || Array.isArray(row)) {
    throw new TypeError("Export rows must be scalar record objects");
  }
  if (reusableFrozenScalarRow(row)) return row;
  const owned = Object.create(null) as Record<string, DelimitedCell>;
  const record = row as Readonly<Record<string, unknown>>;
  for (const key in record) {
    if (Object.hasOwn(record, key)) owned[key] = scalarCell(record[key]);
  }
  return Object.freeze(owned);
}

function reusableFrozenRowArray(rows: readonly Readonly<object>[]): boolean {
  return Array.isArray(rows) &&
    Object.isFrozen(rows) &&
    Object.getPrototypeOf(rows) === Array.prototype &&
    Object.getOwnPropertySymbols(rows).length === 0;
}

export function canonicalScalarRows(rows: readonly Readonly<object>[]): readonly DelimitedRow[] {
  const canReuseOuter = reusableFrozenRowArray(rows);
  let owned: DelimitedRow[] | null = canReuseOuter ? null : new Array<DelimitedRow>(rows.length);
  for (let index = 0; index < rows.length; index += 1) {
    const source = rows[index];
    const canonical = canonicalScalarRow(source);
    if (owned !== null) {
      owned[index] = canonical;
    } else if (canonical !== source) {
      owned = new Array<DelimitedRow>(rows.length);
      for (let prior = 0; prior < index; prior += 1) {
        owned[prior] = rows[prior] as DelimitedRow;
      }
      owned[index] = canonical;
    }
  }
  if (owned !== null) return Object.freeze(owned);
  return rows as readonly DelimitedRow[];
}

function bufferTokens(
  createTokens: TokenFactory,
  byteLimit: number,
  signal?: AbortSignal,
): { chunks: (Uint8Array | undefined)[]; byteLength: number } | null {
  const chunks: (Uint8Array | undefined)[] = [];
  let current = new Uint8Array(MAX_EXPORT_STREAM_CHUNK_BYTES);
  let offset = 0;
  let total = 0;
  for (const token of createTokens()) {
    if (signal?.aborted) return null;
    total += token.byteLength;
    if (!Number.isSafeInteger(total) || total > byteLimit) return null;
    let tokenOffset = 0;
    while (tokenOffset < token.byteLength) {
      const space = current.byteLength - offset;
      const length = Math.min(space, token.byteLength - tokenOffset);
      current.set(token.subarray(tokenOffset, tokenOffset + length), offset);
      offset += length;
      tokenOffset += length;
      if (offset === current.byteLength) {
        chunks.push(current);
        current = new Uint8Array(MAX_EXPORT_STREAM_CHUNK_BYTES);
        offset = 0;
      }
    }
  }
  if (signal?.aborted) return null;
  if (offset > 0) {
    chunks.push(offset < current.byteLength ? current.slice(0, offset) : current);
  }
  return { chunks, byteLength: total };
}

function streamBufferedChunks(
  chunks: (Uint8Array | undefined)[],
  signal?: AbortSignal,
): ReadableStream<Uint8Array> {
  let cursor = 0;
  return new ReadableStream({
    pull(controller) {
      if (signal?.aborted) {
        chunks.length = 0;
        controller.error(new DOMException("Export stream cancelled", "AbortError"));
        return;
      }
      if (cursor >= chunks.length) {
        controller.close();
        return;
      }
      const chunk = chunks[cursor];
      chunks[cursor] = undefined;
      cursor += 1;
      if (chunk) controller.enqueue(chunk);
      if (cursor >= chunks.length) controller.close();
    },
    cancel() {
      chunks.length = 0;
    },
  }, { highWaterMark: 0 });
}

function delimitedTokens(
  columns: readonly string[],
  rows: readonly Readonly<object>[],
  delimiter: "," | "\t",
  rowPrefix: DelimitedRow,
): TokenFactory {
  const columnCount = columns.length;
  let headerLine = "";
  const hasPrefix = new Array<boolean>(columnCount);
  const prefixCells = new Array<string>(columnCount);
  for (let colIdx = 0; colIdx < columnCount; colIdx += 1) {
    const column = columns[colIdx];
    if (colIdx > 0) headerLine += delimiter;
    headerLine += quoteDelimitedCell(column, delimiter);
    const owned = Object.hasOwn(rowPrefix, column);
    hasPrefix[colIdx] = owned;
    prefixCells[colIdx] = owned ? quoteDelimitedCell(rowPrefix[column] ?? null, delimiter) : "";
  }
  headerLine += "\r\n";

  return function* createDelimitedTokens() {
    let block = headerLine;
    for (let index = 0; index < rows.length; index += 1) {
      const rowRecord = rows[index] as Readonly<Record<string, unknown>>;
      for (let colIdx = 0; colIdx < columnCount; colIdx += 1) {
        if (colIdx > 0) block += delimiter;
        if (hasPrefix[colIdx]) {
          block += prefixCells[colIdx];
        } else {
          const column = columns[colIdx];
          const value = Object.hasOwn(rowRecord, column) ? scalarCell(rowRecord[column] ?? null) : null;
          block += quoteDelimitedCell(value, delimiter);
        }
      }
      block += "\r\n";
      if (block.length >= ENCODE_BLOCK_CHARS) {
        yield encoder.encode(block);
        block = "";
      }
    }
    if (block.length > 0) {
      yield encoder.encode(block);
    }
  };
}

/**
 * Project every row onto the declared columns with the same precedence
 * `encodeDelimitedRecord` uses — prefix wins, then the row's own key, then
 * `null` — so a JSON export carries exactly the same cells as the CSV/TSV
 * export of the same request rather than whatever keys the source rows happen
 * to own.
 */
function jsonTokens(
  metadataJson: string,
  columns: readonly string[],
  rows: readonly Readonly<object>[],
  rowPrefix: DelimitedRow,
): TokenFactory {
  const sortedColumns = [...columns].sort(compareCodePoints);
  const serializedKeys = sortedColumns.map((column) => JSON.stringify(column));
  const hasPrefix = sortedColumns.map((column) => Object.hasOwn(rowPrefix, column));
  const prefixJson = sortedColumns.map((column, colIdx) => (
    hasPrefix[colIdx] ? JSON.stringify(rowPrefix[column] ?? null) : ""
  ));
  return function* createJsonTokens() {
    let block = `{"metadata":${metadataJson},"rows":[`;
    for (let index = 0; index < rows.length; index += 1) {
      const source = rows[index] as Readonly<Record<string, unknown>>;
      block += index === 0 ? "{" : ",{";
      for (let colIdx = 0; colIdx < sortedColumns.length; colIdx += 1) {
        if (colIdx > 0) block += ",";
        block += serializedKeys[colIdx];
        block += ":";
        if (hasPrefix[colIdx]) {
          block += prefixJson[colIdx];
        } else {
          const column = sortedColumns[colIdx];
          const value = Object.hasOwn(source, column) ? scalarCell(source[column] ?? null) : null;
          block += JSON.stringify(value);
        }
      }
      block += "}";
      if (block.length >= ENCODE_BLOCK_CHARS) {
        yield encoder.encode(block);
        block = "";
      }
    }
    block += "]}\n";
    yield encoder.encode(block);
  };
}

export function buildDataExportResponse(input: {
  format: "csv" | "tsv" | "json";
  filename: string;
  metadata: ExportMetadata;
  columns: readonly string[];
  rows: readonly Readonly<object>[];
  rowLimit: number;
  byteLimit: number;
  signal?: AbortSignal;
  /** Constant compact columns added while encoding, without duplicating every source row. */
  rowPrefix?: DelimitedRow;
}): Response {
  if (input.metadata.format !== input.format || input.metadata.content.rowCount !== input.rows.length) {
    return exportErrorResponse("invalid_request", 422);
  }
  if (input.rows.length > input.rowLimit) {
    return exportErrorResponse("result_limit_exceeded", 413);
  }
  let filename: string;
  let rows: readonly DelimitedRow[];
  let rowPrefix: DelimitedRow;
  let columns: readonly string[];
  try {
    filename = safeFilename(input.filename);
    columns = Object.freeze([...input.columns]);
    assertDelimitedColumns(columns);
    rows = canonicalScalarRows(input.rows);
    const provenance = input.metadata.visualization.provenance;
    rowPrefix = canonicalScalarRow({
      dataset_id: provenance?.datasetId ?? null,
      release_kind: provenance?.releaseKind ?? null,
      snapshot_id: provenance?.snapshotId ?? null,
      genome_build: provenance?.genomeBuild?.value ?? null,
      ...input.rowPrefix,
    });
  } catch {
    return exportErrorResponse("invalid_request", 400);
  }
  let createTokens: TokenFactory;
  let contentType: string;
  let metadataJson: string | undefined;
  if (input.format === "json") {
    metadataJson = stableJson(input.metadata);
    createTokens = jsonTokens(metadataJson, columns, rows, rowPrefix);
    contentType = "application/json; charset=utf-8";
  } else {
    createTokens = delimitedTokens(columns, rows, input.format === "csv" ? "," : "\t", rowPrefix);
    contentType = input.format === "csv"
      ? "text/csv; charset=utf-8"
      : "text/tab-separated-values; charset=utf-8";
  }
  let buffered: { chunks: (Uint8Array | undefined)[]; byteLength: number } | null;
  try {
    buffered = bufferTokens(createTokens, input.byteLimit, input.signal);
  } catch {
    return exportErrorResponse("invalid_request", 400);
  }
  if (buffered === null) {
    if (input.signal?.aborted) return exportErrorResponse("cancelled", 499);
    return exportErrorResponse("result_limit_exceeded", 413);
  }
  const etag = metadataJson !== undefined
    ? deterministicExportEtagWithResolvedJson({
        schema: input.metadata.schemaVersion,
        family: input.metadata.visualization.family,
        format: input.format,
        scope: input.metadata.content.scope,
        releaseId: input.metadata.releaseId,
        normalizedState: input.metadata.normalizedState,
      }, metadataJson)
    : deterministicExportEtag({
        schema: input.metadata.schemaVersion,
        family: input.metadata.visualization.family,
        format: input.format,
        scope: input.metadata.content.scope,
        releaseId: input.metadata.releaseId,
        normalizedState: input.metadata.normalizedState,
        resolvedState: input.metadata,
      });
  return new Response(streamBufferedChunks(buffered.chunks, input.signal), {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(buffered.byteLength),
      "Content-Disposition": `attachment; filename="${filename}"`,
      "X-Content-Type-Options": "nosniff",
      ETag: etag,
      ...PRIVATE_NO_STORE,
    },
  });
}
