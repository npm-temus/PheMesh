import { describe, expect, it } from "vitest";
import { CHROM_ORDER, normalizeChrom } from "@/lib/constants";
import { canonicalVariantId, parseDecodedVariantId, type ParsedVariant } from "./variants";

/**
 * WHICH IDS PARSE, AND WHAT THEY BECOME, IS A CONTRACT -- AND PARSING MUST BE
 * LINEAR-TIME.
 *
 * `parseDecodedVariantId` reads ids from URLs, search params and the release
 * itself. The permissive form it accepts (`chr1:15004:C:T`, `1-15004-C-T`,
 * `1_15004_C_T`, `chr1 15004 C/T`) used to be ONE regex whose separator class and
 * allele classes both contained `-`. On `1-1-` + dashes + `!` the engine tried
 * every dash as the separator and rescanned the rest of the id each time: 0.8 ms
 * at 1,000 dashes, 39 ms at 8,000, 617 ms at 32,000 -- 4x per doubling. A request
 * path can carry ~16 KB and /variant/[id] parses it twice, so one authenticated
 * request could hold the event loop for ~150 ms.
 *
 * The fix is NOT a length cap. The release holds real alleles of 870 bp (REF) and
 * 761 bp (ALT), so a cap of 512 turns real variants into 404s. The parser has to
 * be fast on long ids, not refuse them.
 *
 * Three groups:
 *   1. pins   -- the forms the comment above `parseDecodedVariantId` promises, plus
 *                every place `-` is both a separator and an allele character,
 *                which is where a rewrite would diverge.
 *   2. oracle -- the pre-fix regexes, frozen here, compared with the live parser
 *                on every short string over a hostile alphabet and on seeded
 *                random ones. "The same ids parse" is checked, not claimed.
 *   3. timing -- the quadratic inputs must come back in well under 50 ms.
 */

function canonical(raw: string): string | null {
  const parsed = parseDecodedVariantId(raw);
  return parsed ? canonicalVariantId(parsed) : null;
}

describe("the documented permissive forms", () => {
  it.each([
    ["chr1:15004:C:T", "1:15004:C:T"],
    ["1-15004-C-T", "1:15004:C:T"],
    ["1_15004_C_T", "1:15004:C:T"],
    ["chr1 15004 C/T", "1:15004:C:T"],
    ["1/15004/C/T", "1:15004:C:T"],
    /* Each separator is chosen on its own, so a mixed id is still the same id. */
    ["chr1:15004-C_T", "1:15004:C:T"],
    ["1 15004:C-T", "1:15004:C:T"],
    ["1:15004:C-T", "1:15004:C:T"],
    /* Multi-base alleles, including the indels the release is full of. */
    ["19:12717268:C:CT", "19:12717268:C:CT"],
    ["1-54712-TTTTC-T", "1:54712:TTTTC:T"],
  ])("%j parses to %j", (raw, expected) => {
    expect(canonical(raw)).toBe(expected);
  });

  it.each([
    ["CHR1:15004:c:t", "1:15004:C:T"],
    ["chrx-100-a-g", "X:100:A:G"],
    ["Y_5_g_a", "Y:5:G:A"],
    ["23:100:A:G", "X:100:A:G"],
    ["24:100:A:G", "Y:100:A:G"],
    ["25:100:A:G", "MT:100:A:G"],
    ["M:100:A:G", "MT:100:A:G"],
    ["chrMT_100_A_G", "MT:100:A:G"],
    ["mt 100 a/g", "MT:100:A:G"],
  ])("canonicalises case and chromosome aliases: %j -> %j", (raw, expected) => {
    expect(canonical(raw)).toBe(expected);
  });

  it("trims the id and drops thousands separators", () => {
    expect(canonical("  chr1:15,004:C:T \n")).toBe("1:15004:C:T");
    expect(canonical("1-1,500,000-C-T")).toBe("1:1500000:C:T");
  });

  it("returns the parsed tuple, not just the canonical string", () => {
    expect(parseDecodedVariantId("chr1 15004 c/t")).toEqual({
      chrom: "1",
      pos: 15004,
      ref: "C",
      alt: "T",
    });
  });
});

describe("empty alleles exist only in the colon-canonical form", () => {
  it.each([
    ["1:15004::T", "1:15004::T"],
    ["chr1:15004:C:", "1:15004:C:"],
    ["X:9::A", "X:9::A"],
  ])("%j parses to %j", (raw, expected) => {
    expect(canonical(raw)).toBe(expected);
  });

  it.each([
    "1:15004::",
    "chr1:15004::",
    "1-15004--",
    "1-15004--T",
    "1-15004-C-",
    "1_15004__T",
    "1 15004  T",
  ])("%j is rejected: no other separator may leave an allele empty, and never both", (raw) => {
    expect(canonical(raw)).toBeNull();
  });
});

