import type { GenomeBuild } from "@/lib/genomics/genome-build";
import { CHROM_ORDER, normalizeChrom } from "@/lib/constants";

const VALID_CHROMOSOMES = new Set<string>(CHROM_ORDER);

export interface ParsedVariant {
  chrom: string;
  pos: number;
  ref: string;
  alt: string;
}

/**
 * Parse a variant identifier.
 *
 * Upstream PheWeb accepts a deliberately permissive set of forms — an optional
 * `chr` prefix, and any of `- _ : /` or a space as the separator — so links from
 * papers and older PheWeb instances keep working:
 *
 *   chr1:15004:C:T   1-15004-C-T   1_15004_C_T   chr1 15004 C/T
 *
 * We accept all of them and then canonicalise, so exactly one URL is the real
 * one and the rest redirect to it. Alleles are upper-cased; `.` and `-` are
 * legal allele characters (indel conventions).
 */
const VARIANT_PREFIX_RE = /^(?:chr)?([0-9]{1,2}|X|Y|M|MT)[-_:/ ]([0-9]+)[-_:/ ]/i;
const CANONICAL_EMPTY_ALLELE_RE =
  /^(?:chr)?([0-9]{1,2}|X|Y|M|MT):([0-9]+):([-ATCGN.]*):([-ATCGN.*]*|<[A-Z0-9][A-Z0-9._:-]*>)$/i;
const REF_ALLELE_RE = /^[-ATCGN.]+$/i;
const ALT_ALLELE_RE = /^[-ATCGN.*]+$/i;
const SYMBOLIC_ALT_ALLELE_RE = /^<[A-Z0-9][A-Z0-9._:-]*>$/i;
const NON_DASH_SEPARATOR_RE = /[_:/ ]/;
const ALLELE_SEPARATOR_RE = /^[-_:/ ]$/;

/**
 * Split what follows `chrom<sep>pos<sep>` into `[ref, alt]`, or null.
 *
 * This used to be the tail of one pattern, `([-ATCG.]+)[-_:/ ]([-ATCG.*]+)$`, and
 * it was quadratic: `-` is a separator AND an allele character, so on `1-1-` +
 * dashes + `!` the engine tried every dash as the separator and rescanned the
 * rest of the id each time (3.4 ms at 2,000 dashes, 54 ms at 8,000, 862 ms at
 * 32,000: 4x per doubling). A request path can carry ~16 KB and /variant/[id]
 * parses it twice. A length cap is not the fix: the release has an 870 bp REF
 * allele, so its longest id is 884 characters and 58 ids are over 512.
 *
 * This gives the pattern's answer exactly, without backtracking:
 *
 *  - `_ : /` and space cannot be in an allele, so if the rest has one it IS the
 *    separator and the split is forced. A second one, or any other bad
 *    character, is a non-match.
 *  - Otherwise the separator is a `-`, and the pattern's greedy REF took the
 *    LAST dash that leaves at least one allele character on each side, so `A--C`
 *    is `A-` and `C`. REF cannot reach a `*` (legal in ALT only), so only dashes
 *    before the first `*` count.
 *
 * `src/lib/variants.test.ts` keeps the old pattern as an oracle. The canonical
 * empty-allele pattern needs none of this: its only separator is `:`, which no
 * allele class contains, so every boundary is forced and it was always linear.
 */
function splitAlleles(rest: string): [ref: string, alt: string] | null {
  const angle = rest.indexOf("<");
  if (angle >= 0) {
    if (angle < 2 || !ALLELE_SEPARATOR_RE.test(rest[angle - 1])) return null;
    const ref = rest.slice(0, angle - 1);
    const alt = rest.slice(angle);
    return REF_ALLELE_RE.test(ref) && SYMBOLIC_ALT_ALLELE_RE.test(alt) ? [ref, alt] : null;
  }
  const separator = rest.search(NON_DASH_SEPARATOR_RE);
  if (separator >= 0) {
    const ref = rest.slice(0, separator);
    const alt = rest.slice(separator + 1);
    return REF_ALLELE_RE.test(ref) && ALT_ALLELE_RE.test(alt) ? [ref, alt] : null;
  }
  if (!ALT_ALLELE_RE.test(rest)) return null;
  const star = rest.indexOf("*");
  const dash = rest.lastIndexOf("-", star < 0 ? rest.length - 2 : star - 1);
  return dash < 1 ? null : [rest.slice(0, dash), rest.slice(dash + 1)];
}

