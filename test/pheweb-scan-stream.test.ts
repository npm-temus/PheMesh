import { AF_FILTER_PRESETS } from "@/lib/association-filters/presets";
import { afterEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { gzipSync } from "node:zlib";

const source = vi.hoisted(() => ({ file: "" }));
vi.mock("@/lib/pheweb/paths", () => ({
  assertSeriesReadable: () => ({ data: source.file }),
}));
import { manhattanSourceFrom, qqSourceFrom, scanManhattanSeries, scanSeries } from "@/lib/pheweb/series-scan";
import { buildManhattanModel } from "@/features/visualizations-next/phenotype/manhattan/manhattan-model";
import { MANHATTAN_NUM_UNBINNED, MANHATTAN_PEAK_MAX_COUNT, lambdaGC } from "@/lib/constants";
import plotContract from "@/lib/plots/contracts/plot-contract.json";
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});
async function fixture(bytes: Buffer) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "pheweb-stream-"));
  directories.push(directory);
  source.file = path.join(directory, "series.gz");
  await fs.writeFile(source.file, bytes);
}
const text = "chrom\tpos\tref\talt\trsids\tgenes\tpval\tbeta\tse\taf\r\n" +
  "1\t100\tA\tC\trs1\tGENE1\t1e-9\t0.1\t0.01\t0.2\r\n" +
  "1\t200\tA\tG\trs2\tGENE2\t0.5\t0.1\t0.01\t0.3";

it.each(Array.from({ length: 10 }, (_, i) => i))("includes the final row without a newline and handles CRLF input (run %i)", async () => {
  await fixture(gzipSync(text));
  const result = await scanSeries("test");
  expect(result.total).toBe(2);
  expect([...result.sortedPvals]).toEqual([1e-9, 0.5]);
  expect(result.significantVariants).toEqual({ genomeWide: 1, candidate: 1 });
});
it("rejects truncated gzip instead of serving partial results or hanging", async () => {
  const bytes = gzipSync(text);
  await fixture(bytes.subarray(0, bytes.length - 8));
  await expect(scanSeries("test")).rejects.toThrow();
});
it("propagates a source read error", async () => {
  await fixture(gzipSync(text));
  await fs.unlink(source.file);
  await expect(scanSeries("test")).rejects.toMatchObject({ code: "ENOENT" });
});

it("filters original rows inside a fixed band and reconciles custom density and points", async () => {
  const row = (pos: number, af: string, alt = "C", pval = "0.5") =>
    `1\t${pos}\tA\t${alt}\trs${pos}\tGENE\t${pval}\t0.1\t0.01\t${af}\n`;
  await fixture(gzipSync("chrom\tpos\tref\talt\trsids\tgenes\tpval\tbeta\tse\taf\n"
    + row(100, "0.012", "C", "1e-9")
    + Array.from({ length: 600 }, (_, i) => row(101 + i, "0.02")).join("")
    + row(1000, "0.025", "AC", "1e-8")
    + row(2000, "0.011999") + row(2001, "0.035") + row(2002, "NA")
    + row(2003, "0.5") + row(2004, "0.98")));
  const scan = await scanSeries("test", { min: 0.012, max: 0.035 });
  expect(scan.total).toBe(602);
  expect([...scan.mafOfSortedPvals].every((maf) => maf >= 0.012 && maf < 0.035)).toBe(true);
  const meta = { releaseId: "test", genomeBuild: "GRCh38", trait: "test", ancestry: "bangladesh", chromosomes: plotContract.chromosomes };
  const source = manhattanSourceFrom(scan, meta, "all:custom:0.012:0.035");
  expect(source.counts.testedVariants).toBe(602);
  expect(source.counts.binnedVariants).toBeGreaterThan(0);
  expect(source.densityBins.reduce((sum, bin) => sum + bin.count, 0)
    + source.peaks.length + source.unbinned.length).toBe(602);
  expect(() => buildManhattanModel(source, { focus: null })).not.toThrow();
  expect(manhattanSourceFrom(scan, meta, "snv:custom:0.012:0.035").counts.testedVariants).toBe(601);
  expect(manhattanSourceFrom(scan, meta, "indel:custom:0.012:0.035").counts.testedVariants).toBe(1);
  expect(() => manhattanSourceFrom(scan, meta, "all:custom:0.02:0.03")).toThrow(/exact scan/);
  const atMaximum = await scanSeries("test", { min: 0.4, max: 1 });
  expect(atMaximum.total).toBe(2);
  expect(atMaximum.mafOfSortedPvals[0]).toBe(0.5);
});

