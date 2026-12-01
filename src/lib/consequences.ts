export type ConsequenceCategory = "all" | "lof" | "nonsyn";

export const CONSEQUENCE_CATEGORY_LABELS: Record<ConsequenceCategory, string> = {
  all: "All", lof: "High-impact / pLoF", nonsyn: "Non-synonymous (incl. pLoF)",
};

// Matches VEP HIGH-impact consequences (PheWeb vep_consequence_category mapping).
const LOF = new Set([
  "transcript_ablation", "frameshift_variant", "stop_gained", "stop_lost",
  "start_lost", "splice_acceptor_variant", "splice_donor_variant", "transcript_amplification",
]);
const NONSYN = new Set([
  "inframe_insertion", "inframe_deletion", "missense_variant", "protein_altering_variant",
]);

export function parseConsequenceCategory(value: string | null | undefined): ConsequenceCategory | null {
  return value === "all" || value === "lof" || value === "nonsyn" ? value : null;
}

export function normalizeConsequenceCategory(value: string | null | undefined): ConsequenceCategory {
  return parseConsequenceCategory(value) ?? "all";
}

export function consequenceAnnotation(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return !trimmed || trimmed === "." || trimmed.toUpperCase() === "NA" ? null : trimmed;
}

export function consequenceMatchesCategory(
  consequence: string | null | undefined, category: ConsequenceCategory,
): boolean {
  if (category === "all") return true;
  const term = consequenceAnnotation(consequence);
  if (term === null) return false;
  for (const part of term.split("&")) {
    const sub = part.trim();
    if (LOF.has(sub) || (category === "nonsyn" && NONSYN.has(sub))) return true;
  }
  return false;
}