type IdFields = [chrom: string, pos: string, ref: string, alt: string];

/**
 * The four fields of a cleaned id, as text. The colon-canonical pattern goes
 * first because it alone allows an empty allele; everything else is the
 * permissive prefix plus `splitAlleles`.
 */
function splitVariantId(cleaned: string): IdFields | null {
  const canonical = CANONICAL_EMPTY_ALLELE_RE.exec(cleaned);
  if (canonical) return [canonical[1], canonical[2], canonical[3], canonical[4]];
  const prefix = VARIANT_PREFIX_RE.exec(cleaned);
  if (!prefix) return null;
  const alleles = splitAlleles(cleaned.slice(prefix[0].length));
  return alleles && [prefix[1], prefix[2], alleles[0], alleles[1]];
}

/**
 * The only parser, and deliberately so. It takes an ALREADY DECODED id and does
 * not decode: a `decodeURIComponent` in here would be a second decode for most
 * callers, throwing `URIError` on a literal `%` (a reachable 500 on `?focus=%`)
 * and rewriting a `%2F` that belongs to the identity. There used to be a
 * decoding variant next to this one; it is gone so that hazard cannot come back.
 *
 * The caller owns the decode, and NOT every source is already decoded -- an
 * earlier version of this comment claimed they were, and two pages were written
 * against that claim and 404'd on every canonical URL. The rule is:
 *
 *   `searchParams` values      already decoded  -- pass straight in
 *   ids read out of a release  already decoded  -- pass straight in
 *   App Router `params`        percent-ENCODED  -- decodeURIComponent FIRST
 *
 * `params` are encoded because `getParamValue`
 * (node_modules/next/dist/shared/lib/router/utils/get-dynamic-param.js) runs
 * `encodeURIComponent` over the matched segment and create-component-tree.js
 * hands that exact string to the page. Since a canonical variant id is full of
 * colons, the undecoded param is `1%3A54712%3ATTTTC%3AT` and matches nothing
 * here. `src/lib/route-params-encoding.test.ts` pins that contract.
 */
export function parseDecodedVariantId(raw: string): ParsedVariant | null {
  const fields = splitVariantId(raw.trim().replace(/,/g, ""));
  if (!fields) return null;
  const [rawChrom, posText, ref, alt] = fields;
  if (ref.length === 0 && alt.length === 0) return null;
  const chrom = normalizeChrom(rawChrom);
  if (!VALID_CHROMOSOMES.has(chrom)) return null;
  const pos = Number(posText);
  if (!Number.isSafeInteger(pos) || pos <= 0) return null;
  return {
    chrom,
    pos,
    ref: ref.toUpperCase(),
    alt: alt.toUpperCase(),
  };
}

/** The one canonical form. Everything else redirects here. */
export function canonicalVariantId(v: ParsedVariant): string {
  return `${v.chrom}:${v.pos}:${v.ref}:${v.alt}`;
}

/** gnomAD deep link for a variant (`gnomad_r4` on GRCh38, `gnomad_r2_1` on GRCh37). */
export function gnomadUrl(v: ParsedVariant, build: GenomeBuild = "GRCh38"): string {
  const chrom = v.chrom === "MT" ? "M" : v.chrom;
  const dataset = build === "GRCh37" ? "gnomad_r2_1" : "gnomad_r4";
  return `https://gnomad.broadinstitute.org/variant/${chrom}-${v.pos}-${v.ref}-${v.alt}?dataset=${dataset}`;
}

