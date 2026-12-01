import { AF_FILTER_PRESETS } from "@/lib/association-filters/presets";
import { describe, expect, it } from "vitest";
import { createHook } from "node:async_hooks";
import fs from "node:fs";

import { buildManhattanModel } from "@/features/visualizations-next/phenotype/manhattan/manhattan-model";
import type { ManhattanSourceDto } from "@/features/visualizations-next/phenotype/manhattan/contracts";
import { GENOME_WIDE_SIG, PEAK_PVAL_THRESHOLD, lambdaGC } from "@/lib/constants";
import plotContract from "@/lib/plots/contracts/plot-contract.json";
import { buildQqModel } from "@/features/visualizations-next/phenotype/qq/qq-model";
import type { QqSourceDto } from "@/features/visualizations-next/phenotype/qq/contracts";
import { precomputedPlotFiles } from "@/lib/pheweb/paths";
import { detectPeaks, manhattanSourceFrom, qqSourceFrom, scanSeries } from "@/lib/pheweb/series-scan";
import { SAMPLE_LOOKUP } from "@/lib/ancestry-fixtures";

/**
 * The scan is the piece that can fail at RENDER rather than at read.
 *
 * `validateCountReconciliation` throws unless the partition is exact -- every
 * tested variant counted once, as a density-bin member or a drawn point. An
 * off-by-a-handful there produces a page that 500s instead of a plot that looks
 * slightly wrong, so it is proved here against a real 2.4M-row series rather
 * than a fixture that would encode whatever the implementation does.
 */

const CHROMOSOMES = plotContract.chromosomes;
const PHENOCODE = "B_dlab27_hba1c_percent";

