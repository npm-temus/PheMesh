export type VariantClass = "all" | "snv" | "indel";
const ORDINARY_ALLELE = /^[ACGT]+$/;
export function classifyVariant(ref: string, alt: string): Exclude<VariantClass, "all"> | "other" {
  if (ref.length === 1 &&
    alt.length === 1 &&
    ORDINARY_ALLELE.test(ref) &&
    ORDINARY_ALLELE.test(alt))
    return "snv";
  if (ORDINARY_ALLELE.test(ref) &&
    ORDINARY_ALLELE.test(alt) &&
    ref.length !== alt.length)
    return "indel";
  return "other";
}
