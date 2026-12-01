import { chromosomeLengths, type GenomeBuild } from "./genome-build";
import { parseDecodedVariantId } from "@/lib/variants";

import { parseRegionLoose, regionString } from "./region-window";

/**
 * A genomic position or window typed into the home search box.
 *
 * This is a front end for the search box, not another source of truth about regions.
 * There are already two parsers that disagree (`parseRegionLoose` here, which the
 * region page and `/api/region/context` use, and `parseRegionWindow` in
 * `visualizations-next/region/state.ts`, which also takes MT and refuses a window
 * over 500 kb). What this adds is the spellings a person types and the old tools
 * print -- `chr15:48.0-48.3 Mb`, `15:48,000,000..48,300,000`, one position, words
 * around it -- and the one thing it promises is that every locus it returns names a
 * window `parseRegionLoose` accepts, so the region page never 404s a link built
 * from it. That is enforced at the end of `parseLocusQuery`, not assumed.
 */
export interface LocusQuery {
  /** `1`..`22`, `X` or `Y`: the spelling the data and `regionString` use. */
  readonly chrom: string;
  /** 1-based inclusive, held inside the chromosome. Equal to `end` for a single position. */
  readonly start: number;
  readonly end: number;
  /** The one base the reader named, or null when they named a window. */
  readonly position: number | null;
  /** What was typed around the locus (`BMI` in `BMI chr15:48.0-48.3Mb`), single-spaced. */
  readonly words: string;
}

/** The route refuses `q` longer than this, and no locus needs more. */
const MAX_QUERY_CHARS = 128;

const UNIT_BASES = { bp: 1, kb: 1e3, mb: 1e6 } as const;
type Unit = keyof typeof UNIT_BASES;

/**
 * One end of a window: up to ten digits, up to six decimals, an optional unit.
 * Everything is bounded, so there is nothing for the engine to backtrack over.
 */
const END = String.raw`(\d{1,10}(?:\.\d{1,6})?)(bp|kb|mb)?`;
/**
 * `chr15:48000000-48300000`, `chr15:48000000` and the old PheWeb `15-48000000-48300000`.
 * The chromosome is `chr`, then 1-22, X or Y; MT has no data and `parseRegionLoose` refuses it.
 * A bare `chrom-pos` is NOT a locus -- only the three-part dashed form is -- so a gene alias
 * such as `1-8D` can never be taken for one.
 */
const LOCUS = new RegExp(String.raw`^(?:chr)?(\d{1,2}|[xy])(?::${END}(?:-${END})?|-${END}-${END})$`, "i");

/**
 * Spellings to a single form, and only where they cannot be a word: a unit detached
 * from its number (`5.43 Mb`), then a range separator -- hyphen, en/em dash, minus
 * sign, or `..` -- between two numbers, with or without spaces (`5.03 - 5.43`).
 * Anchoring the separator to a digit or unit on its left and a digit on its right
 * keeps `BMI - chr15:48.0-48.3Mb` as two tokens instead of gluing the word on.
 */
function normalise(raw: string): string {
  return raw
    .replaceAll(",", "")
    .replace(/(\d)\s+(bp|kb|mb)\b/gi, "$1$2")
    .replace(/(\d|bp|kb|mb)\s*(?:[-‒-―−]|\.\.)\s*(?=\d)/gi, "$1-")
    .replace(/:\s+(?=\d)/g, ":");
}

function toBases(value: string, unit: Unit): number {
  return Math.round(Number(value) * UNIT_BASES[unit]);
}

/**
 * The locus in `raw`, or null when there is none.
 *
 * Whitespace-separated tokens: the first that is a locus is the locus, the rest are
 * `words` (a phenotype or domain to narrow by). Two things stay out of it on purpose:
 *
 *  - A whole variant id. `parseDecodedVariantId` accepts a SPACE as a separator, so
 *    `chr1:15004 C T` is a variant and would otherwise read as the position
 *    `chr1:15004` with the words `C` and `T`. It is asked first, here, so no caller
 *    can get the order wrong.
 *  - A bare chromosome (`chr16`): there is no whole-chromosome view to send it to.
 *
 * Units: `kb`/`Mb`/`bp` on either end apply to both; a decimal with no unit is Mb
 * (a fractional base is meaningless, and `chr15:48.0-48.3` is how it is written);
 * plain integers are bases. Rounding is explicit because `1.001 * 1e6` is
 * `1000999.9999999999`. A start of 0 means the chromosome's start; a reversed range
 * is swapped; an end past the chromosome is cut to it; a start or single position
 * past it is not a place, so null.
 *
 * `12:30` is a valid position on chromosome 12 and is accepted as one.
 */
export function parseLocusQuery(raw: string, build: GenomeBuild): LocusQuery | null {
  const text = raw.trim();
  if (text.length === 0 || text.length > MAX_QUERY_CHARS) return null;
  if (parseDecodedVariantId(text) !== null) return null;

  const tokens = normalise(text).split(/\s+/).filter((token) => token.length > 0);
  const at = tokens.findIndex((token) => LOCUS.test(token));
  if (at === -1) return null;
  const match = LOCUS.exec(tokens[at])!;
  // A lone `-` or `·` between the words and the locus is punctuation, not something to match a phenotype on.
  const words = tokens
    .filter((token, index) => index !== at && /[\p{L}\p{N}]/u.test(token))
    .join(" ");

  // `05` is chromosome 5. A number with no row in CHROM_LENGTHS (0, 23-99) is not a place;
  // `normalizeChrom` stays out of it on purpose, because it would read 23 as X and 25 as MT.
  const chrom = match[1].toUpperCase().replace(/^0+(?=\d)/, "");
  const length = chromosomeLengths(build)[chrom];
  if (!Number.isFinite(length)) return null;

  // The colon form fills groups 2-5, the dashed form 6-9.
  const from = { value: match[2] ?? match[6], unit: match[3] ?? match[7] };
  const to = match[4] === undefined && match[8] === undefined
    ? null
    : { value: match[4] ?? match[8], unit: match[5] ?? match[9] };

  const typedUnit = (from.unit ?? to?.unit)?.toLowerCase() as Unit | undefined;
  const shared: Unit | undefined = typedUnit ??
    (from.value.includes(".") || to?.value.includes(".") ? "mb" : undefined);
  const bases = (end: { value: string; unit?: string }): number =>
    toBases(end.value, (end.unit?.toLowerCase() as Unit | undefined) ?? shared ?? "bp");

  let start: number;
  let end: number;
  let position: number | null = null;
  if (to === null) {
    position = bases(from);
    if (!Number.isSafeInteger(position) || position < 1 || position > length) return null;
    start = position;
    end = position;
  } else {
    const a = bases(from);
    const b = bases(to);
    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return null;
    start = Math.max(1, Math.min(a, b));
    end = Math.min(length, Math.max(a, b));
    if (end < 1 || start > length || start > end) return null;
  }

  // The promise in the header: the region page must accept what is built from this.
  if (parseRegionLoose(regionString({ chrom, start, end })) === null) return null;
  return { chrom, start, end, position, words };
}
