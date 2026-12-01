import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDataset, LOCAL_DATASET, type Dataset } from "@/lib/datasets";
import type { PhewebCatalog, PhewebLocus, PhewebSeries } from "./catalog";

const mocks = vi.hoisted(() => ({
  getCatalog: vi.fn(),
}));

vi.mock("./catalog", () => ({ getCatalog: mocks.getCatalog }));

import {
  formatCompactVariants,
  formatParticipants,
  getHomeSummary,
} from "./home-summary";

function mustDataset(id: string): Dataset {
  const dataset = getDataset(id);
  if (!dataset) throw new Error(`Missing dataset fixture: ${id}`);
  return dataset;
}

function makeLocus(overrides: Partial<PhewebLocus> = {}): PhewebLocus {
  const chrom = overrides.chrom ?? "19";
  const pos = overrides.pos ?? 44_908_684;
  const ref = overrides.ref ?? "T";
  const alt = overrides.alt ?? "C";
  return {
    variantId: overrides.variantId ?? `${chrom}-${pos}-${ref}-${alt}`,
    chrom,
    pos,
    ref,
    alt,
    rsids: overrides.rsids ?? ["rs429358"],
    nearestGenes: overrides.nearestGenes ?? ["APOE"],
    pval: overrides.pval ?? 1e-40,
  };
}

function makeSeries(overrides: Partial<PhewebSeries> = {}): PhewebSeries {
  const trait = overrides.trait ?? "t2d";
  const ancestry = overrides.ancestry ?? "study-cohort";
  return {
    phenocode: overrides.phenocode ?? `${trait}.${ancestry}`,
    trait,
    ancestry,
    traitLabel: overrides.traitLabel ?? "Type 2 diabetes",
    category: overrides.category === undefined ? "Endocrine/metabolic" : overrides.category,
    numPeaks: overrides.numPeaks ?? 12,
    secondaryNumPeaks: overrides.secondaryNumPeaks ?? 0,
    gcLambdaAtHundredth: null,
    lambdaGC: null,
    numVariantsTested: null,
    best: overrides.best === undefined ? makeLocus() : overrides.best,
    bestEffect: null,
  };
}

function makeCatalog(
  seriesList: readonly PhewebSeries[],
  ancestryIds: readonly string[] = ["study-cohort"],
): PhewebCatalog {
  const byTrait = new Map<string, PhewebSeries[]>();
  for (const row of seriesList) {
    const existing = byTrait.get(row.trait) ?? [];
    existing.push(row);
    byTrait.set(row.trait, existing);
  }
  const ancestries = ancestryIds.map((id) => ({
    id,
    label: id,
    color: "#584199",
    pooled: false,
  }));
  return {
    releaseId: "test-release",
    ancestries,
    ancestriesStamp: "test",
    series: seriesList,
    traits: [...byTrait.entries()].map(([trait, rows]) => ({
      trait,
      traitLabel: rows[0].traitLabel,
      category: rows[0].category,
      ancestries: rows.map((r) => r.ancestry),
    })),
    topHits: [],
    categories: new Map(),
    byPhenocode: new Map(seriesList.map((s) => [s.phenocode, s])),
    byTrait,
  };
}

describe("formatCompactVariants", () => {
  it("formats word-scale and numeric counts compactly", () => {
    expect(formatCompactVariants("57 million")).toBe("57M");
    expect(formatCompactVariants("20 million")).toBe("20M");
    expect(formatCompactVariants("11 million")).toBe("11M");
    expect(formatCompactVariants("~57 million")).toBe("~57M");
    expect(formatCompactVariants("1.5 million")).toBe("1.5M");
    expect(formatCompactVariants("2 billion")).toBe("2B");
    expect(formatCompactVariants("800,000")).toBe("800K");
    expect(formatCompactVariants("~800,000")).toBe("~800K");
    expect(formatCompactVariants("1,250,000")).toBe("1.3M");
    expect(formatCompactVariants("500")).toBe("500");
  });

  it("returns null for generic or non-concrete descriptions", () => {
    expect(formatCompactVariants("Live release")).toBeNull();
    expect(formatCompactVariants("Live catalog")).toBeNull();
    expect(formatCompactVariants("Varies by phenotype")).toBeNull();
    expect(formatCompactVariants("Varies by phenotype and analysis group")).toBeNull();
    expect(formatCompactVariants("Not supplied")).toBeNull();
    expect(formatCompactVariants("")).toBeNull();
    expect(formatCompactVariants("   ")).toBeNull();
  });
});

