import type { QqTableRow } from "@/features/visualizations-next/phenotype/qq/contracts";
import { MATERIAL_EXCESS_Q } from "@/features/visualizations-next/phenotype/qq/qq-series";

/**
 * Which rows the table shows, and in what order.
 *
 * Pure and outside React on purpose: the WORKSPACE calls this once and feeds
 * the same array to both the table and the page arithmetic that keeps the
 * table's page in step with the chart selection. A table that derived its own
 * rows would page to a row index computed against a different list.
 *
 * `components/exact-data-table.tsx` is untouched -- it is shared by eight
 * workspaces, and filtering and sorting are QQ questions.
 */
export type QqRowFilter = "all" | "material";
export type QqRowSort = "rank" | "excess" | "deviation";

export const QQ_ROW_SORT_LABEL: Record<QqRowSort, string> = {
  rank: "Rank (artifact order)",
  excess: "Excess over band (largest first)",
  deviation: "Deviation magnitude (largest first)",
};

export function deriveQqRows(
  rows: readonly QqTableRow[],
  options: { seriesId: string; filter: QqRowFilter; sort: QqRowSort },
): readonly QqTableRow[] {
  const selected = rows.filter((row) => row.seriesId === options.seriesId);
  const filtered = options.filter === "material"
    ? selected.filter((row) => Math.abs(row.bandExcess) >= MATERIAL_EXCESS_Q)
    : selected;

  /* A TOTAL order in every mode: ties break on rank ascending and then on id,
     so a re-sort is stable and the row a selection points at is always on a
     determinate page. */
  const byIdentity = (left: QqTableRow, right: QqTableRow) =>
    left.rank - right.rank || left.id.localeCompare(right.id);
  const compare: Record<QqRowSort, (left: QqTableRow, right: QqTableRow) => number> = {
    rank: byIdentity,
    excess: (left, right) => right.bandExcess - left.bandExcess || byIdentity(left, right),
    deviation: (left, right) =>
      Math.abs(right.observedQ - right.expectedQ) - Math.abs(left.observedQ - left.expectedQ) ||
      byIdentity(left, right),
  };
  return [...filtered].sort(compare[options.sort]);
}