it("returns an empty reconciled plot when no rows match the custom range", async () => {
  await fixture(gzipSync(text));
  const scan = await scanSeries("test", { min: 0.001, max: 0.002 });
  const source = manhattanSourceFrom(scan, {
    releaseId: "test", genomeBuild: "GRCh38", trait: "test", ancestry: "bangladesh", chromosomes: plotContract.chromosomes,
  }, "all:custom:0.001:0.002");
  expect(source.counts.testedVariants).toBe(0);
  expect(source.densityBins).toEqual([]);
  expect(() => buildManhattanModel(source, { focus: null })).not.toThrow();
});

const meta = {
  releaseId: "test", genomeBuild: "GRCh38", trait: "test", ancestry: "bangladesh",
  chromosomes: plotContract.chromosomes,
};

it("draws stronger nonpeak variants encountered after the old candidate cap", async () => {
  const rows = Array.from({ length: 4_000 }, (_, index) => `1\t${index + 1}\tA\tC\t0.9\t0.1`);
  rows.push("2\t100\tA\tG\t0.000002\t0.1");
  await fixture(gzipSync("chrom\tpos\tref\talt\tpval\taf\n" + rows.join("\n")));
  const scan = await scanSeries("test");
  const source = manhattanSourceFrom(scan, meta);
  expect(source.unbinned[0]).toMatchObject({ variantId: "2:100:A:G", pval: 2e-6 });
  expect(source.unbinned).toHaveLength(MANHATTAN_NUM_UNBINNED);
  expect(source.counts.testedVariants).toBe(4_001);
  expect(() => buildManhattanModel(source, { focus: null })).not.toThrow();
});

it("retains the strongest points independently for every fixed class and MAF preset", async () => {
  const classes = [
    { id: "snv", ref: "A", alt: "C" },
    { id: "indel", ref: "A", alt: "AC" },
    { id: "other", ref: "AT", alt: "CG" },
  ];
  const bands = [
    { id: "0-0.005", af: "0.002" },
    { id: "0.005-0.01", af: "0.007" },
    { id: "0.01-0.05", af: "0.025" },
    { id: "0.05-1", af: "0.2" },
    { id: "null", af: "NA" },
  ];
  const rows = classes.flatMap((variantClass, classIndex) => bands.flatMap((band, bandIndex) =>
    Array.from({ length: MANHATTAN_NUM_UNBINNED + 20 }, (_, index) => ({
      classId: variantClass.id,
      bandId: band.id,
      ref: variantClass.ref,
      alt: variantClass.alt,
      af: band.af,
      pos: (classIndex * bands.length + bandIndex) * 1_000 + index + 1,
      // Later rows in every partition are stronger, and all indels/other rows
      // are weaker than the first partition's 500 retained SNVs.
      pval: 0.001 + classIndex * 0.2 + bandIndex * 0.01 + (MANHATTAN_NUM_UNBINNED + 20 - index) / 1_000_000,
    }))));
  await fixture(gzipSync("chrom\tpos\tref\talt\tpval\taf\n" + rows.map((row) =>
    `1\t${row.pos}\t${row.ref}\t${row.alt}\t${row.pval}\t${row.af}`).join("\n")));
  const scan = await scanSeries("test");
  expect(scan.candidates).toHaveLength(classes.length * bands.length * MANHATTAN_NUM_UNBINNED);
  for (const { id: preset } of AF_FILTER_PRESETS) {
    const [variantClass, band] = preset.split(":");
    const eligible = rows.filter((row) => (variantClass === "all" || variantClass === row.classId)
      && (band === "all" || band === row.bandId));
    const expected = [...eligible].sort((a, b) => a.pval - b.pval || a.pos - b.pos)
      .slice(0, MANHATTAN_NUM_UNBINNED).map((row) => `1:${row.pos}:${row.ref}:${row.alt}`);
    const source = manhattanSourceFrom(scan, meta, preset);
    expect(source.unbinned.map((row) => row.variantId), preset).toEqual(expected);
    expect(source.counts.testedVariants, preset).toBe(eligible.length);
    expect(() => buildManhattanModel(source, { focus: null }), preset).not.toThrow();
  }
});

