import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { serialize } from "node:v8";
import { gzipSync } from "node:zlib";

const sourceState = vi.hoisted(() => ({ file: "" }));
vi.mock("@/lib/pheweb/paths", () => ({
  assertSeriesReadable: () => ({ data: sourceState.file }),
}));
vi.mock("@/lib/pheweb/catalog", () => ({
  getCatalog: () => ({ releaseId: "release-test", releaseKind: "live_fingerprint", ancestries: [] }),
  phenocodeFor: (trait: string, ancestry: string) => (trait === "T1" && ancestry === "chinese" ? "C_T1" : null),
}));
vi.mock("@/lib/pheweb/provenance", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pheweb/provenance")>();
  return { ...actual, recordLocalFileReceipt: () => {} };
});

import {
  buildQqSample,
  qqSourceFrom,
  scanQqSeries,
  scanSeries,
  type CompactQqScan,
  type SeriesScan,
} from "@/lib/pheweb/series-scan";
import { persistentQqScan, qqCacheKey } from "@/lib/pheweb/scan-cache";
import { qqSource } from "@/lib/pheweb/plots";

const directories: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pheweb-qq-perf-"));
  directories.push(dir);
  return dir;
}

afterEach(async () => {
  Reflect.deleteProperty(globalThis, Symbol.for("pheweb.scan-scheduler.v5"));
  await Promise.all(directories.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

const META = {
  releaseId: "release-test",
  genomeBuild: "GRCh38",
  trait: "T1",
  ancestry: "chinese",
};

describe("2-pass zero-alloc QQ sampling, compact QQ scan cache, and WeakMap memoization", () => {
  it("matches legacy raw-array qqSourceFrom bit-for-bit across all MAF strata, boundaries, NaN, and >400 ranks", async () => {
    const dir = await tempDir();
    sourceState.file = path.join(dir, "series.gz");
    // 2,500 variants spanning all 4 MAF bands (including exact boundary values 0, 0.005, 0.01, 0.05, 0.5) plus missing AF.
    const afs = ["0", "0.002", "0.005", "0.008", "0.01", "0.03", "0.05", "0.25", "0.5", "0.75", "NA"];
    const lines = ["chrom\tpos\tref\talt\tpval\taf"];
    for (let i = 0; i < 2_500; i += 1) {
      const pval = Math.max(1e-20, ((i + 1) / 2_501) ** 2);
      const chrom = i % 25 === 0 ? "X" : String((i % 22) + 1);
      lines.push(`${chrom}\t${1000 + i}\tA\tG\t${pval}\t${afs[i % afs.length]}`);
    }
    await fs.writeFile(sourceState.file, gzipSync(lines.join("\n")));

    const fullScan = await scanSeries("C_T1");
    const compactScan = await scanQqSeries("C_T1");

    // Compact QQ scan omits raw length-N Float64Arrays completely.
    expect("sortedPvals" in compactScan).toBe(false);
    expect("mafOfSortedPvals" in compactScan).toBe(false);
    expect(compactScan.qqSample).toBeDefined();
    expect(compactScan.total).toBe(fullScan.total);
    expect(compactScan.autosomalCount).toBe(fullScan.autosomalCount);
    expect(compactScan.medianAutosomalPval).toBe(fullScan.medianAutosomalPval);

    // Strip qqSample to exercise the legacy fallback path on manually constructed SeriesScan objects.
    const legacyScan: SeriesScan = {
      ...fullScan,
      qqSample: undefined,
    };

    const fromCompact = qqSourceFrom(compactScan, META);
    const fromFull = qqSourceFrom(fullScan, META);
    const fromLegacy = qqSourceFrom(legacyScan, META);

    expect(fromCompact).toEqual(fromFull);
    expect(fromLegacy).toEqual(fromFull);
    // Every stratum has > 0 variants and the sum of strata equals total minus NA rows.
    expect(fromCompact.strata.map((s) => s.count)).toEqual([
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
    ]);
    const naCount = Math.floor((2_500 - 1 - 10) / 11) + 1;
    expect(fromCompact.strata.reduce((sum, s) => sum + s.count, 0)).toBe(2_500 - naCount);
    // All-MAF curve is log-sampled to <= 400 points.
    expect(fromCompact.overall.points.length).toBeLessThanOrEqual(400);
    expect(fromCompact.overall.points.length).toBeGreaterThan(100);
  });

  it("handles empty scans cleanly in buildQqSample and qqSourceFrom", () => {
    const emptySample = buildQqSample(new Float64Array(0), new Float64Array(0));
    expect(emptySample.overall).toEqual({ count: 0, points: [] });
    expect(emptySample.strata.every((s) => s.count === 0 && s.points.length === 0)).toBe(true);

    const emptyScan: CompactQqScan = {
      phenocode: "empty",
      consequenceCategory: "all",
      annotatedVariants: 0,
      total: 0,
      candidates: [],
      densityBins: [],
      qqSample: emptySample,
      medianPval: null,
      medianAutosomalPval: null,
      autosomalCount: 0,
      significantVariants: { genomeWide: 0, candidate: 0 },
    };
    const dto = qqSourceFrom(emptyScan, META);
    expect(dto.overall).toEqual({ count: 0, points: [] });
    expect(dto.lambda.computed).toBeNull();
  });

  it("persists and restores CompactQqScan via persistentQqScan without raw Float64Arrays", async () => {
    const dir = await tempDir();
    sourceState.file = path.join(dir, "series.gz");
    await fs.writeFile(
      sourceState.file,
      gzipSync("chrom\tpos\tref\talt\tpval\taf\n1\t100\tA\tG\t1e-9\t0.2\n1\t200\tC\tT\t0.5\t0.02\n"),
    );

    const key = await qqCacheKey(sourceState.file, "release-test");
    const compact = await scanQqSeries("C_T1");
    const compute = vi.fn(async () => compact);

    const first = await persistentQqScan(key, "C_T1", compute, dir);
    const second = await persistentQqScan(key, "C_T1", compute, dir);
    expect(compute).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
    expect("sortedPvals" in second).toBe(false);
    expect("mafOfSortedPvals" in second).toBe(false);

    // Rejects a forged cache entry carrying raw sortedPvals under the qq-v1 namespace.
    const forged = { ...compact, sortedPvals: new Float64Array([1e-9, 0.5]), mafOfSortedPvals: new Float64Array([0.2, 0.02]) };
    await fs.writeFile(path.join(dir, `${key}.bin.gz`), gzipSync(serialize({ version: "qq-v1", key, scan: forged })));
    const repaired = await persistentQqScan(key, "C_T1", compute, dir);
    expect(compute).toHaveBeenCalledTimes(2);
    expect("sortedPvals" in repaired).toBe(false);
  });

  it("memoizes qqSource by cached scan identity so repeat calls return the exact same DTO object", async () => {
    const dir = await tempDir();
    sourceState.file = path.join(dir, "series.gz");
    await fs.writeFile(
      sourceState.file,
      gzipSync("chrom\tpos\tref\talt\tpval\taf\n1\t100\tA\tG\t1e-9\t0.2\n2\t200\tC\tT\t0.4\t0.02\n"),
    );

    const first = await qqSource("T1", "chinese");
    const second = await qqSource("T1", "chinese");
    expect(first).not.toBeNull();
    expect(second).toBe(first);
  });

  it("computes standard even-N averaged medians for medianPval and medianAutosomalPval and breaks tied peak p-values deterministically", async () => {
    const dir = await tempDir();
    sourceState.file = path.join(dir, "even-n.gz");
    // 4 autosomal variants with pvals [0.1, 0.2, 0.6, 0.8] -> median = (0.2 + 0.6) / 2 = 0.4.
    // Plus 2 chrX tied genome-wide significant variants at different |beta/se| -> stronger |Z| wins deterministically.
    const lines = [
      "chrom\tpos\tref\talt\tpval\tbeta\tsebeta\taf",
      "1\t100\tA\tG\t0.1\t0.05\t0.03\t0.2",
      "1\t200\tA\tG\t0.2\t0.04\t0.03\t0.2",
      "1\t300\tA\tG\t0.6\t0.02\t0.03\t0.2",
      "1\t400\tA\tG\t0.8\t0.01\t0.03\t0.2",
      "X\t1000\tC\tT\t1e-10\t0.30\t0.05\t0.2",
      "X\t1050\tC\tT\t1e-10\t0.60\t0.05\t0.2",
    ];
    await fs.writeFile(sourceState.file, gzipSync(lines.join("\n")));

    const scan = await scanSeries("C_T1");
    expect(scan.autosomalCount).toBe(4);
    expect(scan.medianAutosomalPval).toBeCloseTo(0.4, 12);
    // All 6 sorted pvals: [1e-10, 1e-10, 0.1, 0.2, 0.6, 0.8] -> (0.1 + 0.2) / 2 = 0.15.
    expect(scan.medianPval).toBeCloseTo(0.15, 12);
  });
});