describe("`.` and `-` are allele characters", () => {
  it.each([
    /* canonical form: the colons settle the split */
    ["1:15004:C:-", "1:15004:C:-"],
    ["1:15004:-:C", "1:15004:-:C"],
    ["1:15004:.:T", "1:15004:.:T"],
    ["1:15004:C:.", "1:15004:C:."],
    /* dash form: the dash that separates is also in the allele */
    ["1-15004-C--", "1:15004:C:-"],
    ["1-15004---C", "1:15004:-:C"],
    ["1-15004-.-T", "1:15004:.:T"],
    ["1-15004-C-.", "1:15004:C:."],
    ["1-15004----", "1:15004:-:-"],
  ])("%j parses to %j", (raw, expected) => {
    expect(canonical(raw)).toBe(expected);
  });

  it.each(["1-15004-", "1-15004--", "1-15004-C", "1-15004--A", "1-15004-A-"])(
    "%j has nothing on one side of the separator and is rejected",
    (raw) => {
      expect(canonical(raw)).toBeNull();
    },
  );
});

/**
 * THE AMBIGUOUS CASES. With `-` as separator AND allele character, an id like
 * `A--C` can be split two ways. The regex's rule -- which a rewrite must keep --
 * is that REF is as long as it can be, so the LAST dash that leaves something
 * on both sides is the separator, and REF cannot reach a `*` (alt only). A
 * `_ : /` or space cannot be in an allele, so one of those, when present, IS the
 * separator and the dashes around it stay in their alleles.
 */
describe("where `-` is both separator and allele character", () => {
  it.each([
    ["1-15004-A--C", "1:15004:A-:C"],
    ["1-15004-A---C", "1:15004:A--:C"],
    ["1-15004-C-T-G", "1:15004:C-T:G"],
    ["1-15004-A-T-", "1:15004:A:T-"],
    ["1-15004-A---", "1:15004:A-:-"],
    ["1-15004-A-*-C", "1:15004:A:*-C"],
    ["1-15004-A-C*", "1:15004:A:C*"],
    ["1-15004-A--*", "1:15004:A-:*"],
    ["1:15004:A-C", "1:15004:A:C"],
    /* a non-dash separator wins even with dashes on both sides of it */
    ["1-15004-A-T:G", "1:15004:A-T:G"],
    ["1-15004-A:T-G", "1:15004:A:T-G"],
    ["1-15004--:-", "1:15004:-:-"],
    ["1-15004-A- -C", "1:15004:A-:-C"],
  ])("%j parses to %j", (raw, expected) => {
    expect(canonical(raw)).toBe(expected);
  });

  it.each([
    "1-15004-A*-C",
    "1-15004-*-C",
    "1-15004-A-T:G:C",
    "1-15004-A-T:",
    "1-15004-:T",
    "1:15004:*:T",
    "1:15004:A*:T",
  ])("%j is rejected", (raw) => {
    expect(canonical(raw)).toBeNull();
  });

  it("allows `*` in ALT only", () => {
    expect(canonical("1:15004:C:*")).toBe("1:15004:C:*");
    expect(canonical("1-15004-C-*")).toBe("1:15004:C:*");
    expect(canonical("1:15004:*:C")).toBeNull();
    expect(canonical("1-15004-*-C")).toBeNull();
  });

  it("allows VCF IUPAC N bases and symbolic ALT alleles", () => {
    expect(canonical("1:15004:N:T")).toBe("1:15004:N:T");
    expect(canonical("19:55063061:A:AGGCGNCC")).toBe("19:55063061:A:AGGCGNCC");
    expect(canonical("19-55063061-a-aggcgncc")).toBe("19:55063061:A:AGGCGNCC");
    expect(canonical("1:17676165:A:<CN0>")).toBe("1:17676165:A:<CN0>");
    expect(canonical("1-17676165-A-<CN0>")).toBe("1:17676165:A:<CN0>");
    expect(canonical("6:32315459:T:<CN0>")).toBe("6:32315459:T:<CN0>");
    expect(canonical("X:152863846:C:<DEL>")).toBe("X:152863846:C:<DEL>");
    expect(canonical("1:100:a:<ins:me:alu>")).toBe("1:100:A:<INS:ME:ALU>");
    expect(canonical("1-100-A-T-<CN0>")).toBe("1:100:A-T:<CN0>");
    expect(canonical("1:100:<DEL>:A")).toBeNull();
    expect(canonical("1:100:A:<>")).toBeNull();
    expect(canonical("1:100:A:<DEL")).toBeNull();
    expect(canonical("1:100:A:<DEL>A")).toBeNull();
    expect(canonical("1:100:A:<BAD!>")).toBeNull();
  });
});