it("retains all peak-eligible rows independently of the bounded nonpeak pool", async () => {
  const rows = Array.from({ length: 600 }, (_, index) => `1\t${index + 1}\tA\tC\t1e-8\t0.1`);
  rows.push(...Array.from({ length: 600 }, (_, index) => `2\t${index + 1}\tA\tC\t0.5\t0.1`));
  await fixture(gzipSync("chrom\tpos\tref\talt\tpval\taf\n" + rows.join("\n")));
  const scan = await scanSeries("test");
  expect(scan.candidates.filter((row) => row.pval === 1e-8)).toHaveLength(600);
  expect(scan.candidates.filter((row) => row.pval === 0.5)).toHaveLength(MANHATTAN_NUM_UNBINNED);
});

it("computes lambda from autosomes while keeping sex chromosomes in the QQ series", async () => {
  const rows = Array.from({ length: 65 }, (_, index) => `X\t${index + 1}\tA\tC\t1e-8\t0.1`);
  // Exercise the signed high bit and both sides of a membership-word boundary.
  rows.splice(31, 0, "1\t100\tA\tC\t0.4\t0.1", "22\t100\tA\tC\t0.5\t0.1");
  rows.push("2\t100\tA\tC\t0.6\t0.1");
  await fixture(gzipSync("chrom\tpos\tref\talt\tpval\taf\n" + rows.join("\n")));
  const scan = await scanSeries("test");
  const source = qqSourceFrom(scan, meta);
  expect(scan.medianPval).toBe(1e-8);
  expect(source.counts).toEqual({ testedVariants: 68, autosomalVariants: 3 });
  expect(source.overall.count).toBe(68);
  expect(source.lambda.medianAutosomalPValue).toBe(0.5);
  expect(source.lambda.computed).toBeCloseTo(lambdaGC(0.5)!, 12);
});

it.each(["", "X\t100\tA\tC\t0.2\t0.1\nY\t100\tA\tG\t0.5\t0.1\nMT\t100\tA\tT\t0.8\t0.1"])(
  "does not invent an autosomal median when no autosomal variants were tested (%s)", async (rows) => {
    await fixture(gzipSync("chrom\tpos\tref\talt\tpval\taf\n" + rows));
    const source = qqSourceFrom(await scanSeries("test"), meta);
    expect(source.counts.autosomalVariants).toBe(0);
    expect(source.lambda.medianAutosomalPValue).toBeNull();
    expect(source.lambda.computed).toBeNull();
  },
);

it("rejects malformed source AF even when the consequence filter would exclude the association", async () => {
  await fixture(gzipSync("chrom\tpos\tref\talt\tpval\taf\tconsequence\n1\t100\tA\tG\t1e-9\tbad\tsynonymous_variant\n"));
  await expect(scanSeries("test", undefined, "lof")).rejects.toMatchObject({ code: "SOURCE_INVALID" });
});
it("keeps raw AF and source MAF distinct while isolating folded AF for legacy QQ strata", async () => {
  await fixture(gzipSync("chrom\tpos\tref\talt\tpval\taf\tmaf\n1\t100\tA\tG\t1e-9\t0.8\t0.15\n"));
  const scan = await scanSeries("test", { min: .79, max: .81 });
  expect(scan.total).toBe(1);
  expect(scan.candidates[0]).toMatchObject({ af: .8, maf: .15 });
  expect(scan.mafOfSortedPvals[0]).toBeCloseTo(.2);
});

it("drops out-of-range local MAF provenance to null without failing AF validation", async () => {
  await fixture(gzipSync("chrom\tpos\tref\talt\tpval\taf\tmaf\n1\t100\tA\tG\t1e-9\t0.8\t0.9\n"));
  const scan = await scanSeries("test", { min: .79, max: .81 });
  expect(scan.candidates[0]).toMatchObject({ af: .8, maf: null });
  expect(scan.mafOfSortedPvals[0]).toBeCloseTo(.2);
});

