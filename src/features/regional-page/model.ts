import { locusLabel } from "@/features/phenotype-page/locus";
import {
  ROW_AF,
  ROW_ALT,
  ROW_BETA,
  ROW_GENE,
  ROW_P,
  ROW_POS,
  ROW_REF,
  ROW_RSID,
  ROW_SE,
  keyOfRow,
  rowKey,
  type RegionRow,
} from "@/features/regional-page/contracts";
import {
  assertDelimitedColumns,
  formatDelimitedRecord,
  type DelimitedCell,
} from "@/features/visualizations-next/export/delimited";
import { isGenomeWideSignificant } from "@/lib/constants";
import { isPValueUnderflow } from "@/lib/pvalues";

/**
 * The strongest association of a window: the smallest p-value. Where p-values tie
 * -- p = 0 is common at a strong locus, and several variants sit at the floor --
 * the larger |β / SE| wins, since that is the stronger test statistic the floor
 * hides; a final tie goes to the lower position, so the choice is deterministic.
 * -1 for no rows.
 *
 * This is the variant LocusZoom's `best` reference picks (the smallest p), with
 * the tie broken rather than left to row order.
 */
export function leadIndex(rows: readonly RegionRow[]): number {
  let best = -1;
  for (let i = 0; i < rows.length; i += 1) {
    if (best === -1) {
      best = i;
      continue;
    }
    const a = rows[i];
    const b = rows[best];
    if (a[ROW_P] !== b[ROW_P]) {
      if (a[ROW_P] < b[ROW_P]) best = i;
      continue;
    }
    const za = zScore(a);
    const zb = zScore(b);
    if (za > zb || (za === zb && a[ROW_POS] < b[ROW_POS])) best = i;
  }
  return best;
}

function zScore(row: RegionRow): number {
  const beta = row[ROW_BETA];
  const se = row[ROW_SE];
  return beta !== null && se !== null && se > 0 ? Math.abs(beta / se) : 0;
}

/**
 * The within-window key of an app variant id (`11:5226943:C:T` -> `5226943:C:T`),
 * or null when the id is not for this chromosome or is not a plain variant.
 */
export function rowKeyOfVariantId(variantId: string | null, chrom: string): string | null {
  if (variantId === null) return null;
  const match = /^([0-9XYM]+T?):(\d+):([ACGTN.\-]*):([ACGTN.*\-]*|<[A-Z0-9][A-Z0-9._:-]*>)$/.exec(variantId);
  if (!match || match[1] !== chrom) return null;
  return rowKey(Number(match[2]), match[3], match[4]);
}

/** `11:5,226,943 C/T`: how a row names itself in the table, the selected card and the tooltip. */
export function labelOfRow(chrom: string, row: RegionRow): string {
  return locusLabel({ chrom, pos: row[ROW_POS], ref: row[ROW_REF], alt: row[ROW_ALT] });
}

export function indexOfKey(rows: readonly RegionRow[], key: string | null): number {
  if (key === null) return -1;
  const firstColon = key.indexOf(":");
  const secondColon = firstColon >= 0 ? key.indexOf(":", firstColon + 1) : -1;
  if (firstColon > 0 && secondColon > firstColon) {
    const pos = Number(key.slice(0, firstColon));
    const ref = key.slice(firstColon + 1, secondColon);
    const alt = key.slice(secondColon + 1);
    if (Number.isFinite(pos)) {
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        if (row[ROW_POS] === pos && row[ROW_REF] === ref && row[ROW_ALT] === alt) return i;
      }
      return -1;
    }
  }
  return rows.findIndex((row) => keyOfRow(row) === key);
}

export type TableOrder = "p" | "position";
export type TableSortColumn = "p" | "position" | "beta" | "af" | "r2";
export type SortDirection = "asc" | "desc";
export type TableSort = Readonly<{ column: TableSortColumn; direction: SortDirection }>;

export type RegionTableFilter = Readonly<{
  query: string;
  sigOnly: boolean;
}>;

/** Default direction when first clicking a column header in the regional variants table. */
export function defaultSortDirection(column: TableSortColumn): SortDirection {
  return column === "p" || column === "position" ? "asc" : "desc";
}

function compareByStrength(rows: readonly RegionRow[], a: number, b: number): number {
  return (
    rows[a][ROW_P] - rows[b][ROW_P] ||
    zScore(rows[b]) - zScore(rows[a]) ||
    rows[a][ROW_POS] - rows[b][ROW_POS] ||
    a - b
  );
}