describe("rejected ids", () => {
  it.each([
    "",
    " ",
    "chr",
    "1",
    "1-15004",
    "1-15004-C",
    "1:15004:C:T:G",
    "1:0:C:T",
    "1:-5:C:T",
    "1:abc:C:T",
    "1:99999999999999999999:C:T",
    "1:15004:C:X",
    "chrZ:1:A:T",
    "0:1:A:T",
    "01:1:A:T",
    "26:1:A:T",
    "99:1:A:T",
    "123:1:A:T",
    "1::A:T",
    "-1:15004:C:T",
    "chr-1:15004:C:T",
    "1:15004:C:T!",
    "1:15004:C:T\nG",
    "1%3A15004%3AC%3AT",
    "1\t15004\tC\tT",
  ])("%j", (raw) => {
    expect(canonical(raw)).toBeNull();
  });

  it("does not refuse ids for being long: the release has 870 bp REF and 761 bp ALT alleles", () => {
    const longRef = "TCAC".repeat(218);
    expect(longRef.length).toBe(872);
    const parsed = parseDecodedVariantId(`1:29010245:${longRef}:T`);
    expect(parsed).not.toBeNull();
    expect(parsed!.ref).toBe(longRef);
    expect(canonical(`1-29010245-${longRef}-T`)).toBe(`1:29010245:${longRef}:T`);
    expect(canonical(`16-10040002-C-${"CA".repeat(381)}`)).toBe(`16:10040002:C:${"CA".repeat(381)}`);
  });
});

/**
 * ORACLE. The two patterns below are the parser as it was before it was made
 * linear, copied verbatim. They are quadratic, which is why every input fed to
 * them here is short. If the accepted forms are ever changed ON PURPOSE, change
 * this copy in the same commit; if they drift by accident, this fails.
 */
const ORACLE_VARIANT_RE =
  /^(?:chr)?([0-9]{1,2}|X|Y|M|MT)[-_:/ ]([0-9]+)[-_:/ ]([-ATCGN.]+)[-_:/ ]([-ATCGN.*]+|<[A-Z0-9][A-Z0-9._:-]*>)$/i;
const ORACLE_CANONICAL_EMPTY_ALLELE_RE =
  /^(?:chr)?([0-9]{1,2}|X|Y|M|MT):([0-9]+):([-ATCGN.]*):([-ATCGN.*]*|<[A-Z0-9][A-Z0-9._:-]*>)$/i;

function oracle(raw: string): ParsedVariant | null {
  const cleaned = raw.trim().replace(/,/g, "");
  const m = ORACLE_CANONICAL_EMPTY_ALLELE_RE.exec(cleaned) ?? ORACLE_VARIANT_RE.exec(cleaned);
  if (!m) return null;
  if (m[3].length === 0 && m[4].length === 0) return null;
  const chrom = normalizeChrom(m[1]);
  if (!(CHROM_ORDER as readonly string[]).includes(chrom)) return null;
  const pos = Number(m[2]);
  if (!Number.isSafeInteger(pos) || pos <= 0) return null;
  return { chrom, pos, ref: m[3].toUpperCase(), alt: m[4].toUpperCase() };
}

function shape(parsed: ParsedVariant | null): string {
  return JSON.stringify(parsed && [parsed.chrom, parsed.pos, parsed.ref, parsed.alt]);
}

/** The first few ids on which the live parser and the oracle disagree. */
function disagreements(inputs: Iterable<string>, limit = 5): string[] {
  const found: string[] = [];
  for (const input of inputs) {
    const live = shape(parseDecodedVariantId(input));
    const frozen = shape(oracle(input));
    if (live === frozen) continue;
    found.push(`${JSON.stringify(input)}: live ${live}, oracle ${frozen}`);
    if (found.length >= limit) break;
  }
  return found;
}

/** Every string of length 0..maxLength over `alphabet`. */
function* everyString(alphabet: readonly string[], maxLength: number): Generator<string> {
  let layer = [""];
  yield "";
  for (let length = 1; length <= maxLength; length++) {
    const next: string[] = [];
    for (const prefix of layer) for (const ch of alphabet) next.push(prefix + ch);
    yield* next;
    layer = next;
  }
}

