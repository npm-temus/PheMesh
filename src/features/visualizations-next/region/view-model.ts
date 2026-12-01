import {
  REGION_P_VALUE_FLOOR_Q,
  type RegionState,
  type RegionVariant,
} from "@/features/visualizations-next/region/contracts";
import {
  isBoundedRegionAnnotation,
  isBoundedRegionRsids,
  validateStrictRegionIdentity,
} from "@/features/visualizations-next/region/identity";
import { isAtPValueFloor } from "@/lib/pvalues";

function checkedNullable(value: number | null, field: string, bounds?: { min: number; max: number }): number | null {
  if (value === null) return null;
  if (!Number.isFinite(value) || (bounds && (value < bounds.min || value > bounds.max))) {
    throw new TypeError(`${field} must be null or a finite value in its validated range`);
  }
  return value;
}

function checkedAnnotation(value: string | null, field: string): string | null {
  if (value !== null && !isBoundedRegionAnnotation(value)) {
    throw new TypeError(`${field} exceeds its bounded text contract`);
  }
  return value;
}

/**
 * Throws unless the row is a plain variant of the requested window with every value
 * inside its validated range. PheWeb has exactly one row per (variant, series), so
 * `variant_id` IS the record identity and nothing else is checked for one.
 */
function checkRow(row: RegionVariant, state: RegionState): void {
  const identity = validateStrictRegionIdentity({
    variantId: row.variant_id,
    chrom: row.chrom,
    pos: row.pos,
    ref: row.ref,
    alt: row.alt,
  });
  if (
    identity === null || identity.chrom !== state.window.chrom ||
    identity.pos < state.window.start || identity.pos > state.window.end
  ) {
    throw new TypeError("Regional variant identity does not match the requested projection");
  }
  if (checkedNullable(row.pval, `${row.variant_id} p-value`, { min: 0, max: 1 }) === null) {
    throw new TypeError("Regional source cannot include a null p-value row");
  }
  checkedAnnotation(row.gene_name, `${row.variant_id} gene annotation`);
  if (row.rsids !== null && !isBoundedRegionRsids(row.rsids)) {
    throw new TypeError(`${row.variant_id} rsIDs exceed the bounded text contract`);
  }
  checkedAnnotation(row.consequence, `${row.variant_id} consequence annotation`);
  checkedNullable(row.beta, `${row.variant_id} beta`);
  checkedNullable(row.se, `${row.variant_id} standard error`);
  checkedNullable(row.af, `${row.variant_id} AF`, { min: 0, max: 1 });
  checkedNullable(row.maf, `${row.variant_id} MAF`, { min: 0, max: 0.5 });
}

/** Validate the exact export population without allocating geometry or a second row model. */
export function validateRegionalSourceRows(
  sourceRows: readonly RegionVariant[],
  state: RegionState,
): void {
  const seen = new Set<string>();
  for (const row of sourceRows) {
    checkRow(row, state);
    const recordId = row.variant_id;
    if (seen.has(recordId)) throw new TypeError("Regional source contains a duplicate association-record identity");
    seen.add(recordId);
  }
}

function textOrder(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function compareRegionalSourceRows(
  left: RegionVariant,
  right: RegionVariant,
  sort: RegionState["sort"],
): number {
  const identity = left.pos - right.pos || textOrder(left.ref, right.ref) || textOrder(left.alt, right.alt);
  const recordIdentity = textOrder(left.variant_id, right.variant_id);
  if (sort === "position") return identity || recordIdentity;
  return (left.pval ?? Number.POSITIVE_INFINITY) - (right.pval ?? Number.POSITIVE_INFINITY) || identity || recordIdentity;
}

export function regionalPValueAtFloor(pValue: number | null): boolean {
  return pValue !== null && isAtPValueFloor(pValue, undefined, REGION_P_VALUE_FLOOR_Q);
}