/** Row indices in table order: strongest first, or along the chromosome. A p-value tie keeps position order. */
export function orderedIndices(rows: readonly RegionRow[], order: TableOrder): number[] {
  const indices = rows.map((_, index) => index);
  if (order === "position") return indices.sort((a, b) => rows[a][ROW_POS] - rows[b][ROW_POS] || a - b);
  return indices.sort((a, b) => compareByStrength(rows, a, b));
}

/** Count of genome-wide significant variants (p ≤ 5×10⁻⁸) in the loaded window. */
export function countSignificant(rows: readonly RegionRow[]): number {
  let count = 0;
  for (let i = 0; i < rows.length; i += 1) {
    if (isGenomeWideSignificant(rows[i][ROW_P])) count += 1;
  }
  return count;
}

/** A floored p with a reported β but a zero or missing SE: the SE underflowed along with the p-value. */
export function isUnderflowedSe(row: RegionRow): boolean {
  return isPValueUnderflow(row[ROW_P]) && row[ROW_BETA] !== null && (row[ROW_SE] === 0 || row[ROW_SE] === null);
}

function rowMatchesToken(chromLower: string, row: RegionRow, rawToken: string, coordToken: string): boolean {
  const rsid = row[ROW_RSID];
  if (rsid !== null && rsid.toLowerCase().includes(rawToken)) return true;
  const gene = row[ROW_GENE];
  if (gene !== null && gene.toLowerCase().includes(rawToken)) return true;

  if (coordToken !== "") {
    const posStr = String(row[ROW_POS]);
    if (posStr.includes(coordToken)) return true;
    const chromPos = `${chromLower}:${posStr}`;
    if (chromPos.includes(coordToken)) return true;
    const variantId = `${chromPos}:${row[ROW_REF].toLowerCase()}:${row[ROW_ALT].toLowerCase()}`;
    if (variantId.includes(coordToken)) return true;
  }

  const alleles = `${row[ROW_REF].toLowerCase()}/${row[ROW_ALT].toLowerCase()}`;
  return alleles.includes(rawToken);
}

/**
 * Filter variant rows by optional significance threshold and free-text query
 * (matching rsID, nearest gene, position, `chrom:pos`, alleles, or `variantId`).
 */
export function filterRegionIndices(
  rows: readonly RegionRow[],
  chrom: string,
  filter: RegionTableFilter,
): number[] {
  const trimmed = filter.query.trim().toLowerCase();
  const tokens = trimmed === "" ? [] : trimmed.split(/\s+/);
  /* Each word as a coordinate, without thousands separators or a `chr` prefix (`chr6:31,338,643` ->
     `6:31338643`): worked out once per word, not once per row. */
  const coordTokens = tokens.map((token) => token.replace(/,/g, "").replace(/^chr(?=[0-9xym])/i, ""));
  const chromLower = chrom.toLowerCase();
  const kept: number[] = [];

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (filter.sigOnly && !isGenomeWideSignificant(row[ROW_P])) continue;
    if (tokens.length > 0) {
      let matched = true;
      for (let t = 0; t < tokens.length; t += 1) {
        if (!rowMatchesToken(chromLower, row, tokens[t], coordTokens[t])) {
          matched = false;
          break;
        }
      }
      if (!matched) continue;
    }
    kept.push(i);
  }
  return kept;
}

function finiteNumber(value: number | null | undefined): number | null {
  return value !== null && value !== undefined && Number.isFinite(value) ? value : null;
}

function compareNullableNumbers(a: number | null, b: number | null, direction: SortDirection): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return direction === "desc" ? b - a : a - b;
}

/**
 * Filter and sort row indices by any supported column (`p`, `position`, `beta` by |β|, `af`, `r2`).
 * Missing values (`null`, `undefined`, non-finite) always sort last regardless of sort direction.
 */
