import { describe, expect, it } from "vitest";
import type { ExportMetadata } from "@/features/visualizations-next/export-metadata";
import {
  EXPORT_FILENAME_STEM_MAX_LENGTH,
  boundExportFilenameStem,
  buildDataExportResponse,
  canonicalScalarRows,
  deterministicExportEtag,
  exportErrorResponse,
  exportFilenamePart,
} from "@/features/visualizations-next/export/server-response";
import { encodeDelimitedRecord } from "@/features/visualizations-next/export/delimited";

const COLUMNS = Object.freeze(["release_id", "export_scope", "variant_id", "pval", "gene_name"]);

const ROWS = Object.freeze([
  Object.freeze({ variant_id: "1:1:A:G", pval: 0.5, gene_name: "AAA" }),
  // Second row omits `gene_name` entirely: the declared contract still owes a cell.
  Object.freeze({ variant_id: "1:2:C:T", pval: 0.25 }),
]);

const ROW_PREFIX = Object.freeze({ release_id: "r1", export_scope: "exact_eligible_rows" as const });

function metadataFor(format: "csv" | "json"): ExportMetadata {
  return {
    schemaVersion: "visualization-export-v1",
    format,
    releaseId: "r1",
    normalizedState: { trait: "T1" },
    visualization: { family: "regional" },
    content: { scope: "exact_eligible_rows", rowCount: ROWS.length },
  } as unknown as ExportMetadata;
}

function exportResponse(format: "csv" | "json"): Response {
  return buildDataExportResponse({
    format,
    filename: `fixture.${format}`,
    metadata: metadataFor(format),
    columns: COLUMNS,
    rows: ROWS,
    rowPrefix: ROW_PREFIX,
    rowLimit: 100,
    byteLimit: 1024 * 1024,
  });
}