it.each(["all", "lof", "nonsyn"] as const)("produces identical compact and full Manhattan evidence for every fixed preset (%s)", async consequenceCategory => {
  const rows = Array.from({ length: 1_500 }, (_, index) => [
    index % 2 ? "X" : "1", index + 1, "A", index % 3 ? "C" : "AC",
    index % 41 ? 0.1 + (index % 37) / 100 : 1e-9,
    ["0.002", "0.007", "0.02", "0.2", "0.8", "NA"][index % 6],
    ["stop_gained", "missense_variant", "synonymous_variant", "NA"][index % 4],
  ].join("\t"));
  await fixture(gzipSync("chrom\tpos\tref\talt\tpval\taf\tconsequence\n" + rows.join("\n")));
  const full = await scanSeries("test", undefined, consequenceCategory);
  const compact = await scanManhattanSeries("test", undefined, consequenceCategory);
  expect(compact.total).toBe(full.total);
  expect(compact.annotatedVariants).toBe(full.annotatedVariants);
  expect(compact).not.toHaveProperty("sortedPvals");
  expect(compact).not.toHaveProperty("mafOfSortedPvals");
  for (const { id } of AF_FILTER_PRESETS) {
    expect(manhattanSourceFrom(compact, meta, id, consequenceCategory), id)
      .toEqual(manhattanSourceFrom(full, meta, id, consequenceCategory));
  }
});

it.each(["all", "lof", "nonsyn"] as const)("preserves exact custom AF boundaries in compact scans (%s)", async consequenceCategory => {
  await fixture(gzipSync("chrom\tpos\tref\talt\tpval\taf\tconsequence\n" + [
    "1\t100\tA\tG\t1e-9\t0.012\tstop_gained",
    "1\t101\tA\tAC\t1e-8\t0.02\tmissense_variant",
    "1\t102\tA\tG\t0.1\t0.035\tstop_gained",
    "1\t103\tA\tG\t0.2\t0.011999\tstop_gained",
    "1\t104\tA\tG\t0.3\t0.98\tstop_gained",
  ].join("\n")));
  const bounds = { min: 0.012, max: 0.035 };
  const full = await scanSeries("test", bounds, consequenceCategory);
  const compact = await scanManhattanSeries("test", bounds, consequenceCategory);
  for (const variantClass of ["all", "snv", "indel"]) {
    const preset = `${variantClass}:custom:0.012:0.035`;
    expect(manhattanSourceFrom(compact, meta, preset, consequenceCategory))
      .toEqual(manhattanSourceFrom(full, meta, preset, consequenceCategory));
  }
});