export function filterAndSortRegionIndices(
  rows: readonly RegionRow[],
  chrom: string,
  filter: RegionTableFilter,
  sort: TableSort,
  ld: ReadonlyMap<string, number> | null,
  referenceKey: string | null,
): number[] {
  const indices = filterRegionIndices(rows, chrom, filter);
  const { column, direction } = sort;

  if (column === "position") {
    return direction === "asc"
      ? indices.sort((a, b) => rows[a][ROW_POS] - rows[b][ROW_POS] || a - b)
      : indices.sort((a, b) => rows[b][ROW_POS] - rows[a][ROW_POS] || a - b);
  }

  if (column === "p") {
    return direction === "asc"
      ? indices.sort((a, b) => compareByStrength(rows, a, b))
      : indices.sort(
          (a, b) =>
            rows[b][ROW_P] - rows[a][ROW_P] ||
            zScore(rows[a]) - zScore(rows[b]) ||
            rows[a][ROW_POS] - rows[b][ROW_POS] ||
            a - b,
        );
  }

  if (column === "beta") {
    return indices.sort((a, b) => {
      const va = finiteNumber(rows[a][ROW_BETA]);
      const vb = finiteNumber(rows[b][ROW_BETA]);
      return (
        compareNullableNumbers(va === null ? null : Math.abs(va), vb === null ? null : Math.abs(vb), direction) ||
        compareByStrength(rows, a, b)
      );
    });
  }

  if (column === "af") {
    return indices.sort((a, b) => {
      const va = finiteNumber(rows[a][ROW_AF]);
      const vb = finiteNumber(rows[b][ROW_AF]);
      return compareNullableNumbers(va, vb, direction) || compareByStrength(rows, a, b);
    });
  }

  // column === "r2": precompute once per kept row so comparator stays O(1) without map lookups.
  const r2Values = new Float64Array(rows.length);
  r2Values.fill(Number.NaN);
  for (let i = 0; i < indices.length; i += 1) {
    const idx = indices[i];
    const key = keyOfRow(rows[idx]);
    const raw = key === referenceKey ? 1 : ld?.get(key);
    const val = finiteNumber(raw);
    if (val !== null) r2Values[idx] = val;
  }

  return indices.sort((a, b) => {
    const va = Number.isNaN(r2Values[a]) ? null : r2Values[a];
    const vb = Number.isNaN(r2Values[b]) ? null : r2Values[b];
    return compareNullableNumbers(va, vb, direction) || compareByStrength(rows, a, b);
  });
}

const REGION_CSV_COLUMNS = [
  "chrom",
  "pos",
  "ref",
  "alt",
  "rsid",
  "nearest_gene",
  "pval",
  "beta",
  "se",
  "af",
  "r2",
] as const;

/**
 * Serialize the supplied row indices into RFC-4180 CSV with formula-injection
 * protection on string columns while keeping numeric columns unquoted.
 */
export function buildRegionTableCsv(
  rows: readonly RegionRow[],
  indices: readonly number[],
  context: Readonly<{
    chrom: string;
    ld: ReadonlyMap<string, number> | null;
    ldActive: boolean;
    referenceKey: string | null;
  }>,
): string {
  assertDelimitedColumns(REGION_CSV_COLUMNS);
  const parts: string[] = [formatDelimitedRecord(REGION_CSV_COLUMNS, null, ",")];
  for (let i = 0; i < indices.length; i += 1) {
    const row = rows[indices[i]];
    const key = keyOfRow(row);
    const rawR2 = context.ldActive ? (key === context.referenceKey ? 1 : context.ld?.get(key)) : null;
    const record: Record<(typeof REGION_CSV_COLUMNS)[number], DelimitedCell> = {
      chrom: context.chrom,
      pos: finiteNumber(row[ROW_POS]),
      ref: row[ROW_REF],
      alt: row[ROW_ALT],
      rsid: row[ROW_RSID],
      nearest_gene: row[ROW_GENE],
      pval: finiteNumber(row[ROW_P]),
      beta: finiteNumber(row[ROW_BETA]),
      se: finiteNumber(row[ROW_SE]),
      af: finiteNumber(row[ROW_AF]),
      r2: finiteNumber(rawR2),
    };
    parts.push(formatDelimitedRecord(REGION_CSV_COLUMNS, record, ","));
  }
  return parts.join("");
}

export const PAGE_SIZES = [10, 25, 50, 100] as const;
export type PageSize = (typeof PAGE_SIZES)[number];

export function pageOf<T>(items: readonly T[], page: number, size: number): { rows: T[]; page: number; pages: number; start: number } {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(pages, Math.max(1, Math.trunc(page) || 1));
  const start = (current - 1) * size;
  return { rows: items.slice(start, start + size), page: current, pages, start };
}
