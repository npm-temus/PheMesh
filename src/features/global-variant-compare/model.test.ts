import { describe, expect, it } from "vitest";
import type { CohortAssociationCandidate, CohortVariantResult } from "./contracts";
import {
  buildDelimitedCompareDocument,
  buildDelimitedCompareRows,
  buildGlobalForestSvgMarkup,
  buildJsonCompareDocument,
  compareExportFilename,
  GLOBAL_COMPARE_EXPORT_COLUMNS,
} from "./export";
import {
  buildAlignedCompareModel,
  DEFAULT_COMPARE_FILTERS,
  filterCohortAssociations,
  suggestTraitChips,
  type CohortCompareInput,
} from "./model";
import { globalVariantCompareHref, isComparableVariantQuery, parseCompareQuery } from "./query";

function makeAssoc(patch: Partial<CohortAssociationCandidate> = {}): CohortAssociationCandidate {
  const phenocode = patch.phenocode ?? "250.2";
  const stratumId = patch.stratumId ?? "study-cohort";
  return {
    key: `${phenocode}::${stratumId}`,
    phenocode,
    label: "Type 2 diabetes",
    category: "Endocrine",
    stratumId,
    stratumLabel: "Study cohort",
    pooled: false,
    pval: 1e-80,
    atFloor: false,
    beta: 0.32,
    se: 0.015,
    af: 0.29,
    caseAf: null,
    controlAf: null,
    maf: null,
    samples: 400_000,
    cases: 25_000,
    controls: 375_000,
    consequence: "intron_variant",
    effectScale: "log_odds",
    phenoHref: `/datasets/ukb-topmed/pheno/${phenocode}`,
    ...patch,
  };
}

function makeCohort(patch: Partial<CohortVariantResult> = {}): CohortVariantResult {
  const datasetId = patch.datasetId ?? "ukb-topmed";
  const assoc = patch.associations ?? [makeAssoc()];
  return {
    datasetId,
    datasetName: "UK Biobank TOPMed-imputed",
    shortName: "UKB TOPMed",
    ancestryGroup: "European",
    modality: "EHR & Disease",
    genomeBuild: "GRCh38",
    apiLabel: "PheWeb 1",
    cohortLabel: "White British (EUR)",
    binaryEffectScale: "log_odds",
    participants: "~400,000",
    dataUsageUrl: "https://pheweb.org/UKB-TOPMed/about",
    homeHref: `/datasets/${datasetId}`,
    status: "ready",
    resolutionMethod: "rsid_autocomplete",
    variant: {
      variantId: "10:112998590:C:T",
      chrom: "10",
      pos: 112998590,
      ref: "C",
      alt: "T",
      rsids: ["rs7903146"],
      geneName: "TCF7L2",
      consequence: "intron_variant",
      variantHref: `/datasets/${datasetId}/variant/10%3A112998590%3AC%3AT`,
    },
    strata: [{ id: "study-cohort", label: "White British (EUR)", pooled: false }],
    associations: assoc,
    totalAssociations: assoc.length,
    retrievedAt: "2026-11-25T14:00:00.000Z",
    elapsedMs: 120,
    ...patch,
  };
}

describe("parseCompareQuery and URL builders", () => {
  it("parses rsIDs and canonicalizes variant IDs with build selection", () => {
    expect(parseCompareQuery("  RS7903146 ")).toEqual({
      ok: true,
      query: { kind: "rsid", rsid: "rs7903146", raw: "RS7903146" },
    });
    expect(parseCompareQuery("chr10-114758349-c-t", "hg19")).toEqual({
      ok: true,
      query: {
        kind: "variant_id",
        variant: { chrom: "10", pos: 114758349, ref: "C", alt: "T" },
        canonicalId: "10:114758349:C:T",
        requestedBuild: "GRCh37",
        raw: "chr10-114758349-c-t",
      },
    });
    expect(parseCompareQuery("TCF7L2").ok).toBe(false);
    expect(parseCompareQuery("").ok).toBe(false);
    expect(isComparableVariantQuery("rs671")).toBe(true);
    expect(isComparableVariantQuery("type 2 diabetes")).toBe(false);
    expect(globalVariantCompareHref({ q: "rs7903146", trait: "diabetes" })).toBe(
      "/variants/compare?q=rs7903146&trait=diabetes",
    );
  });
});