/** mulberry32: a small seeded PRNG, so a failure reproduces. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("the same ids parse as before the rewrite", () => {
  /* Every tail of up to five characters drawn from each class that matters: dash,
     a base (either case), `.`, `*`, each non-dash separator, and a bad character.
     The heads put the tail behind a dash-form prefix and behind two colon-form ones,
     so both patterns of the old parser are reached. */
  const TAIL_ALPHABET = ["-", "A", "g", ".", "*", ":", "_", "/", " ", "!"] as const;
  const HEADS = ["1-1-", "chr1 7 ", "X:7:"] as const;

  it.each(HEADS)("every short tail behind %j", (head) => {
    const inputs = (function* () {
      for (const tail of everyString(TAIL_ALPHABET, 5)) yield head + tail;
    })();
    expect(disagreements(inputs)).toEqual([]);
  });

  it("every longer tail over the dash/base/star/colon alphabet", () => {
    const inputs = (function* () {
      for (const tail of everyString(["-", "A", "*", ":"], 9)) yield `1-1-${tail}`;
    })();
    expect(disagreements(inputs)).toEqual([]);
  });

  it("seeded random ids with randomised heads", () => {
    const next = seeded(20261011);
    const pick = (options: readonly string[]) => options[Math.floor(next() * options.length)];
    const PREFIX = ["", "", "chr", "CHR", "c", " "];
    const CHROM = ["1", "22", "X", "y", "M", "MT", "mt", "23", "0", "123", "Z", ""];
    const SEPARATOR = ["-", "-", "_", ":", ":", "/", " ", "", "--"];
    const POSITION = ["1", "15004", "007", "0", "", "1a", "9".repeat(20), "1,5"];
    const ALLELE_CHAR = ["-", "-", "A", "T", "c", "g", ".", "*", ":", "_", "/", " ", "!", ","];
    const inputs = (function* () {
      for (let i = 0; i < 150_000; i++) {
        let tail = "";
        for (let n = Math.floor(next() * 14); n > 0; n--) tail += pick(ALLELE_CHAR);
        yield pick(PREFIX) + pick(CHROM) + pick(SEPARATOR) + pick(POSITION) + pick(SEPARATOR) + tail;
      }
    })();
    expect(disagreements(inputs)).toEqual([]);
  });

  it("seeded random strings over the whole hostile alphabet", () => {
    const next = seeded(7);
    const ALPHABET = [..."12XxMTchr-_:/ AcG.*,!"];
    const inputs = (function* () {
      for (let i = 0; i < 100_000; i++) {
        let s = "";
        for (let n = Math.floor(next() * 25); n > 0; n--) s += ALPHABET[Math.floor(next() * ALPHABET.length)];
        yield s;
      }
    })();
    expect(disagreements(inputs)).toEqual([]);
  });
});

const LIMIT_MS = 50;
const DASHES = 32_000;

/** Fastest of up to three runs (stops at the first one under the limit), after a
    warm-up call so regex compilation is not on the clock. */
function fastestParse(input: string): { ms: number; parsed: ParsedVariant | null } {
  parseDecodedVariantId("1-1-A-T");
  let ms = Infinity;
  let parsed: ParsedVariant | null = null;
  for (let attempt = 0; attempt < 3 && ms >= LIMIT_MS; attempt++) {
    const start = performance.now();
    parsed = parseDecodedVariantId(input);
    ms = Math.min(ms, performance.now() - start);
  }
  return { ms, parsed };
}

describe("hostile ids are rejected in linear time", () => {
  const dashes = (n: number) => "-".repeat(n);

  /* Each of these cost 0.2-0.9 s with the single-regex parser at 32,000 dashes:
     the quadratic part is any run of dashes that ends in something the alleles
     cannot hold, whatever precedes it. */
  const HOSTILE: ReadonlyArray<readonly [string, string]> = [
    ["a dash run ending in `!` (the reported input)", `1-1-${dashes(DASHES)}!`],
    ["dashes after a base", `1-1-A${dashes(DASHES)}!`],
    ["dashes before a base", `1-1-${dashes(DASHES)}A!`],
    ["the colon form, which falls through from the canonical pattern", `1:1:${dashes(DASHES)}!`],
    ["dashes around a non-dash separator", `1-1-${dashes(DASHES / 2)}_${dashes(DASHES / 2)}!`],
    ["dashes around a star", `1-1-${dashes(DASHES / 2)}*${dashes(DASHES / 2)}!`],
    ["alternating bases and dashes", `1-1-${"A-".repeat(DASHES / 2)}!`],
    ["a space-separated id", `chr1 1 ${dashes(DASHES)}!`],
  ];

  it.each(HOSTILE)("%s", (_label, input) => {
    expect(input.length).toBeGreaterThan(DASHES);
    const { ms, parsed } = fastestParse(input);
    expect(parsed).toBeNull();
    expect(ms).toBeLessThan(LIMIT_MS);
  });

  it("a long well-formed id is parsed, not merely rejected, in the same time", () => {
    const input = `1-1-${"A".repeat(DASHES)}-T`;
    const { ms, parsed } = fastestParse(input);
    expect(parsed).toEqual({ chrom: "1", pos: 1, ref: "A".repeat(DASHES), alt: "T" });
    expect(ms).toBeLessThan(LIMIT_MS);
  });
});
