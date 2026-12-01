import type { SearchParamRecord } from "@/features/visualizations-next/contracts";
import type { GeneLocusAssociationRow, GeneLocusState } from "@/features/visualizations-next/gene-locus/contracts";
import { buildPhewasFocusHref } from "@/features/visualizations-next/phewas/state";
import { buildVisualizationHref, canonicalizeVisualizationSearchParams } from "@/features/visualizations-next/url-state";
import { isAncestrySlug } from "@/lib/ancestry";
import { canonicalVariantId, parseDecodedVariantId } from "@/lib/variants";

export const GENE_LOCUS_SEARCH_PARAMS = ["trait", "ancestry", "focus"] as const;
const MAX_FOCUS_VARIANT_LENGTH = 2048;

function safeText(value: string | null, maximumLength = 512): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= maximumLength && !/[\u0000-\u001f\u007f]/.test(trimmed)
    ? trimmed
    : null;
}

function canonicalFocus(value: string | null): string | null {
  const valid = safeText(value, MAX_FOCUS_VARIANT_LENGTH);
  if (!valid) return null;
  const parsed = parseDecodedVariantId(valid);
  return parsed ? canonicalVariantId(parsed) : null;
}

export function parseGeneLocusState(input: SearchParamRecord | URLSearchParams): GeneLocusState {
  const canonical = canonicalizeVisualizationSearchParams(input, GENE_LOCUS_SEARCH_PARAMS);
  const trait = safeText(canonical.get("trait"));
  const ancestry = safeText(canonical.get("ancestry"));
  return Object.freeze({
    trait,
    ancestry: ancestry && isAncestrySlug(ancestry) ? ancestry : null,
    focus: canonicalFocus(canonical.get("focus")),
  });
}

export function serializeGeneLocusState(state: GeneLocusState): URLSearchParams {
  const params = new URLSearchParams();
  if (state.trait) params.set("trait", state.trait);
  if (state.ancestry) params.set("ancestry", state.ancestry);
  if (state.focus) params.set("focus", state.focus);
  return params;
}

function safeGeneName(name: string): string {
  const safe = safeText(name);
  if (!safe) throw new TypeError("canonical gene name must be a non-empty safe path segment");
  return safe;
}

/**
 * NULL, not a throw, when the row names no variant.
 *
 * This used to throw, and `checkedRow` sits on the path of every row's evidence
 * record and both of its action hrefs -- so one row without a lead variant took
 * the entire gene table down rather than losing one column. Most rows have no
 * lead: `best_phenos_for_each_gene` names no variant, and only 1,014 of 19,405
 * genes appear in top_hits at all.
 */
function canonicalRowVariant(row: GeneLocusAssociationRow): string | null {
  if (row.best_variant_id === null) return null;
  const parsed = parseDecodedVariantId(row.best_variant_id);
  return parsed ? canonicalVariantId(parsed) : null;
}

function checkedRow(row: GeneLocusAssociationRow): { trait: string; ancestry: GeneLocusAssociationRow["ancestry"]; variantId: string | null } {
  const trait = safeText(row.trait);
  if (!trait) throw new TypeError("association row requires a safe trait");
  return { trait, ancestry: row.ancestry, variantId: canonicalRowVariant(row) };
}

export function geneSelectionState(row: GeneLocusAssociationRow): GeneLocusState {
  const checked = checkedRow(row);
  return Object.freeze({ trait: checked.trait, ancestry: checked.ancestry, focus: checked.variantId });
}

export function buildGeneSelectionHref(canonicalGeneName: string, state: GeneLocusState): string {
  return buildVisualizationHref(
    `/gene/${encodeURIComponent(safeGeneName(canonicalGeneName))}`,
    serializeGeneLocusState(state),
    GENE_LOCUS_SEARCH_PARAMS,
  );
}

/** The phenotype page works with or without a focus variant. */
export function buildGenePhenotypeHref(row: GeneLocusAssociationRow): string {
  const checked = checkedRow(row);
  const params = new URLSearchParams({ ancestry: checked.ancestry });
  if (checked.variantId !== null) params.set("focus", checked.variantId);
  return buildVisualizationHref(
    `/pheno/${encodeURIComponent(checked.trait)}`,
    params,
    ["ancestry", "focus"],
  );
}

/** Null when the row names no variant: there is no variant page to link to. */
export function buildGeneVariantHref(row: GeneLocusAssociationRow): string | null {
  const checked = checkedRow(row);
  if (checked.variantId === null) return null;
  return buildPhewasFocusHref(`/variant/${encodeURIComponent(checked.variantId)}`, checked.trait);
}
