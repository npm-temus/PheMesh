import { canonicalVariantId, parseDecodedVariantId } from "@/lib/variants";

/**
 * `?focus=` in the one spelling the page compares ids in.
 *
 * The loci and the inspector both identify a locus by its canonical
 * `chrom:pos:ref:alt`, but the address bar accepts every spelling the variant
 * page does (`chr15-48134287-A-G`, `15_48134287_A_G`). The plot loader already
 * canonicalises for itself, so without this the explorer received the raw string
 * and called a real candidate locus "not a candidate locus".
 *
 * Takes the DECODED value (`searchParams` arrive decoded; the parser must not
 * decode again, see `parseDecodedVariantId`). Anything that does not parse
 * passes through untouched, so the page can still say what it was asked for.
 */
export function canonicalFocus(raw: string | null): string | null {
  if (raw === null) return null;
  const parsed = parseDecodedVariantId(raw);
  return parsed ? canonicalVariantId(parsed) : raw;
}
