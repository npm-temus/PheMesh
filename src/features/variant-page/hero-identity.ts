import type { HeroVariant } from "@/features/variant-page/variant-hero";
import type { GenomeBuild } from "@/lib/genomics/genome-build";
import {
  gnomadUrl,
  parseDecodedVariantId,
  ucscUrl,
  type ParsedVariant,
} from "@/lib/variants";

/**
 * What can be said about a variant from its URL alone: the position and alleles,
 * and the two outbound links. No rsID, no gene and no consequence -- those come
 * from the data, so until it loads they are `null`, which the hero shows as
 * nothing rather than as a placeholder that looks like a fact.
 *
 * Used for the failure states (the data never arrived) and for the loading
 * skeleton, so the identity band does not change between loading and loaded.
 */
function ucscHg19Url(parsed: ParsedVariant, flank = 100): string {
  const chrom = parsed.chrom === "MT" ? "M" : parsed.chrom;
  const start = Math.max(1, parsed.pos - flank);
  return `https://genome.ucsc.edu/cgi-bin/hgTracks?db=hg19&position=${encodeURIComponent(`chr${chrom}:${start}-${parsed.pos + flank}`)}`;
}

export function heroIdentity(parsed: ParsedVariant, build: GenomeBuild | null): HeroVariant {
  return {
    chrom: parsed.chrom,
    pos: parsed.pos,
    ref: parsed.ref,
    alt: parsed.alt,
    rsids: null,
    geneName: null,
    consequence: null,
    gnomadHref: build ? gnomadUrl(parsed, build) : null,
    ucscHref: build === "GRCh37" ? ucscHg19Url(parsed) : build === "GRCh38" ? ucscUrl(parsed) : null,
  };
}

/**
 * The same, from a route param. Accepts it percent-encoded (the server's
 * `params`) or already decoded (a client hook may hand either): a variant id
 * never contains a literal `%`, so decoding is harmless for the second case.
 * Returns null for anything that is not a variant, so a caller can fall back.
 */
export function heroIdentityFromRouteId(rawId: string | undefined | null, build: GenomeBuild | null): HeroVariant | null {
  if (!rawId) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawId);
  } catch {
    return null;
  }
  const parsed = parseDecodedVariantId(decoded);
  return parsed ? heroIdentity(parsed, build) : null;
}