/** UCSC Genome Browser around a variant (`hg38` or `hg19`), `flank` bases each side. */
export function ucscUrl(v: ParsedVariant, flank = 100, build: GenomeBuild = "GRCh38"): string {
  const start = Math.max(1, v.pos - flank);
  const chrom = v.chrom === "MT" ? "M" : v.chrom;
  const db = build === "GRCh37" ? "hg19" : "hg38";
  return `https://genome.ucsc.edu/cgi-bin/hgTracks?db=${db}&position=chr${chrom}:${start}-${v.pos + flank}`;
}

/**
 * ClinVar's records at a position, any allele: the search the old PheWeb variant page linked
 * (position only, in this site's build), so the link and the count behind it agree.
 */
export function clinvarUrl(v: Pick<ParsedVariant, "chrom" | "pos">, build: GenomeBuild): string {
  return `https://www.ncbi.nlm.nih.gov/clinvar?term=${encodeURIComponent(`${v.chrom}[Chromosome] AND ${v.pos}[Base Position for Assembly ${build}]`)}`;
}

/** PubMed's articles that mention an rsID. */
export function pubmedUrl(rsid: string): string {
  return `https://pubmed.ncbi.nlm.nih.gov/?term=${encodeURIComponent(rsid)}`;
}

/**
 * The GWAS Catalog's search for an rsID: the link the old PheWeb variant page carried, and the one the
 * regional plot's selected-variant card offers too. A plain link: it asks the catalog nothing.
 */
export function gwasCatalogUrl(rsid: string): string {
  return `https://www.ebi.ac.uk/gwas/search?query=${encodeURIComponent(rsid)}`;
}

/**
 * dbSNP's page for an rsID. The old PheWeb page linked NCBI's legacy `snp_ref.cgi` search over http, which
 * NCBI now redirects (twice) to this address, so this is where that link lands.
 */
export function dbsnpUrl(rsid: string): string {
  return `https://www.ncbi.nlm.nih.gov/snp/${encodeURIComponent(rsid)}`;
}

/** Open Targets Platform's id for a variant: GRCh38 `chrom_pos_ref_alt`. */
export function openTargetsVariantId(v: ParsedVariant): string {
  return `${v.chrom}_${v.pos}_${v.ref}_${v.alt}`;
}

/** Open Targets Platform's page for a variant, by its `openTargetsVariantId`. */
export function openTargetsUrl(variantId: string): string {
  return `https://platform.opentargets.org/variant/${encodeURIComponent(variantId)}`;
}

/**
 * An allele frequency for display, WITHOUT rounding a rare variant to zero.
 *
 * `toFixed(3)` prints a flat `0.000` for every frequency below 5e-4 and
 * `toFixed(4)` for everything below 5e-5. This cohort is full of them: **782 of
 * the 1,356 rows in `top_hits.json` (57.7%) have a MAF that `toFixed(3)`
 * renders as `0.000`**, and 405 (29.9%) survive even four decimals. Thirteen of
 * the 39 lead variants named on a phenotype page are in that band.
 *
 * `0.000` is not a rounding artefact to a reader — it states the site is
 * monomorphic, which is the opposite of the truth for a variant seen at roughly
 * one in ten thousand. So a value that would round away keeps significant
 * figures instead.
 *
 * `decimals` matches whatever the call site already showed, so this changes the
 * rendering only where it was wrong. Two significant figures on the exponential
 * branch is the precision the source actually carries (`pheno_gz` stores af to
 * 2-3 significant figures), not an arbitrary choice.
 *
 * THE SWITCH IS "would the fixed form keep a significant digit", not merely
 * "would it be non-zero". Below `10^-decimals` the first significant digit has
 * already fallen off the end: at four decimals an af of 6.61e-5 renders
 * "0.0001", which is non-zero but overstates it by half and hides that the
 * source knew three digits. So the threshold is the resolution itself.
 *
 * A genuine zero stays "0": absent is `null`, and this is not that.
 */
export function formatFrequency(value: number | null | undefined, decimals = 3): string | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  if (value === 0) return "0";
  return Math.abs(value) < Math.pow(10, -decimals)
    ? value.toExponential(1)
    : value.toFixed(decimals);
}