describe("buildDataExportResponse JSON column contract", () => {
  it("emits every declared column, using null for keys the row does not own", async () => {
    const response = exportResponse("json");
    expect(response.status).toBe(200);
    const body = JSON.parse(await response.text()) as { rows: Record<string, unknown>[] };
    expect(body.rows).toHaveLength(2);
    for (const row of body.rows) {
      expect(Object.keys(row).sort()).toEqual([...COLUMNS].sort());
    }
    expect(body.rows[1].gene_name).toBeNull();
    expect(body.rows[0].release_id).toBe("r1");
    expect(body.rows[0].export_scope).toBe("exact_eligible_rows");
  });

  it("agrees cell for cell with the CSV export of the same request", async () => {
    const [jsonText, csvText] = await Promise.all([
      exportResponse("json").text(),
      exportResponse("csv").text(),
    ]);
    const jsonRows = (JSON.parse(jsonText) as { rows: Record<string, unknown>[] }).rows;
    const [header, ...records] = csvText.trimEnd().split("\r\n");
    expect(header.split(",")).toEqual([...COLUMNS]);
    const csvRows = records.map((record) =>
      Object.fromEntries(record.split(",").map((cell, index) => [COLUMNS[index], cell])),
    );
    expect(jsonRows.map((row) =>
      Object.fromEntries(COLUMNS.map((column) => [column, row[column] === null ? "" : String(row[column])])),
    )).toEqual(csvRows);
  });

  it("rejects a JSON export whose declared columns are not unique fixed text", () => {
    const response = buildDataExportResponse({
      format: "json",
      filename: "fixture.json",
      metadata: metadataFor("json"),
      columns: ["variant_id", "variant_id"],
      rows: ROWS,
      rowPrefix: ROW_PREFIX,
      rowLimit: 100,
      byteLimit: 1024 * 1024,
    });
    expect(response.status).toBe(400);
  });

  it("reports exact Content-Length, enforces byteLimit, and honours AbortSignal", async () => {
    const csvResponse = exportResponse("csv");
    const csvBody = await csvResponse.text();
    expect(Number(csvResponse.headers.get("Content-Length"))).toBe(new TextEncoder().encode(csvBody).byteLength);

    const jsonResponse = exportResponse("json");
    const jsonBody = await jsonResponse.text();
    expect(Number(jsonResponse.headers.get("Content-Length"))).toBe(new TextEncoder().encode(jsonBody).byteLength);

    const tooLarge = buildDataExportResponse({
      format: "json",
      filename: "fixture.json",
      metadata: metadataFor("json"),
      columns: COLUMNS,
      rows: ROWS,
      rowPrefix: ROW_PREFIX,
      rowLimit: 100,
      byteLimit: 32,
    });
    expect(tooLarge.status).toBe(413);

    const controller = new AbortController();
    controller.abort();
    const cancelled = buildDataExportResponse({
      format: "csv",
      filename: "fixture.csv",
      metadata: metadataFor("csv"),
      columns: COLUMNS,
      rows: ROWS,
      rowPrefix: ROW_PREFIX,
      rowLimit: 100,
      byteLimit: 1024 * 1024,
      signal: controller.signal,
    });
    expect(cancelled.status).toBe(499);
  });

  it("reuses frozen scalar rows without copying", () => {
    expect(canonicalScalarRows(ROWS)).toBe(ROWS);
  });

  it("produces the exact deterministic ETag on JSON exports without double-serializing metadata", () => {
    const metadata = metadataFor("json");
    const response = buildDataExportResponse({
      format: "json",
      filename: "fixture.json",
      metadata,
      columns: COLUMNS,
      rows: ROWS,
      rowPrefix: ROW_PREFIX,
      rowLimit: 100,
      byteLimit: 1024 * 1024,
    });
    const expectedEtag = deterministicExportEtag({
      schema: metadata.schemaVersion,
      family: metadata.visualization.family,
      format: "json",
      scope: metadata.content.scope,
      releaseId: metadata.releaseId,
      normalizedState: metadata.normalizedState,
      resolvedState: metadata,
    });
    expect(response.headers.get("ETag")).toBe(expectedEtag);
  });

  it("matches encodeDelimitedRecord byte-for-byte across multi-block (>64 KB) CSV, TSV, and JSON exports", async () => {
    const specialRows = Array.from({ length: 1_500 }, (_, i) =>
      Object.freeze({
        variant_id: `1:${1000 + i}:A:G`,
        pval: i % 5 === 0 ? -0.25 : 1e-8,
        gene_name:
          i % 7 === 0 ? "=SUM(A1:A2)"
          : i % 7 === 1 ? " -1"
          : i % 7 === 2 ? "\uFEFF+2"
          : i % 7 === 3 ? "\tleadtab"
          : i % 7 === 4 ? 'GENE,"A"\nB'
          : i % 7 === 5 ? "GENE\tTAB"
          : null,
      }),
    );

    for (const format of ["csv", "tsv"] as const) {
      const delimiter = format === "tsv" ? "\t" : ",";
      const metadata = {
        ...metadataFor("csv"),
        format,
        content: { scope: "exact_eligible_rows", rowCount: specialRows.length },
      } as unknown as ExportMetadata;
      const response = buildDataExportResponse({
        format,
        filename: `big.${format}`,
        metadata,
        columns: COLUMNS,
        rows: specialRows,
        rowPrefix: ROW_PREFIX,
        rowLimit: 5_000,
        byteLimit: 2 * 1024 * 1024,
      });
      expect(response.status).toBe(200);
      const actualBytes = new Uint8Array(await response.arrayBuffer());
      expect(actualBytes.byteLength).toBeGreaterThan(64 * 1024);
      expect(Number(response.headers.get("Content-Length"))).toBe(actualBytes.byteLength);

      const expectedChunks: Uint8Array[] = [encodeDelimitedRecord(COLUMNS, null, delimiter, ROW_PREFIX)];
      for (const row of specialRows) {
        expectedChunks.push(encodeDelimitedRecord(COLUMNS, row, delimiter, ROW_PREFIX));
      }
      const expectedTotal = expectedChunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
      const expectedBytes = new Uint8Array(expectedTotal);
      let offset = 0;
      for (const chunk of expectedChunks) {
        expectedBytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      expect(Buffer.from(actualBytes).equals(Buffer.from(expectedBytes))).toBe(true);
    }

    const jsonMeta = {
      ...metadataFor("json"),
      content: { scope: "exact_eligible_rows", rowCount: specialRows.length },
    } as unknown as ExportMetadata;
    const jsonResponse = buildDataExportResponse({
      format: "json",
      filename: "big.json",
      metadata: jsonMeta,
      columns: COLUMNS,
      rows: specialRows,
      rowPrefix: ROW_PREFIX,
      rowLimit: 5_000,
      byteLimit: 2 * 1024 * 1024,
    });
    expect(jsonResponse.status).toBe(200);
    const jsonBytes = new Uint8Array(await jsonResponse.arrayBuffer());
    expect(jsonBytes.byteLength).toBeGreaterThan(64 * 1024);
    expect(Number(jsonResponse.headers.get("Content-Length"))).toBe(jsonBytes.byteLength);
    const parsed = JSON.parse(new TextDecoder().decode(jsonBytes)) as { rows: Record<string, unknown>[] };
    expect(parsed.rows).toHaveLength(specialRows.length);
    expect(parsed.rows[0].pval).toBe(-0.25);
    expect(parsed.rows[0].gene_name).toBe("=SUM(A1:A2)");
    expect(parsed.rows[6].gene_name).toBeNull();

    // Byte limit slightly below payload triggers 413 cleanly across block boundaries.
    const limited = buildDataExportResponse({
      format: "csv",
      filename: "big.csv",
      metadata: {
        ...metadataFor("csv"),
        content: { scope: "exact_eligible_rows", rowCount: specialRows.length },
      } as unknown as ExportMetadata,
      columns: COLUMNS,
      rows: specialRows,
      rowPrefix: ROW_PREFIX,
      rowLimit: 5_000,
      byteLimit: 50_000,
    });
    expect(limited.status).toBe(413);
  });
});

describe("export filename hardening and stem budgeting", () => {
  it("collapses dot runs, strips leading non-alphanumerics, and falls back to export", () => {
    expect(exportFilenamePart("..foo..bar")).toBe("foo-bar");
    expect(exportFilenamePart(".hidden")).toBe("hidden");
    expect(exportFilenamePart("___lead")).toBe("lead");
    expect(exportFilenamePart("a...b.")).toBe("a-b");
    expect(exportFilenamePart("...")).toBe("export");
    expect(exportFilenamePart("")).toBe("export");
    expect(exportFilenamePart("___")).toBe("export");
  });

  it("caps long stems at 145 chars while preserving distinguishing suffixes", () => {
    const longStem = `${"trait".repeat(30)}-${"ancestry".repeat(20)}-filtered-all-all-displayed_subset`;
    const bounded = boundExportFilenameStem(longStem);
    expect(bounded.length).toBeLessThanOrEqual(EXPORT_FILENAME_STEM_MAX_LENGTH);
    expect(bounded.endsWith("-displayed_subset")).toBe(true);
    expect(bounded).not.toContain("..");

    const response = buildDataExportResponse({
      format: "csv",
      filename: `${longStem}.csv`,
      metadata: metadataFor("csv"),
      columns: COLUMNS,
      rows: ROWS,
      rowPrefix: ROW_PREFIX,
      rowLimit: 100,
      byteLimit: 1024 * 1024,
    });
    expect(response.status).toBe(200);
    const disposition = response.headers.get("Content-Disposition") ?? "";
    const match = /filename="([^"]+)"/.exec(disposition);
    expect(match).not.toBeNull();
    expect(match![1].length).toBeLessThanOrEqual(160);
    expect(match![1].endsWith("-displayed_subset.csv")).toBe(true);
  });

  it.each(["../evil.csv", ".hidden.csv", "a..b.csv", "bad name.csv"])("rejects unsafe filename %j", (filename) => {
    const response = buildDataExportResponse({
      format: "csv",
      filename,
      metadata: metadataFor("csv"),
      columns: COLUMNS,
      rows: ROWS,
      rowPrefix: ROW_PREFIX,
      rowLimit: 100,
      byteLimit: 1024 * 1024,
    });
    expect(response.status).toBe(400);
  });
});

describe("export error, auth, and download security headers", () => {
  it("sets PRIVATE_NO_STORE and X-Content-Type-Options: nosniff on error and cancellation responses", () => {
    for (const response of [
      exportErrorResponse("invalid_request", 400),
      exportErrorResponse("query_busy", 503),
      exportErrorResponse("cancelled", 499),
    ]) {
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(response.headers.get("Vary")).toBe("Cookie");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    }
    expect(exportErrorResponse("query_busy", 503).headers.get("Retry-After")).toBe("5");
  });

  it("sets PRIVATE_NO_STORE, Vary: Cookie, and X-Content-Type-Options: nosniff on successful data export responses", () => {
    for (const response of [exportResponse("csv"), exportResponse("json")]) {
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(response.headers.get("Vary")).toBe("Cookie");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    }
  });
});
