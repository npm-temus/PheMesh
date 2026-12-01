import { describe, expect, it } from "vitest";

import { CHROM_LENGTHS } from "@/lib/constants";

import { parseLocusQuery, type LocusQuery } from "@/lib/genomics/locus-query";
import { formatWindowMb, parseRegionLoose, regionString } from "@/lib/genomics/region-window";

const window = (chrom: string, start: number, end: number, words = ""): LocusQuery =>
  ({ chrom, start, end, position: null, words });
const position = (chrom: string, pos: number, words = ""): LocusQuery =>
  ({ chrom, start: pos, end: pos, position: pos, words });

describe("parseLocusQuery", () => {
  it.each<[string, LocusQuery]>([
    // The spellings of one window.
    ["chr15:48000000-48300000", window("15", 48_000_000, 48_300_000)],
    ["15:48,000,000-48,300,000", window("15", 48_000_000, 48_300_000)],
    ["CHR15:48000000-48300000", window("15", 48_000_000, 48_300_000)],
    ["chr15:48000000..48300000", window("15", 48_000_000, 48_300_000)],
    ["chr15:48000000 - 48300000", window("15", 48_000_000, 48_300_000)],
    ["chr15: 48000000-48300000", window("15", 48_000_000, 48_300_000)],
    ["15-48000000-48300000", window("15", 48_000_000, 48_300_000)], // the old PheWeb form
    ["chr05:48000000-48300000", window("5", 48_000_000, 48_300_000)], // `01`..`09` are the chromosome, not an error
    // Units. A decimal with no unit is Mb; a unit on either end is on both.
    ["chr15:48.0-48.3Mb", window("15", 48_000_000, 48_300_000)],
    ["chr15:48.0-48.3 Mb", window("15", 48_000_000, 48_300_000)],
    ["chr15:48.0-48.3", window("15", 48_000_000, 48_300_000)],
    ["chr15:48000-48300kb", window("15", 48_000_000, 48_300_000)],
    ["chr15:48000kb-48300kb", window("15", 48_000_000, 48_300_000)],
    ["chr15:48.0Mb - 48.3Mb", window("15", 48_000_000, 48_300_000)],
    ["chr11:5.03-5.43 Mb", window("11", 5_030_000, 5_430_000)], // en dash: what `formatWindowMb` prints
    ["chr11:5.03—5.43 Mb", window("11", 5_030_000, 5_430_000)], // em dash
    ["chr11:5.03−5.43 Mb", window("11", 5_030_000, 5_430_000)], // minus sign
    // `1.001 * 1e6` is 1000999.9999999999, which no region parser takes.
    ["chr1:1.001-1.002Mb", window("1", 1_001_000, 1_002_000)],
    ["chrX:1000-2000", window("X", 1_000, 2_000)],
    // Slips that mean one thing.
    ["chr1:5000-1000", window("1", 1_000, 5_000)],
    ["chr1:0-5000", window("1", 1, 5_000)],
  ])("reads the window in %j", (text, expected) => {
    expect(parseLocusQuery(text, "GRCh38")).toEqual(expected);
  });

  it("cuts an end past the chromosome to the chromosome", () => {
    expect(parseLocusQuery("chr21:46.5-46.9Mb", "GRCh38")).toEqual(window("21", 46_500_000, CHROM_LENGTHS["21"]));
  });

  it.each<[string, LocusQuery]>([
    ["chr15:48134287", position("15", 48_134_287)],
    ["15:48,134,287", position("15", 48_134_287)],
    ["chr16:53.8Mb", position("16", 53_800_000)],
    ["chr16:53800kb", position("16", 53_800_000)],
    ["chr1:1", position("1", 1)],
    // Nothing tells a position from a time of day, and it is a valid position.
    ["12:30", position("12", 30)],
  ])("reads the single position in %j", (text, expected) => {
    expect(parseLocusQuery(text, "GRCh38")).toEqual(expected);
  });

  it.each<[string, string]>([
    ["BMI chr15:48.0-48.3Mb", "BMI"],
    ["chr15:48.0-48.3Mb BMI", "BMI"],
    ["waist   circumference chr15:48.0 - 48.3 Mb", "waist circumference"],
    ["anthropometry chr15:48134287", "anthropometry"],
    ["BMI - chr15:48.0-48.3Mb", "BMI"], // a separator is not a word
    ["BMI, chr15:48.0-48.3Mb", "BMI"],
    ["body chr15:48.0-48.3Mb weight", "body weight"],
  ])("keeps the words around the locus in %j", (text, words) => {
    expect(parseLocusQuery(text, "GRCh38")?.words).toBe(words);
    expect(parseLocusQuery(text, "GRCh38")?.chrom).toBe("15");
  });

  it.each([
    "",
    "   ",
    "chr15", // no whole-chromosome view to send it to
    "15",
    "chr",
    "chr15:",
    "chr15:abc",
    "chr1:1-2-3",
    "bmi",
    // Not a chromosome this release has a plot for.
    "chr0:100-200",
    "chr23:100-200",
    "chr99:1-2",
    "chrMT:1-100",
    "chrM:1-100",
    // Not a place: past the end of chromosome 21 (46,709,983), or base 0.
    "chr21:50000000",
    "chr21:50000000-50001000",
    "chr1:0",
    // Too many digits, too many decimals, too long.
    "chr1:12345678901",
    "chr15:48.1234567-48.3",
    `chr1:100 ${"a".repeat(200)}`,
  ])("finds no locus in %j", (text) => {
    expect(parseLocusQuery(text, "GRCh38")).toBeNull();
  });

  it.each([
    // A gene alias and a phenotype id must never read as a position.
    "1-8D",
    "1-8",
    "fan31_bmi",
    // A whole variant id is a variant, whatever separator it uses -- including a
    // space, which makes `chr1:15004 C T` look like the position `chr1:15004` + words.
    "1-12345-A-G",
    "chr1:12345:A:G",
    "1_15004_C_T",
    "chr1:15004 C T",
    "1:15004 C/T",
    "chr1-15004-C-T",
  ])("leaves %j to the other searches", (text) => {
    expect(parseLocusQuery(text, "GRCh38")).toBeNull();
  });

  it("returns only windows the region page accepts", () => {
    const texts = [
      "chr15:48000000-48300000", "chr1:0-5000", "chr1:5000-1000", "chr21:46.5-46.9Mb",
      "chr1:1.001-1.002Mb", "chr15:48134287", "12:30", "chrX:1-100", "chr22:1-2",
    ];
    for (const text of texts) {
      const locus = parseLocusQuery(text, "GRCh38");
      expect(locus, text).not.toBeNull();
      const { chrom, start, end } = locus!;
      expect(parseRegionLoose(regionString({ chrom, start, end })), text).toEqual({ chrom, start, end });
      expect(start, text).toBeGreaterThanOrEqual(1);
      expect(end, text).toBeLessThanOrEqual(CHROM_LENGTHS[chrom]);
    }
  });

  it("reads back what the region heading prints, to its rounding", () => {
    // `formatWindowMb` writes `chr11:5.03-5.43 Mb`; someone copying that into the box must get the window.
    for (const win of [
      { chrom: "11", start: 5_026_943, end: 5_426_943 },
      { chrom: "15", start: 48_000_000, end: 48_300_000 },
      { chrom: "1", start: 177_800_000, end: 178_100_000 },
      { chrom: "22", start: 20_100_000, end: 20_160_000 }, // narrower: more digits
    ]) {
      const read = parseLocusQuery(formatWindowMb(win), "GRCh38");
      expect(read?.chrom).toBe(win.chrom);
      expect(Math.abs((read?.start ?? 0) - win.start)).toBeLessThanOrEqual(5_000);
      expect(Math.abs((read?.end ?? 0) - win.end)).toBeLessThanOrEqual(5_000);
    }
  });

  it("does not backtrack on hostile input", () => {
    const hostile = [
      "1-".repeat(60),
      `chr1:${"1".repeat(10)}${"-".repeat(100)}`,
      `chr1:${"1 ".repeat(60)}`,
      `${"chr1:1 ".repeat(18)}`,
      "chr1:" + "1.".repeat(60),
    ];
    const started = performance.now();
    for (const text of hostile) parseLocusQuery(text, "GRCh38");
    expect(performance.now() - started).toBeLessThan(200);
  });
});
