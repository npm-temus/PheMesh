import { CHROM_ORDER } from "@/lib/constants";

export const REGION_ALLELE_MAX_BYTES = 2048;
export const REGION_ANNOTATION_MAX_CHARACTERS = 64;
export const REGION_ANNOTATION_MAX_BYTES = 64;
export const REGION_VARIANT_ID_MAX_BYTES = 2048;

const REF_ALLELE = /^[ACGTN.\-]*$/;
const ALT_ALLELE = /^(?:[ACGTN.*\-]*|<[A-Z0-9][A-Z0-9._:-]*>)$/;
const CONTROL_CHARACTER = /\p{Cc}/u;
const encoder = new TextEncoder();

function utf8Length(value: string): number {
  return encoder.encode(value).byteLength;
}

function isCanonicalAllele(value: string, pattern: RegExp): boolean {
  return value.length <= REGION_ALLELE_MAX_BYTES &&
    utf8Length(value) <= REGION_ALLELE_MAX_BYTES && pattern.test(value);
}

export function isBoundedRegionAnnotation(value: string): boolean {
  return value.length <= REGION_ANNOTATION_MAX_CHARACTERS &&
    utf8Length(value) <= REGION_ANNOTATION_MAX_BYTES &&
    !CONTROL_CHARACTER.test(value);
}

export function isBoundedRegionRsids(value: string): boolean {
  return value.length <= REGION_VARIANT_ID_MAX_BYTES &&
    utf8Length(value) <= REGION_VARIANT_ID_MAX_BYTES &&
    !CONTROL_CHARACTER.test(value);
}

export type StrictRegionIdentity = {
  variantId: string;
  chrom: string;
  pos: number;
  ref: string;
  alt: string;
};

/** Exact DB-to-DTO identity contract; unlike URL aliases it never normalizes. */
export function validateStrictRegionIdentity(input: {
  variantId: unknown;
  chrom: unknown;
  pos: unknown;
  ref: unknown;
  alt: unknown;
}): StrictRegionIdentity | null {
  if (
    typeof input.variantId !== "string" ||
    typeof input.chrom !== "string" ||
    typeof input.ref !== "string" ||
    typeof input.alt !== "string" ||
    !Number.isSafeInteger(input.pos) ||
    (input.pos as number) < 1 ||
    !(CHROM_ORDER as readonly string[]).includes(input.chrom) ||
    !isCanonicalAllele(input.ref, REF_ALLELE) ||
    !isCanonicalAllele(input.alt, ALT_ALLELE) ||
    (input.ref.length === 0 && input.alt.length === 0)
  ) {
    return null;
  }
  const canonical = `${input.chrom}:${input.pos}:${input.ref}:${input.alt}`;
  if (
    input.variantId !== canonical ||
    utf8Length(input.variantId) > REGION_VARIANT_ID_MAX_BYTES ||
    CONTROL_CHARACTER.test(input.variantId)
  ) {
    return null;
  }
  return {
    variantId: canonical,
    chrom: input.chrom,
    pos: input.pos as number,
    ref: input.ref,
    alt: input.alt,
  };
}
