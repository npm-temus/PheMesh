import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  aggregateAuditRecords,
  formatAuditMarkdown,
  parseAuditArgs,
  parseLocusManifestText,
} from "../scripts/audit-500-loci.mjs";
import {
  evaluateSusieCalibration,
  formatCalibrationMarkdown,
  parseSusieCredibleSets,
} from "../scripts/calibrate-susie.mjs";

describe("500-locus empirical audit harness helpers", () => {
  it("parses the curated seed locus manifest and validates CLI arguments", () => {
    const raw = fs.readFileSync(path.join(process.cwd(), "benchmarks/loci/seed-loci.json"), "utf8");
    const loci = parseLocusManifestText(raw, "seed-loci.json");
    expect(loci).toHaveLength(10);
    expect(loci.filter((l: { discoveryAncestry: string }) => l.discoveryAncestry === "European")).toHaveLength(5);
    expect(loci.filter((l: { discoveryAncestry: string }) => l.discoveryAncestry === "East Asian")).toHaveLength(5);

    const parsedTsv = parseLocusManifestText(
      "locusId\tdiscoveryAncestry\tgene\trsid\tchrom\tpos38\tref\talt\ttraitQuery\n" +
        "EUR-001\tEuropean\tTCF7L2\trs7903146\t10\t112998590\tC\tT\ttype 2 diabetes\n",
      "manifest.tsv",
    );
    expect(parsedTsv).toHaveLength(1);
    expect(parsedTsv[0]).toMatchObject({ locusId: "EUR-001", pos38: 112998590 });

    expect(parseAuditArgs(["--dry-run", "--limit", "5", "--concurrency", "4"])).toMatchObject({
      dryRun: true,
      limit: 5,
      concurrency: 4,
    });
    expect(() => parseAuditArgs(["--concurrency", "20"])).toThrow(/between 1 and 8/);
  });

  it("aggregates harmonization failure modes, liftover rescues, coloc gates, and 5-state transferability into Markdown", () => {
    const summary = aggregateAuditRecords([
      {
        locusId: "EUR-001",
        discoveryAncestry: "European",
        liftoverRescueCount: 3,
        compareSummary: {
          visibleRowCount: 10,
          flippedCount: 2,
          strandCount: 0,
          palindromicCount: 0,
          palindromicAmbiguousCount: 0,
          strandFlipSuspectedCount: 0,
          incompatibleCount: 0,
          unplottedScaleCount: 1,
          mixedScales: true,
          overlapCount: 2,
        },
        coloc: { status: "ok", verdict: "colocalized_h4", flags: [], csNarrowingFactor: { vsMinSingleCs: 4.0 } },
        misHeterogeneity: [
          {
            scale: "log_odds",
            dfWithin: 2,
            i2Within: 0.12,
            dfBetween: 1,
            i2Between: 0.78,
            tau2PauleMandel: 0.004,
            eafVsBeta: { eafDispersionShare: 0.72, betaDispersionShare: 0.28 },
          },
        ],
        transferability: { state: "direct_replication" },
        cohortTelemetry: [
          { datasetId: "finngen-r13", status: "ready", elapsedMs: 320, error: null },
          { datasetId: "tpmi", status: "slow", elapsedMs: 12000, error: "timeout" },
        ],
        sourceReceipts: [{ sourceId: "a" }, { sourceId: "b" }],
      },
      {
        locusId: "EAS-001",
        discoveryAncestry: "East Asian",
        liftoverRescueCount: 2,
        compareSummary: {
          visibleRowCount: 8,
          flippedCount: 0,
          strandCount: 0,
          palindromicCount: 4,
          palindromicAmbiguousCount: 1,
          strandFlipSuspectedCount: 1,
          incompatibleCount: 0,
          unplottedScaleCount: 2,
          mixedScales: true,
          overlapCount: 1,
        },
        coloc: { status: "ok", verdict: "distinct_signals_h3", flags: ["MULTI_SIGNAL_WARNING"], csNarrowingFactor: { vsMinSingleCs: 2.0 } },
        misHeterogeneity: [
          {
            scale: "log_odds",
            dfWithin: 1,
            i2Within: 0.20,
            dfBetween: 1,
            i2Between: 0.90,
            tau2PauleMandel: 0.012,
            eafVsBeta: { eafDispersionShare: 0.56, betaDispersionShare: 0.44 },
          },
        ],
        transferability: { state: "ld_hitchhiking_distinct" },
        sourceReceipts: [{ sourceId: "c" }],
      },
    ]);

    expect(summary).toMatchObject({
      lociAudited: 2,
      eurLoci: 1,
      easLoci: 1,
      lociWithAnyFlip: 1,
      lociWithPalindromicTrap: 1,
      totalStrandFlipSuspectedRows: 1,
      totalLiftoverRescues: 5,
      colocH4Count: 1,
      colocH3Count: 1,
      colocMultiSignal: 1,
      totalSourceReceipts: 3,
    });
    expect(summary.transferabilityCounts).toMatchObject({
      direct_replication: 1,
      ld_hitchhiking_distinct: 1,
    });
    expect(summary.medians).toMatchObject({
      misI2WithinPct: 16,
      misI2BetweenPct: 84,
      misTau2PauleMandel: 0.008,
      misEafDispersionSharePct: 64,
      misBetaDispersionSharePct: 36,
      csNarrowingRatio: 3,
    });

    const md = formatAuditMarkdown(summary, { generatedAt: "2026-11-29T12:00:00Z" });
    expect(md).toContain("# PheMesh Federated Biobank Empirical Workload Summary");
    expect(md).toContain("| Loci with palindromic allele check (ambiguous or STRAND_FLIP_SUSPECTED) | 1 / 2 | 50.0 |");
    expect(md).toContain("| Transferability: LD hitchhiking / distinct causal | 1 |");
    expect(md).toContain("| MIS between-ancestry heterogeneity (I²_between) | 84.0% |");
    expect(md).toContain("| Joint 95% credible-set narrowing ratio (vs smaller single CS) | 3.00× |");
  });
});