it("retains compact-path source validation and cancellation", async () => {
  await fixture(gzipSync("chrom\tpos\tref\talt\tpval\taf\tconsequence\n1\t100\tA\tG\t1e-9\tbad\tsynonymous_variant\n"));
  await expect(scanManhattanSeries("test", undefined, "lof")).rejects.toMatchObject({ code: "SOURCE_INVALID" });
  const controller = new AbortController();
  controller.abort();
  await expect(scanManhattanSeries("test", undefined, "all", { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  await fixture(gzipSync(text).subarray(0, -8));
  await expect(scanManhattanSeries("test")).rejects.toThrow();
});

it("skips rows with empty or non-positive coordinates/alleles and rejects 0-byte headerless files", async () => {
  await fixture(gzipSync(
    "chrom\tpos\tref\talt\tpval\taf\n"
    + "1\t\tA\tG\t1e-8\t0.2\n"
    + "1\t0\tA\tG\t1e-8\t0.2\n"
    + "1\t-5\tA\tG\t1e-8\t0.2\n"
    + "\t100\tA\tG\t1e-8\t0.2\n"
    + "1\t100\t\tG\t1e-8\t0.2\n"
    + "1\t100\tA\t\t1e-8\t0.2\n"
    + "1\t100\tA\tG\t1e-8\t0.2\n",
  ));
  const scan = await scanSeries("test");
  expect(scan.total).toBe(1);
  expect(scan.candidates[0]).toMatchObject({ chrom: "1", pos: 100, ref: "A", alt: "G" });

  await fixture(gzipSync(""));
  await expect(scanSeries("test")).rejects.toMatchObject({ code: "SOURCE_INVALID" });
  await expect(scanManhattanSeries("test")).rejects.toMatchObject({ code: "SOURCE_INVALID" });
});

it("normalizes chromosomes, clamps terminal density bins, normalizes non-positive SE, and falls back to MAF for local QQ strata", async () => {
  const chr22Length = plotContract.chromosomes.find((c) => c.name === "22")!.length;
  await fixture(gzipSync(
    "chrom\tpos\tref\talt\tpval\tbeta\tse\taf\tmaf\n"
    + `chr1\t100\tA\tG\t1e-9\t0.2\t0\tNA\t0.15\n`
    + `chr22\t${chr22Length - 10}\tC\tT\t0.5\t0.1\t-0.05\tNA\t0.02\n`
    + `23\t500\tA\tC\t0.2\t0.05\t0.01\tNA\t0.008\n`
    + `chrM\t200\tG\tA\t0.4\t0.01\t0.02\tNA\t0.002\n`
    + `KI270728.1\t100\tA\tG\t1e-10\t0.5\t0.01\t0.2\t0.2\n`,
  ));
  const scan = await scanSeries("test");
  expect(scan.total).toBe(4);
  expect(scan.autosomalCount).toBe(2);
  expect(scan.candidates.map((row) => row.chrom).sort()).toEqual(["1", "22", "MT", "X"]);
  expect(scan.candidates.find((row) => row.chrom === "1")?.se).toBeNull();
  expect(scan.candidates.find((row) => row.chrom === "22")?.se).toBeNull();
  expect(scan.candidates.find((row) => row.chrom === "X")?.se).toBe(0.01);

  const qq = qqSourceFrom(scan, meta);
  expect(qq.counts.autosomalVariants).toBe(2);
  expect(qq.strata.map((s) => s.count)).toEqual([1, 1, 1, 1]);

  const chr22Bin = scan.densityBins.find((bin) => bin.chrom === "22")!;
  expect(chr22Bin.end).toBe(chr22Length);
  const manhattan = manhattanSourceFrom(scan, meta);
  expect(() => buildManhattanModel(manhattan, { focus: null })).not.toThrow();
});

it("deduplicates identical chrom:pos:ref:alt rows in unbinnedRows so buildManhattanModel reconciles cleanly", async () => {
  await fixture(gzipSync(
    "chrom\tpos\tref\talt\tpval\taf\n"
    + "1\t100\tA\tG\t0.01\t0.2\n"
    + "1\t100\tA\tG\t0.01\t0.2\n"
    + "chr1\t100\tA\tG\t0.02\t0.2\n"
    + "1\t200\tC\tT\t0.05\t0.2\n",
  ));
  const scan = await scanSeries("test");
  expect(scan.total).toBe(4);
  const manhattan = manhattanSourceFrom(scan, meta);
  expect(manhattan.unbinned.map((p) => p.variantId)).toEqual(["1:100:A:G", "1:200:C:T"]);
  expect(manhattan.counts.displayedUnbinned).toBe(2);
  expect(manhattan.counts.binnedVariants).toBe(2);
  expect(manhattan.counts.testedVariants).toBe(4);
  expect(() => buildManhattanModel(manhattan, { focus: null })).not.toThrow();
});

it("computes uncapped peak representative counts before slicing displayed peaks to MANHATTAN_PEAK_MAX_COUNT", async () => {
  const peakCount = MANHATTAN_PEAK_MAX_COUNT + 12;
  const rows = Array.from({ length: peakCount }, (_, i) => {
    const chrom = String((i % 22) + 1);
    const pos = Math.floor(i / 22) * 500_000 + 100_000;
    const pval = i < MANHATTAN_PEAK_MAX_COUNT + 5 ? 1e-9 : 5e-7;
    return `${chrom}\t${pos}\tA\tG\t${pval}\t0.2`;
  });
  await fixture(gzipSync("chrom\tpos\tref\talt\tpval\taf\n" + rows.join("\n")));
  const scan = await scanManhattanSeries("test");
  const manhattan = manhattanSourceFrom(scan, meta);
  expect(manhattan.peaks).toHaveLength(MANHATTAN_PEAK_MAX_COUNT);
  expect(manhattan.counts.displayedPeaks).toBe(MANHATTAN_PEAK_MAX_COUNT);
  expect(manhattan.counts.representatives).toBe(peakCount);
  expect(manhattan.counts.secondaryRepresentatives).toBe(peakCount);
  expect(manhattan.counts.genomeWideRepresentatives).toBe(MANHATTAN_PEAK_MAX_COUNT + 5);
  expect(() => buildManhattanModel(manhattan, { focus: null })).not.toThrow();
});