describe("buildAlignedCompareModel", () => {
  it("aligns matched, flipped, and excluded palindromic/incompatible cohorts, detects mixed scales and overlaps, and computes global EAF range", () => {
    const ukb = makeCohort({
      datasetId: "ukb-topmed",
      shortName: "UKB TOPMed",
      ancestryGroup: "European",
    });
    const ukbSaige = makeCohort({
      datasetId: "ukb-saige",
      datasetName: "UK Biobank HRC-imputed",
      shortName: "UKB HRC",
      genomeBuild: "GRCh37",
      variant: {
        variantId: "10:114758349:T:C",
        chrom: "10",
        pos: 114758349,
        ref: "T",
        alt: "C",
        rsids: ["rs7903146"],
        geneName: "TCF7L2",
        consequence: "intron_variant",
        variantHref: "/datasets/ukb-saige/variant/10%3A114758349%3AT%3AC",
      },
      associations: [
        makeAssoc({
          phenocode: "250.2",
          beta: -0.30,
          se: 0.018,
          af: 0.72,
          pval: 1e-70,
          effectScale: "log_odds",
        }),
      ],
    });
    const bbj = makeCohort({
      datasetId: "bbj",
      datasetName: "BioBank Japan PheWeb",
      shortName: "BioBank Japan",
      ancestryGroup: "East Asian",
      genomeBuild: "GRCh37",
      binaryEffectScale: null,
      variant: {
        variantId: "10:114758349:C:T",
        chrom: "10",
        pos: 114758349,
        ref: "C",
        alt: "T",
        rsids: ["rs7903146"],
        geneName: "TCF7L2",
        consequence: "intron_variant",
        variantHref: "/datasets/bbj/variant/10%3A114758349%3AC%3AT",
      },
      associations: [
        makeAssoc({
          phenocode: "HbA1c",
          label: "HbA1c",
          beta: 0.08,
          se: 0.01,
          af: 0.032,
          pval: 5e-18,
          cases: null,
          controls: null,
          samples: 93_000,
          effectScale: "quantitative",
        }),
      ],
    });
    const mismatch = makeCohort({
      datasetId: "qgp",
      shortName: "Qatar QGP",
      ancestryGroup: "Middle Eastern",
      genomeBuild: "GRCh37",
      variant: {
        variantId: "10:114758349:C:A",
        chrom: "10",
        pos: 114758349,
        ref: "C",
        alt: "A",
        rsids: ["rs7903146"],
        geneName: "TCF7L2",
        consequence: null,
        variantHref: "/datasets/qgp/variant/10%3A114758349%3AC%3AA",
      },
      associations: [
        makeAssoc({
          phenocode: "Glucose",
          label: "Fasting glucose",
          beta: 0.15,
          se: 0.05,
          af: 0.12,
          pval: 0.002,
          cases: null,
          controls: null,
          samples: 6000,
          effectScale: "quantitative",
        }),
      ],
    });

    const model = buildAlignedCompareModel(
      [ukb, ukbSaige, bbj, mismatch],
      { ref: "C", alt: "T" },
      DEFAULT_COMPARE_FILTERS,
    );

    expect(model.summary.readyCount).toBe(4);
    expect(model.summary.plottedRowCount).toBe(3);
    expect(model.summary.plottedCohortCount).toBe(3);
    expect(model.summary.alignedCount).toBe(2);
    expect(model.summary.flippedCount).toBe(1);
    expect(model.summary.incompatibleCount).toBe(1);
    expect(model.summary.positiveBetaCount).toBe(3);
    expect(model.summary.negativeBetaCount).toBe(0);
    expect(model.summary.mixedScales).toBe(true);
    expect(model.summary.overlaps.map((o) => o.id)).toEqual(["ukb"]);
    expect(model.summary.eafRange).toEqual({
      min: 0.032,
      max: 0.29,
      minCohort: "BioBank Japan",
      maxCohort: "UKB TOPMed",
    });

    const flippedRow = model.rows.find((r) => r.cohort.datasetId === "ukb-saige")!;
    expect(flippedRow.aligned.alignedBeta).toBe(0.30);
    expect(flippedRow.aligned.alignedAf).toBeCloseTo(0.28, 6);

    const excludedRow = model.rows.find((r) => r.cohort.datasetId === "qgp")!;
    expect(excludedRow.plotPoint).toBeNull();
    expect(excludedRow.plotExclusionReason).toContain("Allele mismatch");

    // In OR mode, only confirmed log_odds cohorts plot; quantitative BBJ is excluded cleanly.
    const orModel = buildAlignedCompareModel(
      [ukb, ukbSaige, bbj],
      { ref: "C", alt: "T" },
      { ...DEFAULT_COMPARE_FILTERS, metric: "or" },
    );
    expect(orModel.scale.metric).toBe("or");
    expect(orModel.scale.nullValue).toBe(1);
    expect(orModel.rows.find((r) => r.cohort.datasetId === "ukb-topmed")!.plotPoint).toBeCloseTo(Math.exp(0.32), 6);
    expect(orModel.rows.find((r) => r.cohort.datasetId === "bbj")!.plotPoint).toBeNull();
  });

  it("matches clinical synonyms transparently across biobanks and supports multi-stratum expansion", () => {
    const finngenRows = [
      makeAssoc({ phenocode: "E4_DM2", label: "Type 2 diabetes", pval: 1e-120 }),
      makeAssoc({ phenocode: "I9_HYPTENS", label: "Hypertension", pval: 0.4 }),
    ];
    expect(filterCohortAssociations(finngenRows, "diabetes").map((r) => r.phenocode)).toEqual(["E4_DM2"]);
    expect(filterCohortAssociations(finngenRows, "t2d").map((r) => r.phenocode)).toEqual(["E4_DM2"]);

    const localCohort = makeCohort({
      datasetId: "local",
      shortName: "Local",
      ancestryGroup: "Unverified",
      strata: [
        { id: "chinese", label: "Chinese", pooled: false },
        { id: "malay", label: "Malay", pooled: false },
      ],
      associations: [
        makeAssoc({ phenocode: "T2D", label: "Type 2 diabetes", stratumId: "chinese", stratumLabel: "Chinese", pval: 1e-15, beta: 0.28, af: 0.03 }),
        makeAssoc({ phenocode: "T2D", label: "Type 2 diabetes", stratumId: "malay", stratumLabel: "Malay", pval: 1e-6, beta: 0.24, af: 0.05 }),
      ],
    });

    const collapsed = buildAlignedCompareModel([localCohort], { ref: "C", alt: "T" }, DEFAULT_COMPARE_FILTERS);
    expect(collapsed.rows).toHaveLength(1);

    const expanded = buildAlignedCompareModel(
      [localCohort],
      { ref: "C", alt: "T" },
      { ...DEFAULT_COMPARE_FILTERS, expandStrata: true },
    );
    expect(expanded.rows).toHaveLength(2);
    expect(expanded.rows.map((r) => r.association.stratumId)).toEqual(["chinese", "malay"]);
    expect(expanded.summary.plottedCohortCount).toBe(1);
    expect(expanded.summary.visibleRowCount).toBe(2);
  });

  it("prioritizes native single-ancestry traits over embedded European/meta-analysis traits and primary diabetes endpoints over secondary subtypes", () => {
    const bbj = makeCohort({
      datasetId: "bbj",
      datasetName: "BioBank Japan PheWeb",
      shortName: "BioBank Japan",
      ancestryGroup: "East Asian",
      genomeBuild: "GRCh37",
      binaryEffectScale: null,
      associations: [
        makeAssoc({
          phenocode: "T2D_EUR_Suzuki2024",
          label: "Type 2 diabetes (European meta-analysis; Suzuki2024)",
          pval: 1e-300,
          beta: 0.28,
          af: 0.28,
          effectScale: "binary_unconfirmed",
        }),
        makeAssoc({
          phenocode: "T2D",
          label: "Type 2 diabetes",
          pval: 2.4e-47,
          beta: 0.24,
          af: 0.036,
          effectScale: "binary_unconfirmed",
        }),
      ],
    });

    const finngen = makeCohort({
      datasetId: "finngen-r13",
      datasetName: "FinnGen R13",
      shortName: "FinnGen R13",
      ancestryGroup: "European",
      associations: [
        makeAssoc({
          phenocode: "KELA_DIAB_INSUL_EXMORE",
          label: "Diabetes, insulin treatment (Kela reimbursement)",
          pval: 9.4e-287,
          beta: 0.26,
          af: 0.201,
          effectScale: "log_odds",
        }),
        makeAssoc({
          phenocode: "E4_DM2",
          label: "Type 2 diabetes",
          pval: 1e-240,
          beta: 0.29,
          af: 0.201,
          effectScale: "log_odds",
        }),
      ],
    });

    const mvp = makeCohort({
      datasetId: "finngen-mvp-ukbb",
      datasetName: "FinnGen-MVP-UKBB Meta-Analysis",
      shortName: "FinnGen-MVP-UKBB",
      ancestryGroup: "Multi-ancestry",
      associations: [
        makeAssoc({
          phenocode: "T1D_WIDE",
          label: "Type 1 diabetes, wide definition",
          pval: 2.5e-127,
          beta: 0.194,
          af: 0.201,
          effectScale: "log_odds",
        }),
      ],
    });

    // Under broad "diabetes", BBJ picks its native East Asian T2D (not EUR meta-analysis)
    // and FinnGen R13 picks canonical Type 2 diabetes over insulin-reimbursement proxy.
    const diabetesModel = buildAlignedCompareModel(
      [bbj, finngen, mvp],
      { ref: "C", alt: "T" },
      { ...DEFAULT_COMPARE_FILTERS, traitFilter: "diabetes" },
    );
    const bbjRow = diabetesModel.rows.find((r) => r.cohort.datasetId === "bbj")!;
    expect(bbjRow.association.phenocode).toBe("T2D");
    expect(bbjRow.externalMetaTrait).toBe(false);
    expect(bbjRow.matchingAssociations.map((a) => a.phenocode)).toEqual([
      "T2D",
      "T2D_EUR_Suzuki2024",
    ]);

    const finngenRow = diabetesModel.rows.find((r) => r.cohort.datasetId === "finngen-r13")!;
    expect(finngenRow.association.phenocode).toBe("E4_DM2");

    // Binary-only mix has log_odds + binary_unconfirmed and ZERO quantitative rows.
    expect(diabetesModel.summary.mixedScales).toBe(true);
    expect(diabetesModel.summary.hasLogOddsRows).toBe(true);
    expect(diabetesModel.summary.hasBinaryUnconfirmedRows).toBe(true);
    expect(diabetesModel.summary.hasQuantitativeRows).toBe(false);

    // Explicit override to BBJ's EUR meta-analysis still works and flags `externalMetaTrait`.
    const overridden = buildAlignedCompareModel(
      [bbj],
      { ref: "C", alt: "T" },
      {
        ...DEFAULT_COMPARE_FILTERS,
        traitFilter: "diabetes",
        overrides: { bbj: "T2D_EUR_Suzuki2024::study-cohort" },
      },
    );
    expect(overridden.rows[0].association.phenocode).toBe("T2D_EUR_Suzuki2024");
    expect(overridden.rows[0].externalMetaTrait).toBe(true);

    // Explicit "type 2 diabetes" / "t2d" query excludes Type 1 diabetes cleanly.
    const t2dOnly = buildAlignedCompareModel(
      [bbj, finngen, mvp],
      { ref: "C", alt: "T" },
      { ...DEFAULT_COMPARE_FILTERS, traitFilter: "type 2 diabetes" },
    );
    expect(t2dOnly.rows.map((r) => r.cohort.datasetId)).toEqual(["bbj", "finngen-r13"]);
    expect(t2dOnly.unmatchedTraitCohorts.map((u) => u.cohort.datasetId)).toEqual([
      "finngen-mvp-ukbb",
    ]);
  });

  it("produces formula-safe TSV/CSV exports and standalone publication SVG with provenance", () => {
    const parsed = parseCompareQuery("rs7903146");
    if (!parsed.ok) throw new Error("expected valid query");

    const cohort = makeCohort({
      associations: [
        makeAssoc({
          phenocode: "250.2",
          label: "=HYPERLINK(\"http://evil\",\"Type 2 diabetes\")",
          beta: -0.25,
          se: 0.02,
          af: 0.29,
        }),
      ],
    });
    const model = buildAlignedCompareModel([cohort], { ref: "C", alt: "T" }, DEFAULT_COMPARE_FILTERS);

    const tsv = buildDelimitedCompareDocument({
      query: parsed.query,
      targetOrientation: { ref: "C", alt: "T" },
      rows: model.rows,
      snapshotId: "global-v2-abc123",
      format: "tsv",
    });
    const delimitedRows = buildDelimitedCompareRows({
      query: parsed.query,
      targetOrientation: { ref: "C", alt: "T" },
      rows: model.rows,
      snapshotId: "global-v2-abc123",
    });
    expect([...GLOBAL_COMPARE_EXPORT_COLUMNS]).toEqual(Object.keys(delimitedRows[0]));

    const lines = tsv.trim().split("\r\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("aligned_beta\tse\tci95_low\tci95_high");
    expect(lines[0]).toContain("release_id\tresolution_method\tlifted_from_build\tlifted_source_variant_id");
    // Formula string cell is neutralized with a leading apostrophe, while numeric -0.25 stays numeric!
    expect(lines[1]).toContain("\"'=HYPERLINK");
    expect(lines[1]).toContain("\t-0.25\t-0.25\t0.02\t");
    expect(lines[1]).toContain("global-v2-abc123");

    const jsonDoc = JSON.parse(
      buildJsonCompareDocument({
        query: parsed.query,
        targetOrientation: { ref: "C", alt: "T" },
        rows: model.rows,
        cohorts: [
          makeCohort({
            datasetId: "local",
            shortName: "Local",
            ancestryGroup: "Unverified",
            releaseId: "pheweb-manifest-v1-local",
            releaseKind: "manifest",
            resolutionMethod: "lifted_coordinate",
            liftover: {
              fromBuild: "GRCh37",
              toBuild: "GRCh38",
              sourceVariantId: "10:114758349:C:T",
              liftedVariantId: "10:112998590:C:T",
              strand: "+",
              chain: "hg19ToHg38.primary",
            },
            sources: [
              {
                sourceId: "local:release/matrix.tsv.gz",
                contentDigest: "deadbeef",
                retrievedAt: "2026-11-26T00:00:00.000Z",
                identityKind: "content",
              },
            ],
          }),
        ],
        summary: {
          ...model.summary,
          ancestryGroups: ["Unverified", ...model.summary.ancestryGroups],
        },
        filters: DEFAULT_COMPARE_FILTERS,
        metric: "beta",
        snapshotId: "global-v2-abc123",
        localReleaseId: "pheweb-manifest-v1-local",
        localReleaseKind: "manifest",
        sources: [
          {
            sourceId: "local:release/matrix.tsv.gz",
            contentDigest: "deadbeef",
            retrievedAt: "2026-11-26T00:00:00.000Z",
            identityKind: "content",
          },
        ],
        bridgedRsid: null,
        liftover: null,
        queriedAt: "2026-11-26T00:00:00.000Z",
        completedAt: "2026-11-26T00:00:01.000Z",
      }),
    );
    expect(jsonDoc.schemaVersion).toBe("pheweb-global-variant-compare-export-v1");
    expect(jsonDoc.snapshotId).toBe("global-v2-abc123");
    expect(jsonDoc.provenance.localReleaseId).toBe("pheweb-manifest-v1-local");
    expect(jsonDoc.provenance.sources).toHaveLength(1);
    expect(jsonDoc.provenance.cohorts[0].ancestryGroup).toBe("Local");
    expect(jsonDoc.provenance.cohorts[0].ancestryGroup).not.toBe("Unverified");
    expect(jsonDoc.summary.ancestryGroups).toContain("Local");
    expect(jsonDoc.summary.ancestryGroups).not.toContain("Unverified");
    expect(compareExportFilename(parsed.query, "json")).toBe("global-20-biobank-rs7903146.json");

    const liftedCohort = makeCohort({
      datasetId: "bbj",
      shortName: "BioBank Japan",
      genomeBuild: "GRCh37",
      resolutionMethod: "lifted_coordinate",
      liftover: {
        fromBuild: "GRCh38",
        toBuild: "GRCh37",
        sourceVariantId: "10:112998590:C:T",
        liftedVariantId: "10:114758349:C:T",
        strand: "+",
        chain: "hg38ToHg19.primary",
      },
      variant: {
        variantId: "10:114758349:C:T",
        chrom: "10",
        pos: 114758349,
        ref: "C",
        alt: "T",
        rsids: [],
        geneName: "TCF7L2",
        consequence: null,
        variantHref: "/datasets/bbj/variant/10%3A114758349%3AC%3AT",
      },
      associations: [makeAssoc()],
    });
    const liftedModel = buildAlignedCompareModel([liftedCohort], { ref: "C", alt: "T" }, DEFAULT_COMPARE_FILTERS);
    const svg = buildGlobalForestSvgMarkup({
      query: parsed.query,
      targetOrientation: { ref: "C", alt: "T" },
      rows: liftedModel.rows,
      scale: liftedModel.scale,
      summary: liftedModel.summary,
      metric: "beta",
      traitFilter: "diabetes",
      snapshotId: "global-v2-abc123",
      localReleaseId: "pheweb-manifest-v1-local",
      queriedAt: "2026-11-25T14:00:00.000Z",
    });
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain("Cross-Biobank Allele-Aligned Forest Plot — rs7903146");
    expect(svg).toContain("Effect allele: T (Ref C → Alt T)");
    expect(svg).toContain("Snapshot global-v2-abc123");
    expect(svg).toContain("Local release pheweb-manifest-v1-local");
    expect(svg).toContain("LIFT=GRCh38↔GRCh37 lifted");
    expect(compareExportFilename(parsed.query, "svg")).toBe("global-20-biobank-rs7903146.svg");
  });

  it("supports displayFlipped palindromic SNVs, flags BBJ external-meta overlap, winsorizes extreme outliers, and formats tiny OR CI bounds cleanly", () => {
    const palA = makeCohort({
      datasetId: "ukb-topmed",
      variant: {
        variantId: "1:100:A:T",
        chrom: "1",
        pos: 100,
        ref: "A",
        alt: "T",
        rsids: ["rs123"],
        geneName: "GENE1",
        consequence: "missense_variant",
        variantHref: "/datasets/ukb-topmed/variant/1%3A100%3AA%3AT",
      },
      associations: [makeAssoc({ beta: 0.4, se: 0.05, af: 0.2 })],
    });
    const palSwapped = makeCohort({
      datasetId: "bbj",
      shortName: "BioBank Japan",
      ancestryGroup: "East Asian",
      variant: {
        variantId: "1:100:T:A",
        chrom: "1",
        pos: 100,
        ref: "T",
        alt: "A",
        rsids: ["rs123"],
        geneName: "GENE1",
        consequence: "missense_variant",
        variantHref: "/datasets/bbj/variant/1%3A100%3AT%3AA",
      },
      associations: [makeAssoc({ beta: -0.4, se: 0.05, af: 0.8 })],
    });

    const flippedPal = buildAlignedCompareModel([palA, palSwapped], { ref: "A", alt: "T" }, DEFAULT_COMPARE_FILTERS, {
      displayFlipped: true,
    });
    expect(flippedPal.summary.plottedCohortCount).toBe(1);
    const flippedMatched = flippedPal.rows.find((r) => r.cohort.datasetId === "ukb-topmed")!;
    const flippedSwapped = flippedPal.rows.find((r) => r.cohort.datasetId === "bbj")!;
    expect(flippedMatched.aligned.alignedBeta).toBe(-0.4);
    expect(flippedMatched.aligned.alignedAf).toBeCloseTo(0.8, 6);
    expect(flippedSwapped.plotPoint).toBeNull();
    expect(flippedSwapped.aligned.classification.status).toBe("palindromic_ambiguous");

    // BBJ external EUR meta-analysis overlap warning when paired with UKB.
    const bbjEur = makeCohort({
      datasetId: "bbj",
      shortName: "BioBank Japan",
      ancestryGroup: "East Asian",
      associations: [
        makeAssoc({
          phenocode: "T2D_EUR_Suzuki2024",
          label: "Type 2 diabetes (European meta-analysis)",
          beta: 0.28,
          se: 0.02,
          af: 0.28,
        }),
      ],
    });
    const bbjOverlapModel = buildAlignedCompareModel([makeCohort(), bbjEur], { ref: "C", alt: "T" }, DEFAULT_COMPARE_FILTERS);
    expect(bbjOverlapModel.summary.overlaps.map((o) => o.id)).toContain("bbj-external-meta");

    // Extreme single-cohort outlier winsorization keeps non-outlier cohorts legible.
    const outlierModel = buildAlignedCompareModel(
      [
        makeCohort({ datasetId: "ukb-topmed", associations: [makeAssoc({ beta: 0.2, se: 0.02 })] }),
        makeCohort({ datasetId: "finngen-r13", associations: [makeAssoc({ beta: 0.25, se: 0.02 })] }),
        makeCohort({ datasetId: "estbb", associations: [makeAssoc({ beta: 0.18, se: 0.02 })] }),
        makeCohort({ datasetId: "bbj", associations: [makeAssoc({ beta: 0.22, se: 0.02 })] }),
        makeCohort({ datasetId: "qgp", associations: [makeAssoc({ beta: 12.0, se: 3.0 })] }),
      ],
      { ref: "C", alt: "T" },
      DEFAULT_COMPARE_FILTERS,
    );
    expect(outlierModel.scale.clippedOutlierCount).toBe(1);
    expect(outlierModel.scale.ticks.at(-1)!.value).toBeLessThan(10);

    // Tiny OR CI bounds (< 0.01) format in scientific notation instead of 0.00 in SVG exports.
    const tinyOrModel = buildAlignedCompareModel(
      [makeCohort({ associations: [makeAssoc({ beta: -6.0, se: 0.2, effectScale: "log_odds" })] })],
      { ref: "C", alt: "T" },
      { ...DEFAULT_COMPARE_FILTERS, metric: "or" },
    );
    const parsed = parseCompareQuery("rs7903146");
    if (!parsed.ok) throw new Error("expected valid query");
    const svg = buildGlobalForestSvgMarkup({
      query: parsed.query,
      targetOrientation: { ref: "C", alt: "T" },
      rows: tinyOrModel.rows,
      scale: tinyOrModel.scale,
      summary: tinyOrModel.summary,
      metric: "or",
      traitFilter: "",
      snapshotId: "global-v1-tinyor",
      queriedAt: "2026-11-25T14:00:00.000Z",
    });
    expect(svg).not.toContain("(0.00-0.00)");
    expect(svg).toMatch(/e−3/);
  });

  it("strictly partitions β forest axes by confirmed regression scale (log_odds vs quantitative) and keeps binary_unconfirmed table-only", () => {
    const ukbLogOdds = makeCohort({
      datasetId: "ukb-topmed",
      shortName: "UKB TOPMed",
      associations: [
        makeAssoc({ phenocode: "250.2", beta: 0.35, se: 0.02, af: 0.29, effectScale: "log_odds" }),
      ],
    });
    const nmrQuant = makeCohort({
      datasetId: "estbb-ukb-nmr",
      shortName: "EstBB-UKBB NMR",
      associations: [
        makeAssoc({
          phenocode: "Glucose",
          label: "Glucose",
          beta: 2.4,
          se: 0.15,
          af: 0.28,
          cases: null,
          controls: null,
          samples: 599_249,
          effectScale: "quantitative",
        }),
      ],
    });
    const bbjUnconfirmed = makeCohort({
      datasetId: "bbj",
      shortName: "BioBank Japan",
      ancestryGroup: "East Asian",
      genomeBuild: "GRCh37",
      binaryEffectScale: null,
      associations: [
        makeAssoc({
          phenocode: "T2D_GxE",
          label: "Type 2 diabetes GxE",
          beta: 0.24,
          se: 0.03,
          af: 0.04,
          effectScale: "binary_unconfirmed",
        }),
      ],
    });

    const model = buildAlignedCompareModel(
      [ukbLogOdds, nmrQuant, bbjUnconfirmed],
      { ref: "C", alt: "T" },
      DEFAULT_COMPARE_FILTERS,
    );

    // Strictly 2 independent scale partitions (log_odds & quantitative); never conflated onto 1 axis.
    expect(model.scalePartitions.map((p) => p.scale)).toEqual(["log_odds", "quantitative"]);
    const logOddsPart = model.scalePartitions[0];
    const quantPart = model.scalePartitions[1];
    expect(logOddsPart.rows.map((r) => r.cohort.datasetId)).toEqual(["ukb-topmed"]);
    expect(quantPart.rows.map((r) => r.cohort.datasetId)).toEqual(["estbb-ukb-nmr"]);
    // Independent axis scales: log_odds ticks stay compact (~0.4-0.5), quantitative ticks expand to >2.4.
    expect(logOddsPart.forestScale.ticks.at(-1)!.value).toBeLessThan(1.0);
    expect(quantPart.forestScale.ticks.at(-1)!.value).toBeGreaterThanOrEqual(2.5);

    // binary_unconfirmed fails closed for magnitude plotting, while retaining aligned β direction in the table.
    const unconfRow = model.rows.find((r) => r.cohort.datasetId === "bbj")!;
    expect(unconfRow.plotPoint).toBeNull();
    expect(unconfRow.plotAxisScale).toBeNull();
    expect(unconfRow.aligned.alignedBeta).toBe(0.24);
    expect(unconfRow.plotExclusionReason).toContain("upstream regression scale is unconfirmed");
    expect(model.summary.plottedRowCount).toBe(2);
    expect(model.summary.unplottedScaleCount).toBe(1);
    expect(model.summary.partitionConcordance).toEqual([
      { scale: "log_odds", label: "Logistic log-odds β", plottedCount: 1, positiveCount: 1, negativeCount: 0 },
      { scale: "quantitative", label: "Quantitative / SD β", plottedCount: 1, positiveCount: 1, negativeCount: 0 },
    ]);

    // SVG & delimited exports mirror the partitioned axes and plot_axis_group column.
    const parsed = parseCompareQuery("rs7903146");
    if (!parsed.ok) throw new Error("expected valid query");
    const svg = buildGlobalForestSvgMarkup({
      query: parsed.query,
      targetOrientation: { ref: "C", alt: "T" },
      rows: model.rows,
      scale: model.scale,
      scalePartitions: model.scalePartitions,
      summary: model.summary,
      metric: "beta",
      traitFilter: "",
      snapshotId: "global-v2-partition",
      queriedAt: "2026-11-29T12:00:00.000Z",
    });
    expect(svg).toContain('data-svg-scale-axis="log_odds"');
    expect(svg).toContain('data-svg-scale-axis="quantitative"');
    expect(svg).toContain('data-svg-scale-partition="unplotted"');

    const delimited = buildDelimitedCompareRows({
      query: parsed.query,
      targetOrientation: { ref: "C", alt: "T" },
      rows: model.rows,
      snapshotId: "global-v2-partition",
    });
    expect(delimited.find((r) => r.dataset_id === "ukb-topmed")?.plot_axis_group).toBe("log_odds");
    expect(delimited.find((r) => r.dataset_id === "estbb-ukb-nmr")?.plot_axis_group).toBe("quantitative");
    expect(delimited.find((r) => r.dataset_id === "bbj")?.plot_axis_group).toBe("unplotted");
  });

  it("flags same-ancestry palindromic EAF flips (STRAND_FLIP_SUSPECTED), never flags cross-ancestry divergence, and warns only in [0.42, 0.58]", () => {
    const palVariant = {
      variantId: "1:500000:A:T",
      chrom: "1",
      pos: 500000,
      ref: "A",
      alt: "T",
      rsids: ["rs55555"],
      geneName: "PAL1",
      consequence: "intron_variant",
      variantHref: "/datasets/ukb-topmed/variant/1%3A500000%3AA%3AT",
    };

    const eurAnchor = makeCohort({
      datasetId: "ukb-topmed",
      shortName: "UKB TOPMed",
      ancestryGroup: "European",
      genomeBuild: "GRCh38",
      variant: palVariant,
      associations: [makeAssoc({ beta: 0.3, se: 0.02, af: 0.20, samples: 400_000 })],
    });
    const eurFlipped = makeCohort({
      datasetId: "finngen-r13",
      shortName: "FinnGen R13",
      ancestryGroup: "European",
      genomeBuild: "GRCh38",
      variant: palVariant,
      associations: [makeAssoc({ beta: -0.29, se: 0.02, af: 0.80, samples: 350_000 })],
    });
    const easDivergent = makeCohort({
      datasetId: "bbj",
      shortName: "BioBank Japan",
      ancestryGroup: "East Asian",
      genomeBuild: "GRCh37",
      variant: palVariant,
      associations: [makeAssoc({ beta: 0.25, se: 0.03, af: 0.80, samples: 180_000, effectScale: "log_odds" })],
    });

    const model = buildAlignedCompareModel(
      [eurAnchor, eurFlipped, easDivergent],
      { ref: "A", alt: "T" },
      DEFAULT_COMPARE_FILTERS,
    );

    const eurAnchorRow = model.rows.find((r) => r.cohort.datasetId === "ukb-topmed")!;
    const eurFlippedRow = model.rows.find((r) => r.cohort.datasetId === "finngen-r13")!;
    const easRow = model.rows.find((r) => r.cohort.datasetId === "bbj")!;

    // Same-ancestry EUR 0.20 vs 0.80 triggers STRAND_FLIP_SUSPECTED fail-closed exclusion.
    expect(eurAnchorRow.aligned.classification.status).toBe("aligned");
    expect(eurAnchorRow.plotPoint).toBe(0.3);
    expect(eurFlippedRow.aligned.classification.status).toBe("palindromic_strand_flip_suspected");
    expect(eurFlippedRow.aligned.classification.strandFlipCode).toBe("STRAND_FLIP_SUSPECTED");
    expect(eurFlippedRow.aligned.classification.sign).toBeNull();
    expect(eurFlippedRow.aligned.alignedBeta).toBeNull();
    expect(eurFlippedRow.aligned.alignedAf).toBeNull();
    expect(eurFlippedRow.plotPoint).toBeNull();
    expect(model.summary.strandFlipSuspectedCount).toBe(1);

    // Cross-ancestry EAS 0.80 vs EUR 0.20 is NOT flagged as a strand flip!
    expect(easRow.aligned.classification.status).toBe("aligned");
    expect(easRow.plotPoint).toBe(0.25);

    // Near-0.50 band [0.42, 0.58] emits palindromicNearHalf advisory only, keeping rows plotted.
    const nearHalfA = makeCohort({
      datasetId: "ukb-topmed",
      ancestryGroup: "European",
      variant: palVariant,
      associations: [makeAssoc({ beta: 0.15, se: 0.02, af: 0.48 })],
    });
    const nearHalfB = makeCohort({
      datasetId: "finngen-r13",
      ancestryGroup: "European",
      variant: palVariant,
      associations: [makeAssoc({ beta: 0.14, se: 0.02, af: 0.52 })],
    });
    const nearHalfModel = buildAlignedCompareModel(
      [nearHalfA, nearHalfB],
      { ref: "A", alt: "T" },
      DEFAULT_COMPARE_FILTERS,
    );
    expect(nearHalfModel.summary.strandFlipSuspectedCount).toBe(0);
    expect(nearHalfModel.summary.palindromicNearHalfCount).toBe(2);
    expect(nearHalfModel.summary.plottedRowCount).toBe(2);
  });

  it("enforces word boundaries in trait matching so asthma and breast cancer never trigger AST/liver labs or East Asian traits", () => {
    const mixedRows = [
      makeAssoc({ phenocode: "J10_ASTHMA", label: "Asthma", pval: 1e-25 }),
      makeAssoc({ phenocode: "C3_BREAST", label: "Breast cancer", pval: 1e-20 }),
      makeAssoc({ phenocode: "AST", label: "Aspartate aminotransferase (AST)", pval: 1e-18, effectScale: "quantitative", cases: null, controls: null }),
      makeAssoc({ phenocode: "KoGES_ALT", label: "Alanine aminotransferase", pval: 1e-17, effectScale: "quantitative", cases: null, controls: null }),
      makeAssoc({ phenocode: "AlkP", label: "Alkaline phosphatase (AlkP)", pval: 1e-16, effectScale: "quantitative", cases: null, controls: null }),
      makeAssoc({ phenocode: "PTT", label: "Partial Thromboplastin Time", pval: 1e-15, effectScale: "quantitative", cases: null, controls: null }),
      makeAssoc({ phenocode: "TProt", label: "Total protein (TProt)", pval: 1e-14, effectScale: "quantitative", cases: null, controls: null }),
      makeAssoc({ phenocode: "T2D_EAS_Suzuki2024", label: "Type 2 diabetes (East Asian meta-analysis; Suzuki2024)", pval: 1e-13 }),
      makeAssoc({ phenocode: "FG", label: "Fasting glucose", pval: 1e-12, effectScale: "quantitative", cases: null, controls: null }),
      makeAssoc({ phenocode: "HEPATITIS", label: "Chronic viral hepatitis", pval: 1e-11 }),
      makeAssoc({ phenocode: "MIGRAINE", label: "Migraine without aura", pval: 1e-10 }),
      makeAssoc({ phenocode: "I9_MI", label: "Myocardial infarction (MI)", pval: 1e-9 }),
      makeAssoc({ phenocode: "MILDLY_ELEV", label: "Mildly elevated biomarker", pval: 1e-8 }),
      makeAssoc({ phenocode: "LDL_C", label: "LDL cholesterol", pval: 1e-7, effectScale: "quantitative", cases: null, controls: null }),
    ];

    expect(filterCohortAssociations(mixedRows, "asthma").map((r) => r.phenocode)).toEqual(["J10_ASTHMA"]);
    expect(filterCohortAssociations(mixedRows, "breast cancer").map((r) => r.phenocode)).toEqual(["C3_BREAST"]);

    // Direct short acronym "ast" matches liver/AST/ALT/hepatitis traits, never asthma/breast/PTT/East Asian/fasting.
    const astMatches = filterCohortAssociations(mixedRows, "ast").map((r) => r.phenocode);
    expect(astMatches).toEqual(["AST", "KoGES_ALT", "HEPATITIS"]);
    expect(astMatches).not.toContain("J10_ASTHMA");
    expect(astMatches).not.toContain("C3_BREAST");
    expect(astMatches).not.toContain("PTT");
    expect(astMatches).not.toContain("T2D_EAS_Suzuki2024");
    expect(astMatches).not.toContain("FG");
    expect(astMatches).not.toContain("AlkP");
    expect(astMatches).not.toContain("TProt");

    // Short acronyms "mi" and "ldl" respect word boundaries (never match "migraine" or "mildly").
    expect(filterCohortAssociations(mixedRows, "mi").map((r) => r.phenocode)).toEqual(["I9_MI"]);
    expect(filterCohortAssociations(mixedRows, "ldl").map((r) => r.phenocode)).toEqual(["LDL_C"]);

    // suggestTraitChips must NOT suggest "Liver / ALT / AST" from asthma / breast cancer / PTT / East Asian rows.
    const falseAstCohorts = [
      makeCohort({
        datasetId: "ukb-topmed",
        associations: [
          makeAssoc({ phenocode: "J10_ASTHMA", label: "Asthma", pval: 1e-20 }),
          makeAssoc({ phenocode: "PTT", label: "Partial Thromboplastin Time", pval: 1e-10 }),
        ],
      }),
      makeCohort({
        datasetId: "bbj",
        ancestryGroup: "East Asian",
        associations: [
          makeAssoc({ phenocode: "C3_BREAST", label: "Breast cancer", pval: 1e-20 }),
          makeAssoc({ phenocode: "T2D_EAS_Suzuki2024", label: "Type 2 diabetes (East Asian)", pval: 1e-10 }),
        ],
      }),
    ];
    expect(suggestTraitChips(falseAstCohorts).map((c) => c.query)).not.toContain("liver");
  });

  it("passes fail-closed kogesBbjMeta into summary overlaps and excludes undeclared/unverified local cohorts from MIS heterogeneity", () => {
    const bbj = makeCohort({
      datasetId: "bbj",
      shortName: "BioBank Japan",
      ancestryGroup: "East Asian",
      genomeBuild: "GRCh37",
      associations: [makeAssoc({ phenocode: "T2D", label: "Type 2 diabetes", beta: 0.24, se: 0.025, af: 0.036 })],
    });
    const kogesNative = makeCohort({
      datasetId: "koges",
      shortName: "KoGES",
      ancestryGroup: "East Asian",
      genomeBuild: "GRCh37",
      associations: [
        makeAssoc({
          phenocode: "KoGES_DM",
          label: "Diabetes",
          category: "Disease",
          beta: 0.22,
          se: 0.04,
          af: 0.04,
        }),
      ],
    });
    const kogesMeta = makeCohort({
      datasetId: "koges",
      shortName: "KoGES",
      ancestryGroup: "East Asian",
      genomeBuild: "GRCh37",
      associations: [
        makeAssoc({
          phenocode: "META_DM",
          label: "Diabetes (Meta-analysis)",
          category: "Meta-analysis with BBJ",
          beta: 0.25,
          se: 0.02,
          af: 0.038,
        }),
      ],
    });
    const kogesUnrecognized = makeCohort({
      datasetId: "koges",
      shortName: "KoGES",
      ancestryGroup: "East Asian",
      genomeBuild: "GRCh37",
      associations: [
        makeAssoc({
          phenocode: "DM_CUSTOM",
          label: "Diabetes",
          category: "Disease",
          beta: 0.23,
          se: 0.03,
          af: 0.04,
        }),
      ],
    });

    const nativeModel = buildAlignedCompareModel([bbj, kogesNative], { ref: "C", alt: "T" }, DEFAULT_COMPARE_FILTERS);
    expect(nativeModel.summary.overlaps.map((o) => o.id)).not.toContain("bbj-koges");

    const metaModel = buildAlignedCompareModel([bbj, kogesMeta], { ref: "C", alt: "T" }, DEFAULT_COMPARE_FILTERS);
    expect(metaModel.summary.overlaps.map((o) => o.id)).toContain("bbj-koges");

    const unrecognizedModel = buildAlignedCompareModel([bbj, kogesUnrecognized], { ref: "C", alt: "T" }, DEFAULT_COMPARE_FILTERS);
    expect(unrecognizedModel.summary.overlaps.map((o) => o.id)).toContain("bbj-koges");

    // Local cohort MIS policy: unverified local cohort never pools into MIS, even if declaredDisjointPublic is set.
    const ukb = makeCohort({
      datasetId: "ukb-topmed",
      shortName: "UKB TOPMed",
      ancestryGroup: "European",
      associations: [makeAssoc({ beta: 0.32, se: 0.015, af: 0.29 })],
    });
    const unverifiedLocal: CohortCompareInput = {
      ...makeCohort({
        datasetId: "local",
        shortName: "Local",
        ancestryGroup: "Unverified",
        associations: [makeAssoc({ beta: 0.28, se: 0.01, af: 0.15 })],
      }),
      identityStatus: "unverified",
      declaredDisjointPublic: true,
    };
    const modelUnverified = buildAlignedCompareModel([ukb, bbj, unverifiedLocal], { ref: "C", alt: "T" }, DEFAULT_COMPARE_FILTERS);
    expect(modelUnverified.misHeterogeneity).toHaveLength(1);
    expect(modelUnverified.misHeterogeneity[0].mis.selected.map((c) => c.datasetId).sort()).toEqual(["bbj", "ukb-topmed"]);
    expect(modelUnverified.misHeterogeneity[0].mis.excludedForOverlap.map((c) => c.datasetId)).toEqual(["local"]);

    // Confirmed local cohort WITH declaredDisjointPublic: true pools cleanly into MIS.
    const confirmedDisjointLocal: CohortCompareInput = {
      ...makeCohort({
        datasetId: "local",
        shortName: "Local EAS Cohort",
        ancestryGroup: "East Asian",
        associations: [makeAssoc({ beta: 0.26, se: 0.02, af: 0.05 })],
      }),
      identityStatus: "confirmed",
      declaredDisjointPublic: true,
    };
    const modelConfirmed = buildAlignedCompareModel([ukb, bbj, confirmedDisjointLocal], { ref: "C", alt: "T" }, DEFAULT_COMPARE_FILTERS);
    expect(modelConfirmed.misHeterogeneity[0].mis.selected.map((c) => c.datasetId).sort()).toEqual(["bbj", "local", "ukb-topmed"]);
    expect(modelConfirmed.misHeterogeneity[0].mis.excludedForOverlap).toEqual([]);
  });
});