describe("SuSiE fine-mapping calibration harness helpers", () => {
  it("parses FinnGen/BBJ SuSiE CS TSVs and computes narrowing ratios, PIP concordance, and empirical containment", () => {
    const susieTsv = [
      "locus_id\tchrom\tpos\tref\talt\tpip\tcs_size",
      "L1\t10\t112998590\tC\tT\t0.96\t2",
      "L1\t10\t112998690\tG\tA\t0.03\t2",
      "L2\t1\t55039974\tG\tT\t0.82\t3",
    ].join("\n");
    const susieEntries = parseSusieCredibleSets(susieTsv, "tsv");
    expect(susieEntries).toHaveLength(3);
    expect(susieEntries[0]).toMatchObject({ variantId: "10:112998590:C:T", pip: 0.96 });

    const report = evaluateSusieCalibration(
      [
        {
          locusId: "L1",
          minSingleCsSize: 4,
          referenceSusieTopVariantId: "10:112998590:C:T",
          jointCs: [
            { variantId: "10:112998590:C:T", pip: 0.95 },
            { variantId: "10:112998690:G:A", pip: 0.04 },
          ],
        },
        {
          locusId: "L2",
          minSingleCsSize: 6,
          referenceSusieTopVariantId: "1:55039974:G:T",
          jointCs: [{ variantId: "1:55039974:G:T", pip: 0.91 }],
        },
      ],
      susieEntries,
    );

    expect(report.lociEvaluated).toBe(2);
    expect(report.matchedPipPairs).toBe(3);
    expect(report.medianNarrowingRatio).toBe(4);
    expect(report.pipPearsonR).toBeGreaterThan(0.95);
    expect(report.containmentPipGe05).toEqual({ captured: 2, total: 2, ratePct: 100 });
    expect(report.containmentPipGe09).toEqual({ captured: 1, total: 1, ratePct: 100 });

    const md = formatCalibrationMarkdown(report, { generatedAt: "2026-11-29T12:00:00Z" });
    expect(md).toContain("4.00×");
    expect(md).toContain("2/2 (100.0%)");
  });

  it("consumes audit-500-loci.mjs NDJSON records directly with window-based SuSiE matching and SNV REF/ALT swap tolerance", () => {
    // FinnGen-style TSV with single `v` column (`chr10:112998590:T:C` with swapped REF/ALT relative to PheMesh)
    // and FinnGen R13 `.SUSIE.snp.filter.tsv` `cs_specific_prob` column name.
    const finngenStyleTsv = [
      "region\tv\tcs_specific_prob\tcs_size",
      "chr10:112748590-113248590\tchr10:112998590:T:C\t0.94\t2",
      "chr10:112748590-113248590\tchr10:112998690:G:A\t0.04\t2",
    ].join("\n");
    const entries = parseSusieCredibleSets(finngenStyleTsv, "tsv");
    expect(entries[0]).toMatchObject({ variantId: "10:112998590:T:C", chrom: "10", pos: 112998590 });

    // Raw record emitted by `scripts/audit-500-loci.mjs` (nested under `rec.coloc`, no manual `referenceSusieTopVariantId`).
    const auditRecord = {
      locusId: "EUR-001",
      coloc: {
        status: "ok",
        window: { chrom: "10", start: 112_748_590, end: 113_248_590, centerPos: 112_998_590, windowKb: 500 },
        cohort1CsSize: 5,
        cohort2CsSize: 4,
        minSingleCsSize: 4,
        jointCs: [
          { variantId: "10:112998590:C:T", chrom: "10", pos: 112_998_590, ref: "C", alt: "T", rsid: "rs7903146", pip: 0.96, cumPip: 0.96 },
          { variantId: "10:112998690:G:A", chrom: "10", pos: 112_998_690, ref: "G", alt: "A", rsid: null, pip: 0.03, cumPip: 0.99 },
        ],
      },
    };
    const skippedRecord = {
      locusId: "EUR-002",
      coloc: { status: "coverage_gate_failed", jointCs: [] },
    };

    const report = evaluateSusieCalibration([auditRecord, skippedRecord], entries);
    expect(report.lociEvaluated).toBe(1);
    expect(report.matchedPipPairs).toBe(2);
    expect(report.medianNarrowingRatio).toBe(2);
    expect(report.containmentPipGe05).toEqual({ captured: 1, total: 1, ratePct: 100 });
    expect(report.containmentPipGe09).toEqual({ captured: 1, total: 1, ratePct: 100 });

    // Pleiotropic SNP scoping: two different traits at the same SNP do not collide when trait/locusKey matches.
    const pleioTsv = [
      "trait\tchrom\tpos\tref\talt\tpip",
      "E4_DM2\t2\t27508073\tT\tC\t0.15",
      "Serum_TG\t2\t27508073\tT\tC\t0.98",
      "E4_DM2\t2\t27508173\tG\tA\t0.80",
    ].join("\n");
    const pleioEntries = parseSusieCredibleSets(pleioTsv, "tsv");
    const pleioReport = evaluateSusieCalibration(
      [
        {
          locusId: "GCKR-T2D",
          discoveryTrait: "E4_DM2",
          coloc: {
            status: "ok",
            window: { chrom: "2", start: 27_258_073, end: 27_758_073 },
            jointCs: [
              { variantId: "2:27508073:T:C", chrom: "2", pos: 27_508_073, ref: "T", alt: "C", pip: 0.12 },
              { variantId: "2:27508173:G:A", chrom: "2", pos: 27_508_173, ref: "G", alt: "A", pip: 0.85 },
            ],
          },
        },
      ],
      pleioEntries,
    );
    // Scoped to E4_DM2: (0.12 vs 0.15) and (0.85 vs 0.80) -> Pearson r = 1.0 (not distorted by Serum_TG's 0.98!).
    expect(pleioReport.pipPearsonR).toBeCloseTo(1, 3);
    expect(pleioReport.containmentPipGe05).toEqual({ captured: 1, total: 1, ratePct: 100 });
    expect(pleioReport.containmentPipGe09).toBeNull();

    // Unmatched trait in a trait-scoped SuSiE table must NOT fall back to another trait by default!
    const blockedPleio = evaluateSusieCalibration(
      [
        {
          locusId: "GCKR-OTHER",
          discoveryTrait: "UNMATCHED_TRAIT",
          coloc: {
            status: "ok",
            window: { chrom: "2", start: 27_258_073, end: 27_758_073 },
            jointCs: [{ variantId: "2:27508073:T:C", chrom: "2", pos: 27_508_073, ref: "T", alt: "C", pip: 0.90 }],
          },
        },
      ],
      pleioEntries,
    );
    expect(blockedPleio.matchedPipPairs).toBe(0);
    expect(blockedPleio.unscopedFallbackBlocked).toBeGreaterThanOrEqual(1);
  });
});