describe("formatParticipants", () => {
  it("preserves concrete participant strings and drops generic placeholders", () => {
    expect(formatParticipants("~400,000")).toBe("~400,000");
    expect(formatParticipants("~337,000")).toBe("~337,000");
    expect(formatParticipants(" 100,000 ")).toBe("100,000");
    expect(formatParticipants("Not supplied")).toBeNull();
    expect(formatParticipants("Live release")).toBeNull();
    expect(formatParticipants("Varies by phenotype")).toBeNull();
    expect(formatParticipants("Varies by phenotype and analysis group")).toBeNull();
    expect(formatParticipants("")).toBeNull();
  });
});

describe("getHomeSummary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("summarizes UKB TOPMed with catalog counts, sorted top signals, and verified examples", () => {
    const ukb = mustDataset("ukb-topmed");
    mocks.getCatalog.mockReturnValue(
      makeCatalog([
        makeSeries({
          trait: "272.11",
          traitLabel: "Hypercholesterolemia and disorders of lipoid metabolism",
          category: "Endocrine/metabolic",
          numPeaks: 28,
          best: makeLocus({
            variantId: "19-44908684-T-C",
            chrom: "19",
            pos: 44_908_684,
            rsids: ["rs429358"],
            nearestGenes: ["NA"],
            pval: 1e-220,
          }),
        }),
        makeSeries({
          trait: "250.2",
          traitLabel: "Type 2 diabetes",
          category: "Endocrine/metabolic",
          numPeaks: 45,
          best: makeLocus({
            variantId: "10-112998590-C-T",
            chrom: "10",
            pos: 112_998_590,
            rsids: ["rs7903146"],
            nearestGenes: ["TCF7L2"],
            pval: 1e-180,
          }),
        }),
        makeSeries({
          trait: "401.1",
          traitLabel: "Essential hypertension",
          category: "Circulatory system",
          numPeaks: 31,
          best: makeLocus({
            variantId: "17-49219935-A-G",
            chrom: "17",
            pos: 49_219_935,
            rsids: ["rs123456"],
            nearestGenes: ["HLA-DRB1"],
            pval: 1e-120,
          }),
        }),
        makeSeries({
          trait: "714.1",
          traitLabel: "Rheumatoid arthritis",
          category: "Musculoskeletal",
          numPeaks: 0,
          // Counts toward phenotypesWithHits via best.pval <= 5e-8 even when numPeaks is 0
          best: makeLocus({
            variantId: "6-32605235-G-A",
            chrom: "6",
            pos: 32_605_235,
            rsids: ["rs660895"],
            nearestGenes: ["HLA-DRB1"],
            pval: 5e-8,
          }),
        }),
        makeSeries({
          trait: "b_tie",
          traitLabel: "Beta tie",
          category: null,
          numPeaks: 4,
          best: makeLocus({
            variantId: "1-55039974-G-T",
            chrom: "1",
            pos: 55_039_974,
            rsids: ["rs11591147"],
            nearestGenes: ["PCSK9"],
            pval: 1e-50,
          }),
        }),
        makeSeries({
          trait: "a_tie",
          traitLabel: "Alpha tie",
          category: "Digestive",
          numPeaks: 2,
          best: makeLocus({
            variantId: "9-133257521-T-C",
            chrom: "9",
            pos: 133_257_521,
            rsids: ["rs505922"],
            nearestGenes: ["ABO"],
            pval: 1e-50,
          }),
        }),
        makeSeries({
          trait: "sub_threshold",
          traitLabel: "Sub-threshold trait",
          category: "Digestive",
          numPeaks: 0,
          best: makeLocus({
            variantId: "2-1000-A-G",
            chrom: "2",
            pos: 1000,
            rsids: ["rs999"],
            nearestGenes: ["GCKR"],
            pval: 1e-5,
          }),
        }),
        makeSeries({
          trait: "no_best",
          traitLabel: "No lead variant",
          category: null,
          numPeaks: 0,
          best: null,
        }),
      ]),
    );

    const summary = getHomeSummary(ukb, { traits: 1419, ancestries: 1, series: 1419 });

    expect(summary.phenotypesWithHits).toBe(6);
    expect(summary.totalPeaks).toBe(28 + 45 + 31 + 0 + 4 + 2);

    // Top signals capped at 6, sorted by pval asc, then numPeaks desc, then traitLabel asc
    expect(summary.topSignals).toHaveLength(6);
    expect(summary.topSignals.map((s) => s.trait)).toEqual([
      "272.11",
      "250.2",
      "401.1",
      "b_tie",
      "a_tie",
      "714.1",
    ]);
    expect(summary.topSignals[1]).toEqual({
      trait: "250.2",
      traitLabel: "Type 2 diabetes",
      category: "Endocrine/metabolic",
      ancestry: "study-cohort",
      numPeaks: 45,
      pval: 1e-180,
      variantId: "10-112998590-C-T",
      rsid: "rs7903146",
      nearestGene: "TCF7L2",
    });

    // Real verified examples: one clean example per query kind (phenotype, gene, variant) for public datasets.
    expect(summary.examples).toEqual([
      { kind: "phenotype", label: "Type 2 diabetes", href: "/pheno/250.2" },
      { kind: "gene", label: "TCF7L2", href: "/gene/TCF7L2" },
      { kind: "variant", label: "rs429358", href: "/variant/19-44908684-T-C" },
    ]);
  });

  it("summarizes CLSA (pheweb2 multi-group) using Analysis groups and strongestSeries selection", () => {
    const clsa = mustDataset("clsa");
    mocks.getCatalog.mockReturnValue(
      makeCatalog(
        [
          // Same trait across 2 analysis groups; all-combined wins tie by catalog ancestry order
          makeSeries({
            trait: "bmi",
            traitLabel: "Body mass index",
            ancestry: "euro-female",
            numPeaks: 9,
            best: makeLocus({
              variantId: "16-53767042-T-C",
              chrom: "16",
              pos: 53_767_042,
              rsids: ["rs1421085"],
              nearestGenes: ["FTO"],
              pval: 1e-60,
            }),
          }),
          makeSeries({
            trait: "bmi",
            traitLabel: "Body mass index",
            ancestry: "all-combined",
            numPeaks: 22,
            best: makeLocus({
              variantId: "16-53767042-T-C",
              chrom: "16",
              pos: 53_767_042,
              rsids: ["rs1421085"],
              nearestGenes: ["FTO"],
              pval: 1e-60,
            }),
          }),
          makeSeries({
            trait: "height",
            traitLabel: "Standing height",
            ancestry: "all-combined",
            numPeaks: 80,
            best: makeLocus({
              variantId: "6-34200000-A-G",
              chrom: "6",
              pos: 34_200_000,
              rsids: [],
              nearestGenes: ["FTO"], // Same gene as BMI to verify 4th example falls back to 2nd concise phenotype
              pval: 1e-90,
            }),
          }),
        ],
        ["all-combined", "euro-female", "euro-male"],
      ),
    );

    const summary = getHomeSummary(clsa, { traits: 120, ancestries: 6, series: 720 });

    expect(summary.totalPeaks).toBe(102);
    expect(summary.topSignals[1].ancestry).toBe("all-combined");
    // Height has no rsid, so variant picks BMI's rs1421085; public datasets stay at one per query kind.
    expect(summary.examples).toEqual([
      { kind: "phenotype", label: "Standing height", href: "/pheno/height?ancestry=all-combined" },
      { kind: "gene", label: "FTO", href: "/gene/FTO" },
      { kind: "variant", label: "rs1421085", href: "/variant/16-53767042-T-C" },
    ]);
  });

  it("summarizes BBJ and CKB catalog counts accurately", () => {
    const bbj = mustDataset("bbj");
    const ckb = mustDataset("ckb");
    const catalog = makeCatalog([
      makeSeries({
        trait: "HbA1c",
        traitLabel: "HbA1c",
        numPeaks: 35,
        best: makeLocus({
          variantId: "11-5227002-T-A",
          chrom: "11",
          pos: 5_227_002,
          rsids: ["rs334"],
          nearestGenes: ["HBB"],
          pval: 1e-100,
        }),
      }),
    ]);

    mocks.getCatalog.mockReturnValue(catalog);
    const bbjSummary = getHomeSummary(bbj, { traits: 220, ancestries: 1, series: 220 });
    expect(bbjSummary.phenotypesWithHits).toBe(1);
    expect(bbjSummary.totalPeaks).toBe(35);

    mocks.getCatalog.mockReturnValue(catalog);
    const ckbSummary = getHomeSummary(ckb, { traits: 500, ancestries: 1, series: 500 });
    expect(ckbSummary.phenotypesWithHits).toBe(1);
    expect(ckbSummary.totalPeaks).toBe(35);
  });

  it("summarizes MGI BioVU catalog counts and falls back to variantId without rsID", () => {
    const mgi = mustDataset("mgi-biovu");
    mocks.getCatalog.mockReturnValue(
      makeCatalog([
        makeSeries({
          trait: "ldl",
          traitLabel: "LDL cholesterol",
          numPeaks: 18,
          best: makeLocus({ pval: 1e-75, rsids: [], nearestGenes: ["PCSK9"] }),
        }),
      ]),
    );

    const summary = getHomeSummary(mgi, { traits: 72, ancestries: 1, series: 72 });
    expect(summary.phenotypesWithHits).toBe(1);
    expect(summary.totalPeaks).toBe(18);
    // Falls back to variantId when no rsid is present
    expect(summary.examples.find((e) => e.kind === "variant")).toEqual({
      kind: "variant",
      label: "19-44908684-T-C",
      href: "/variant/19-44908684-T-C",
    });
  });

  it("summarizes local dataset with 4 ancestries and a real bounded locus example", () => {
    mocks.getCatalog.mockReturnValue(
      makeCatalog(
        [
          makeSeries({
            trait: "hba1c",
            traitLabel: "HbA1c (%)",
            ancestry: "all-mega",
            category: "Glycemic",
            numPeaks: 24,
            best: makeLocus({
              variantId: "11-5227002-T-A",
              chrom: "11",
              pos: 5_227_002,
              rsids: ["rs334"],
              nearestGenes: ["HBB"],
              pval: 0,
            }),
          }),
          makeSeries({
            trait: "hba1c",
            traitLabel: "HbA1c (%)",
            ancestry: "malay",
            category: "Glycemic",
            numPeaks: 5,
            best: makeLocus({
              variantId: "11-5227002-T-A",
              chrom: "11",
              pos: 5_227_002,
              rsids: ["rs334"],
              nearestGenes: ["HBB"],
              pval: 1e-18,
            }),
          }),
          makeSeries({
            trait: "ldl",
            traitLabel: "LDL cholesterol",
            ancestry: "all-mega",
            category: "Lipids",
            numPeaks: 16,
            best: makeLocus({
              variantId: "19-44908684-T-C",
              chrom: "19",
              pos: 44_908_684,
              rsids: ["rs429358"],
              nearestGenes: ["APOE"],
              pval: 1e-95,
            }),
          }),
        ],
        ["all-mega", "chinese", "indian", "malay"],
      ),
    );

    const summary = getHomeSummary(LOCAL_DATASET, { traits: 10, ancestries: 4, series: 40 });

    expect(summary.totalPeaks).toBe(40);

    expect(summary.examples).toEqual([
      { kind: "phenotype", label: "HbA1c (%)", href: "/pheno/hba1c?ancestry=all-mega" },
      { kind: "gene", label: "HBB", href: "/gene/HBB" },
      { kind: "variant", label: "rs429358", href: "/variant/19-44908684-T-C" },
      {
        kind: "locus",
        label: "chr11:5.08-5.38 Mb",
        href: "/region/hba1c/11%3A5077003-5377002?ancestry=all-mega",
      },
    ]);
  });

  it("carries the winning non-first stratum in multi-stratum phenotype and locus example hrefs", () => {
    mocks.getCatalog.mockReturnValue(
      makeCatalog(
        [
          makeSeries({
            trait: "hba1c",
            traitLabel: "HbA1c (%)",
            ancestry: "all-mega",
            numPeaks: 0,
            best: makeLocus({
              variantId: "11-5227002-T-A",
              chrom: "11",
              pos: 5_227_002,
              rsids: ["rs334"],
              nearestGenes: ["HBB"],
              pval: 1e-4,
            }),
          }),
          makeSeries({
            trait: "hba1c",
            traitLabel: "HbA1c (%)",
            ancestry: "malay",
            numPeaks: 6,
            best: makeLocus({
              variantId: "11-5227002-T-A",
              chrom: "11",
              pos: 5_227_002,
              rsids: ["rs334"],
              nearestGenes: ["HBB"],
              pval: 1e-40,
            }),
          }),
        ],
        ["all-mega", "chinese", "indian", "malay"],
      ),
    );

    const summary = getHomeSummary(LOCAL_DATASET, { traits: 1, ancestries: 4, series: 2 });
    expect(summary.topSignals[0].ancestry).toBe("malay");
    expect(summary.examples.find((e) => e.kind === "phenotype")).toEqual({
      kind: "phenotype",
      label: "HbA1c (%)",
      href: "/pheno/hba1c?ancestry=malay",
    });
    expect(summary.examples.find((e) => e.kind === "locus")).toEqual({
      kind: "locus",
      label: "chr11:5.08-5.38 Mb",
      href: "/region/hba1c/11%3A5077003-5377002?ancestry=malay",
    });
  });

  it("clamps local locus examples to >= 1 and skips unsupported contigs", () => {
    mocks.getCatalog.mockReturnValue(
      makeCatalog(
        [
          makeSeries({
            trait: "unplaced_trait",
            traitLabel: "Unplaced contig trait",
            ancestry: "all-mega",
            numPeaks: 1,
            best: makeLocus({
              variantId: "Un_KI270742v1-500-A-G",
              chrom: "Un_KI270742v1",
              pos: 500,
              rsids: ["rs111"],
              nearestGenes: ["GENE1"],
              pval: 1e-40,
            }),
          }),
          makeSeries({
            trait: "near_start",
            traitLabel: "Telomeric trait",
            ancestry: "all-mega",
            numPeaks: 2,
            best: makeLocus({
              variantId: "1-20000-C-T",
              chrom: "1",
              pos: 20_000,
              rsids: ["rs222"],
              nearestGenes: ["OR4F5"],
              pval: 1e-20,
            }),
          }),
        ],
        ["all-mega"],
      ),
    );

    const summary = getHomeSummary(LOCAL_DATASET, { traits: 2, ancestries: 1, series: 2 });
    const locus = summary.examples.find((example) => example.kind === "locus");
    expect(locus).toEqual({
      kind: "locus",
      label: "chr1:0.00-0.30 Mb",
      href: "/region/near_start/1%3A1-300000",
    });
  });

  it("includes and clamps mitochondrial (MT) locus examples to chromosome length", () => {
    mocks.getCatalog.mockReturnValue(
      makeCatalog(
        [
          makeSeries({
            trait: "mt_trait",
            traitLabel: "Mitochondrial trait",
            ancestry: "all-mega",
            numPeaks: 1,
            best: makeLocus({
              variantId: "MT-500-A-G",
              chrom: "MT",
              pos: 500,
              rsids: ["rs111"],
              nearestGenes: ["MT-CO1"],
              pval: 1e-40,
            }),
          }),
        ],
        ["all-mega"],
      ),
    );

    const summary = getHomeSummary(LOCAL_DATASET, { traits: 1, ancestries: 1, series: 1 });
    const locus = summary.examples.find((example) => example.kind === "locus");
    expect(locus).toEqual({
      kind: "locus",
      label: "chrMT:0.0000-0.0166 Mb",
      href: "/region/mt_trait/MT%3A1-16569",
    });
  });

  it("degrades gracefully when getCatalog throws", () => {
    mocks.getCatalog.mockImplementation(() => {
      throw new Error("No valid release");
    });

    const localSummary = getHomeSummary(LOCAL_DATASET, { traits: 10, ancestries: 4, series: 40 });
    expect(localSummary).toEqual({
      phenotypesWithHits: 0,
      totalPeaks: 0,
      examples: [],
      topSignals: [],
    });

    const ukbSummary = getHomeSummary(mustDataset("ukb-topmed"), {
      traits: 1419,
      ancestries: 1,
      series: 1419,
    });
    expect(ukbSummary).toEqual({
      phenotypesWithHits: 0,
      totalPeaks: 0,
      examples: [],
      topSignals: [],
    });
  });

  it("encodes special characters in example hrefs and deduplicates by href and label", () => {
    const ukb = mustDataset("ukb-topmed");
    mocks.getCatalog.mockReturnValue(
      makeCatalog([
        makeSeries({
          trait: "ratio/A B",
          traitLabel: "APOE", // Same label as nearest gene to verify label deduplication
          numPeaks: 5,
          best: makeLocus({
            variantId: "19-44908684-T-C",
            rsids: ["rs429358"],
            nearestGenes: ["APOE"],
            pval: 1e-40,
          }),
        }),
        makeSeries({
          trait: "lipids/ldl",
          traitLabel: "LDL",
          numPeaks: 3,
          best: makeLocus({
            variantId: "1-55039974-G-T",
            rsids: ["rs11591147"],
            nearestGenes: ["PCSK9"],
            pval: 1e-30,
          }),
        }),
      ]),
    );

    const summary = getHomeSummary(ukb, { traits: 2, ancestries: 1, series: 2 });
    const labels = summary.examples.map((e) => e.label.toLowerCase());
    const hrefs = summary.examples.map((e) => e.href);
    expect(new Set(labels).size).toBe(labels.length);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    expect(summary.examples[0]).toEqual({
      kind: "phenotype",
      label: "APOE",
      href: "/pheno/ratio%2FA%20B",
    });
    // Skipped gene "APOE" because label already used; picked "PCSK9" instead
    expect(summary.examples[1]).toEqual({
      kind: "gene",
      label: "PCSK9",
      href: "/gene/PCSK9",
    });
  });

  it("tie-breaks underflowing pval = 0 signals by numPeaks descending before traitLabel and trait", () => {
    const ukb = mustDataset("ukb-topmed");
    mocks.getCatalog.mockReturnValue(
      makeCatalog([
        makeSeries({
          trait: "557.1",
          traitLabel: "Celiac disease",
          numPeaks: 7,
          best: makeLocus({
            variantId: "6-32395036-G-A",
            rsids: ["rs2187819"],
            nearestGenes: ["BTNL2"],
            pval: 0,
          }),
        }),
        makeSeries({
          trait: "706.2",
          traitLabel: "Sebaceous cyst",
          numPeaks: 7,
          best: makeLocus({
            variantId: "3-38008631-C-T",
            rsids: ["rs75495843"],
            nearestGenes: ["PLCD1"],
            pval: 0,
          }),
        }),
        makeSeries({
          trait: "727.1",
          traitLabel: "Dupuytren's disease",
          numPeaks: 37,
          best: makeLocus({
            variantId: "22-45971264-G-A",
            rsids: ["rs28971325"],
            nearestGenes: ["WNT7B"],
            pval: 0,
          }),
        }),
        makeSeries({
          trait: "250.2",
          traitLabel: "Type 2 diabetes",
          numPeaks: 64,
          best: makeLocus({
            variantId: "10-112998590-C-T",
            rsids: ["rs7903146"],
            nearestGenes: ["TCF7L2"],
            pval: 0,
          }),
        }),
        makeSeries({
          trait: "706.2b",
          traitLabel: "Sebaceous cyst",
          numPeaks: 7,
          best: makeLocus({
            variantId: "3-38008632-C-T",
            rsids: ["rs75495844"],
            nearestGenes: ["PLCD1"],
            pval: 0,
          }),
        }),
      ]),
    );

    const summary = getHomeSummary(ukb, { traits: 5, ancestries: 1, series: 5 });
    expect(summary.topSignals.map((s) => s.trait)).toEqual([
      "250.2",
      "727.1",
      "557.1",
      "706.2",
      "706.2b",
    ]);
    // Richest polygenic phenotype leads hero Try: chips
    expect(summary.examples[0]).toEqual({
      kind: "phenotype",
      label: "Type 2 diabetes",
      href: "/pheno/250.2",
    });
  });
});
