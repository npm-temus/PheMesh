import type { ExportContentScope } from "@/features/visualizations-next/export-metadata";
import type { DelimitedRow } from "@/features/visualizations-next/export/delimited";

export type FrozenExportRowSet = Readonly<{
  rows: readonly DelimitedRow[];
  rowPrefix: DelimitedRow;
}>;

/**
 * Own exactly one final DTO object per export row. The response serializer can
 * reuse both the frozen row array and its frozen scalar records without a
 * defensive reference/object copy.
 */
export function collectFrozenExportRowSet(
  releaseId: string,
  scope: ExportContentScope,
  collect: (add: (row: DelimitedRow) => void) => void,
): FrozenExportRowSet {
  const rows: DelimitedRow[] = [];
  collect((row) => rows.push(Object.freeze(row)));
  return Object.freeze({
    rows: Object.freeze(rows),
    rowPrefix: Object.freeze({ release_id: releaseId, export_scope: scope }),
  });
}
