import { ROW_P, ROW_POS, keyOfRow, type CatalogEntry, type RegionRow } from "@/features/regional-page/contracts";
import { logP } from "@/features/regional-page/geometry";

/**
 * LocusZoom's "Label catalog traits" display option, which the old PheWeb page
 * offered on its association panel: label a variant with the trait of its GWAS
 * Catalog claim when (1) it has one that is genome-wide significant (the catalog
 * layer already carries only those) and (2) it is in LD with the reference variant,
 * r² above 0.4. The second condition is what keeps the labels to the variants that
 * plausibly share the lead's signal, instead of every catalogued variant in the
 * window. The reference itself counts as r² 1, as LocusZoom marks it.
 */
export const CATALOG_LABEL_R2 = 0.4;
const MAX_TRAIT_CHARACTERS = 30;

export type CatalogLabelTarget = Readonly<{
  /** The row labelled: the strongest at the catalog's position. */
  index: number;
  pos: number;
  /** The catalog's best trait there, shortened to fit a label. */
  text: string;
  /** -log10(p) of the row, which is where its dot is. */
  q: number;
}>;

export function shortTrait(trait: string): string {
  return trait.length <= MAX_TRAIT_CHARACTERS ? trait : `${trait.slice(0, MAX_TRAIT_CHARACTERS - 1).trimEnd()}…`;
}

/**
 * The variants that qualify, strongest first, which is the order the placement
 * gives out room in: where two labels would collide, the stronger keeps its place.
 * Without LD there is no r² to test and so no label: LocusZoom's filter fails on
 * a missing value the same way.
 */
export function catalogLabelTargets(
  rows: readonly RegionRow[],
  ld: ReadonlyMap<string, number> | null,
  referenceKey: string | null,
  catalog: readonly CatalogEntry[],
): CatalogLabelTarget[] {
  if (ld === null) return [];
  const strongestAt = new Map<number, number>();
  for (let i = 0; i < rows.length; i += 1) {
    const at = strongestAt.get(rows[i][ROW_POS]);
    if (at === undefined || rows[i][ROW_P] < rows[at][ROW_P]) strongestAt.set(rows[i][ROW_POS], i);
  }
  const targets: CatalogLabelTarget[] = [];
  for (const entry of catalog) {
    const index = strongestAt.get(entry.pos);
    if (index === undefined) continue;
    const key = keyOfRow(rows[index]);
    const r2 = key === referenceKey ? 1 : ld.get(key);
    const q = logP(rows[index][ROW_P]);
    if (r2 === undefined || r2 <= CATALOG_LABEL_R2 || q === null) continue;
    targets.push({ index, pos: entry.pos, text: shortTrait(entry.trait), q });
  }
  return targets.sort((a, b) => b.q - a.q || a.pos - b.pos);
}