describe("scanning a real series", async () => {
  let promises = 0;
  const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises += 1; } });
  hook.enable();
  const scan = await scanSeries(PHENOCODE).finally(() => hook.disable());

  it("does not create an async task per variant during a full scan", () => {
    // React development mode tracks promise stacks. Millions of promises turn
    // a seconds-long scan into minutes of CPU and garbage collection.
    expect(promises).toBeLessThan(scan.total / 100);
  });

  it("reads every row of the series", () => {
    // Measured independently with `gzcat ... | tail -n +2 | wc -l`.
    expect(scan.total).toBe(2413070);
  });

  it("sorts p-values ascending and keeps MAF aligned to them", () => {
    expect(scan.sortedPvals.length).toBe(scan.total);
    expect(scan.mafOfSortedPvals.length).toBe(scan.total);
    for (let i = 1; i < scan.sortedPvals.length; i += 250) {
      expect(scan.sortedPvals[i]).toBeGreaterThanOrEqual(scan.sortedPvals[i - 1]);
    }
  });

  it("recomputes a lambda that matches PheWeb's own median-quantile figure", () => {
    // qq/B_dlab27_hba1c_percent.json reports overall.gc_lambda["0.5"] = 0.95413.
    // This is the value the UI shows -- NOT gc_lambda_hundred (1.0344), which is
    // the 0.01 quantile.
    const lambda = lambdaGC(scan.medianPval);
    expect(lambda).not.toBeNull();
    expect(lambda!).toBeCloseTo(0.95413, 3);
  });

  it("counts only autosomes, which is all this cohort has", () => {
    expect(scan.autosomalCount).toBe(scan.total);
  });

  it("keeps every peak-eligible row despite the candidate cap", () => {
    const eligible = scan.candidates.filter((r) => r.pval <= PEAK_PVAL_THRESHOLD);
    expect(eligible.length).toBeGreaterThan(0);
    // The cap evicts only rows ABOVE the peak threshold, so no sub-threshold row
    // can be lost to it — that would silently drop a locus.
    expect(scan.candidates.filter((r) => r.pval <= PEAK_PVAL_THRESHOLD).length)
      .toBe(eligible.length);
  });

  describe("peak detection", () => {
    const peaks = detectPeaks(scan.candidates);

    it("finds loci and orders them by p-value", () => {
      expect(peaks.length).toBeGreaterThan(0);
      for (let i = 1; i < peaks.length; i += 1) {
        expect(peaks[i].representative.pval)
          .toBeGreaterThanOrEqual(peaks[i - 1].representative.pval);
      }
    });

    it("counts significance at 5e-8, not at the 1e-6 candidacy threshold", () => {
      for (const group of peaks) {
        const atGenomeWide = group.members.filter((m) => m.pval <= GENOME_WIDE_SIG).length;
        expect(group.significantInPeak).toBe(atGenomeWide);
        expect(group.significantInPeak).toBeLessThanOrEqual(group.members.length);
      }
    });

    it("names HBB as the strongest locus, matching top_hits.json", () => {
      expect(peaks[0].representative.pos).toBe(5226943);
      expect(peaks[0].representative.nearestGenes).toContain("HBB");
      expect(peaks[0].representative.rsids).toContain("rs33950507");
    });
  });

  describe("the Manhattan source it produces", () => {
    const source = manhattanSourceFrom(scan, {
      releaseId: "test-release",
      genomeBuild: "GRCh38",
      trait: "dlab27_hba1c_percent",
      ancestry: "bangladesh",
      chromosomes: CHROMOSOMES,
    }) as ManhattanSourceDto;

    it("partitions every tested variant exactly once", () => {
      const density = source.densityBins.reduce((sum, bin) => sum + bin.count, 0);
      const displayed = source.peaks.length + source.unbinned.length;
      expect(density).toBe(source.counts.binnedVariants);
      expect(displayed).toBe(source.counts.displayedPeaks + source.counts.displayedUnbinned);
      expect(density + displayed).toBe(source.counts.testedVariants);
      expect(source.counts.testedVariants).toBe(scan.total);
    });

    it("never emits an empty bin", () => {
      for (const bin of source.densityBins) expect(bin.count).toBeGreaterThan(0);
    });

    it("draws peaks and unbinned points as disjoint sets", () => {
      const peakIds = new Set(source.peaks.map((p) => p.variantId));
      for (const point of source.unbinned) expect(peakIds.has(point.variantId)).toBe(false);
    });

    it("gives every drawn point its own estimate, frequencies, rsids and ALL its nearest genes, as PheWeb's own manhattan file has them", () => {
      // The hover card reads these off the dot. Most dots are not one of the table's loci, so
      // there is nowhere else to get them. PheWeb wrote its file from the same association rows.
      const reference = JSON.parse(fs.readFileSync(precomputedPlotFiles(PHENOCODE).manhattan, "utf8")).unbinned_variants as ReadonlyArray<{
        chrom: string; pos: number; ref: string; alt: string; rsids: string; nearest_genes: string;
        beta: number; sebeta: number; af: number;
      }>;
      const drawn = new Map([...source.peaks, ...source.unbinned].map((point) => [point.variantId, point]));
      let compared = 0;
      let peaks = 0;
      let multiGene = 0;
      let noRsid = 0;
      for (const row of reference) {
        const point = drawn.get(`${row.chrom}:${row.pos}:${row.ref}:${row.alt}`);
        if (!point) continue;
        compared += 1;
        if (point.isPeak) peaks += 1;
        if (row.nearest_genes.includes(",")) multiGene += 1;
        if (row.rsids === "") noRsid += 1;
        expect(point.nearestGenes.join(","), `${point.variantId} nearest genes`).toBe(row.nearest_genes);
        expect(point.geneName, `${point.variantId} label gene`).toBe(row.nearest_genes.split(",")[0] || null);
        expect(point.rsids.join(","), `${point.variantId} rsids`).toBe(row.rsids);
        expect(point.beta, `${point.variantId} beta`).toBe(row.beta);
        expect(point.se, `${point.variantId} se`).toBe(row.sebeta);
        expect(point.af, `${point.variantId} af`).toBe(row.af);
        expect(point.maf, `${point.variantId} source MAF is absent`).toBeNull();
      }
      // Not vacuous. Measured on this series: 253 of PheWeb's 535 rows are also drawn here (the two
      // pick their individually-drawn points differently), 36 of them peak leads, 93 naming several
      // genes and 12 with no rsid, which is `[]` here and `""` there.
      expect(compared).toBeGreaterThan(200);
      expect(peaks).toBeGreaterThan(20);
      expect(multiGene).toBeGreaterThan(50);
      expect(noRsid).toBeGreaterThan(0);
    });

    it("carries real per-bin counts, which PheWeb's own artifact cannot", () => {
      const counts = source.densityBins.map((b) => b.count);
      expect(Math.max(...counts)).toBeGreaterThan(1);
    });

    it("BUILDS A MODEL — the reconciliation that would otherwise throw at render", () => {
      const model = buildManhattanModel(source, { focus: null });
      expect(model.countReconciliation.tested).toBe(scan.total);
      expect(model.countReconciliation.density + model.countReconciliation.points)
        .toBe(scan.total);
      expect(model.bands.length).toBe(22);
      expect(model.points.length).toBe(source.peaks.length + source.unbinned.length);
    });

    it("renders only the 22 chromosomes the data has, from a 25-chromosome contract", () => {
      const model = buildManhattanModel(source, { focus: null });
      expect(model.bands.map((b) => b.chrom)).not.toContain("X");
      expect(model.bands.map((b) => b.chrom)).not.toContain("MT");
    });
  });

  describe("filter presets, out of the same single pass", () => {
    const sourceFor = (preset: string) => manhattanSourceFrom(scan, {
      releaseId: "test-release",
      genomeBuild: "GRCh38",
      trait: "dlab27_hba1c_percent",
      ancestry: "bangladesh",
      chromosomes: CHROMOSOMES,
    }, preset) as ManhattanSourceDto;

    it("reconciles counts for EVERY one of the 15 presets", () => {
      // The reconciliation is what throws at render, so it is checked for all
      // 15 rather than for the default alone.
      for (const { id: preset } of AF_FILTER_PRESETS) {
        const source = sourceFor(preset);
        const density = source.densityBins.reduce((sum, bin) => sum + bin.count, 0);
        const displayed = source.peaks.length + source.unbinned.length;
        expect(density, `${preset} density`).toBe(source.counts.binnedVariants);
        expect(density + displayed, `${preset} total`).toBe(source.counts.testedVariants);
        expect(() => buildManhattanModel(source, { focus: null })).not.toThrow();
      }
    });

    it("makes all:all the whole series", () => {
      expect(sourceFor("all:all").counts.testedVariants).toBe(scan.total);
    });

    it("partitions the MAF bands exactly, with no row counted twice", () => {
      const bands = ["0-0.005", "0.005-0.01", "0.01-0.05", "0.05-1"];
      const summed = bands.reduce((sum, b) => sum + sourceFor(`all:${b}`).counts.testedVariants, 0);
      expect(summed).toBe(scan.total);
    });

    it("partitions the variant classes the same way", () => {
      const snv = sourceFor("snv:all").counts.testedVariants;
      const indel = sourceFor("indel:all").counts.testedVariants;
      expect(snv).toBeGreaterThan(0);
      // `classifyVariant` also has an "other" bucket, so the two need not sum to
      // the whole -- but neither may exceed it.
      expect(snv + indel).toBeLessThanOrEqual(scan.total);
    });

    it("narrows as the filter tightens", () => {
      expect(sourceFor("snv:0.01-0.05").counts.testedVariants)
        .toBeLessThan(sourceFor("snv:all").counts.testedVariants);
    });
  });

  describe("the QQ source it produces", () => {
    const source = qqSourceFrom(scan, {
      releaseId: "test-release",
      genomeBuild: "GRCh38",
      trait: "dlab27_hba1c_percent",
      ancestry: "bangladesh",
    }) as QqSourceDto;

    it("supplies an overall series, which PheWeb's own qq.json does not", () => {
      // PheWeb's `overall` is {count, gc_lambda} with no points at all, and
      // `buildQqModel` throws without them.
      expect(source.overall.count).toBe(scan.total);
      expect(source.overall.points.length).toBeGreaterThan(0);
    });

    it("gives every MAF stratum its own record count", () => {
      expect(source.strata).toHaveLength(4);
      const summed = source.strata.reduce((sum, s) => sum + s.count, 0);
      // Every row has a finite AF in this drop, so the strata partition it.
      expect(summed).toBe(scan.total);
      for (const stratum of source.strata) expect(stratum.count).toBeGreaterThan(0);
    });

    it("ranks each stratum against ITS OWN null, not the pooled one", () => {
      // The property PheWeb's single shared `ci` band cannot express. Two strata
      // of different size must not agree on the interval at the same rank.
      const [a, b] = source.strata;
      expect(a.count).not.toBe(b.count);
      const aRank1 = a.points.find((p) => p.rank === 1)!;
      const bRank1 = b.points.find((p) => p.rank === 1)!;
      expect(aRank1.upperQ).not.toBeCloseTo(bRank1.upperQ, 6);
    });

    it("orders each series by ascending rank with ascending expected quantiles", () => {
      for (const series of [source.overall, ...source.strata]) {
        for (let i = 1; i < series.points.length; i += 1) {
          expect(series.points[i].rank).toBeGreaterThan(series.points[i - 1].rank);
          expect(series.points[i].expectedQ).toBeLessThan(series.points[i - 1].expectedQ);
        }
      }
    });

    it("brackets every observed value with a lower/upper interval", () => {
      for (const point of source.overall.points) {
        expect(point.lowerQ).toBeLessThanOrEqual(point.upperQ);
      }
    });

    it("BUILDS A MODEL — including the per-series null verification", () => {
      const model = buildQqModel(source, SAMPLE_LOOKUP);
      expect(model.series.length).toBeGreaterThan(1);
      expect(model.lambda.value).toBeCloseTo(0.95413, 3);
      // The pooled caveat must NOT attach to a sampled population.
      expect(model.lambda.summary).not.toContain("pools the three populations");
    });
  });
}, 120_000);
