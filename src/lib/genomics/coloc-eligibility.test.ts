import { describe, expect, it } from "vitest";
import {
  classifyColocEligibility,
  CONFIRMED_LOG_ODDS_PORTALS,
  MIXED_SCALE_PORTALS,
  QUANT_ONLY_PENDING_BINARY_PORTALS,
  QUANTITATIVE_ONLY_PORTALS,
} from "./coloc-eligibility";

describe("19-source coloc.abf fail-closed eligibility classifier", () => {
  it("partitions all 19 public sources into exact eligibility tiers", () => {
    expect(CONFIRMED_LOG_ODDS_PORTALS.size).toBe(10);
    expect(MIXED_SCALE_PORTALS.size).toBe(3);
    expect(QUANTITATIVE_ONLY_PORTALS.size).toBe(5);
    expect(QUANT_ONLY_PENDING_BINARY_PORTALS.size).toBe(1);
    const total = new Set([
      ...CONFIRMED_LOG_ODDS_PORTALS,
      ...MIXED_SCALE_PORTALS,
      ...QUANTITATIVE_ONLY_PORTALS,
      ...QUANT_ONLY_PENDING_BINARY_PORTALS,
    ]);
    expect(total.size).toBe(19);
    expect(QUANTITATIVE_ONLY_PORTALS.has("helios-sg")).toBe(true);
  });

  it("classifies the 7 confirmed log-odds portals as cc when cases & controls > 0 and quant when controls = 0 (never s = 1)", () => {
    for (const datasetId of CONFIRMED_LOG_ODDS_PORTALS) {
      const cc = classifyColocEligibility({
        datasetId,
        phenocode: "E11",
        label: "Type 2 diabetes",
        category: "Endocrine",
        cases: 20_000,
        controls: 180_000,
        samples: 200_000,
      });
      expect(cc).toMatchObject({ eligible: true, colocType: "cc", n: 200_000, s: 0.1 });

      // Cases > 0 with controls = 0 (e.g. TPMI biomarkers) MUST be quant, NEVER cc with s = 1.
      const casesOnly = classifyColocEligibility({
        datasetId,
        phenocode: "BUN",
        label: "Blood urea nitrogen",
        category: "quantitative trait",
        cases: 140_894,
        controls: 0,
        samples: null,
      });
      expect(casesOnly).toMatchObject({ eligible: true, colocType: "quant", n: 140_894 });
      if (casesOnly.eligible) expect(casesOnly.s).toBeUndefined();
    }
  });

  it("enforces per-trait mixed-scale rules for BBJ, KoGES, and CKB", () => {
    // BBJ
    expect(
      classifyColocEligibility({
        datasetId: "bbj",
        phenocode: "T2D",
        label: "Type 2 diabetes",
        category: "ICD10 E",
        cases: 45_383,
        controls: 132_032,
        samples: 177_415,
      }),
    ).toMatchObject({ eligible: true, colocType: "cc", n: 177_415 });
    expect(
      classifyColocEligibility({
        datasetId: "bbj",
        phenocode: "BMI_GxE",
        label: "BMI GxE",
        category: "GxE",
        cases: 5000,
        controls: 50_000,
        samples: 55_000,
      }),
    ).toMatchObject({ eligible: false, code: "NON_ADDITIVE_MODEL_EXCLUDED" });
    expect(
      classifyColocEligibility({
        datasetId: "bbj",
        phenocode: "Autoimmune_BBJ_UKB_Shirai2022",
        label: "Autoimmune multi-trait",
        category: "ICD10 E, J",
        cases: 50_000,
        controls: 200_000,
      }),
    ).toMatchObject({ eligible: false, code: "NON_ADDITIVE_MODEL_EXCLUDED" });
    expect(
      classifyColocEligibility({
        datasetId: "bbj",
        phenocode: "CustomBinary",
        label: "Unconfirmed binary",
        category: "Other",
        cases: 1000,
        controls: 10_000,
      }),
    ).toMatchObject({ eligible: false, code: "UNCONFIRMED_BINARY_SCALE" });

    // KoGES
    expect(
      classifyColocEligibility({
        datasetId: "koges",
        phenocode: "SPACox_DM",
        label: "Diabetes (SPACox)",
        category: "Survival Analysis",
        cases: 5083,
        controls: 67_127,
      }),
    ).toMatchObject({ eligible: false, code: "SURVIVAL_MODEL_EXCLUDED" });
    expect(
      classifyColocEligibility({
        datasetId: "koges",
        phenocode: "TAPE_DM",
        label: "Diabetes (TAPE)",
        category: "Incorporating Family History",
        cases: 5083,
        controls: 67_127,
      }),
    ).toMatchObject({ eligible: false, code: "FAMILY_HISTORY_MODEL_EXCLUDED" });
    expect(
      classifyColocEligibility({
        datasetId: "koges",
        phenocode: "KoGES_DM",
        label: "Diabetes",
        category: "Disease",
        cases: 5083,
        controls: 67_127,
      }),
    ).toMatchObject({ eligible: true, colocType: "cc", n: 72_210 });

    // CKB
    expect(
      classifyColocEligibility({
        datasetId: "ckb",
        phenocode: "ABO",
        label: "ABO",
        category: "Plasma proteome",
        samples: 3968,
      }),
    ).toMatchObject({ eligible: true, colocType: "quant", n: 3968 });
    expect(
      classifyColocEligibility({
        datasetId: "ckb",
        phenocode: "I21",
        label: "Myocardial infarction",
        category: "Disease",
        cases: 5000,
        controls: 90_000,
      }),
    ).toMatchObject({ eligible: false, code: "UNCONFIRMED_BINARY_SCALE" });
    expect(
      classifyColocEligibility({
        datasetId: "ckb",
        phenocode: "I21",
        label: "Myocardial infarction",
        category: "Disease",
        cases: 5000,
        controls: 90_000,
        oddsRatio: 1.32,
      }),
    ).toMatchObject({ eligible: true, colocType: "cc", n: 95_000 });
  });

  it("classifies the 4 quantitative-only portals and CARTaGENE (quant-only pending binary confirmation)", () => {
    for (const datasetId of QUANTITATIVE_ONLY_PORTALS) {
      const res = classifyColocEligibility({ datasetId, samples: 50_000 });
      expect(res).toMatchObject({ eligible: true, colocType: "quant", n: 50_000 });
      if (datasetId === "mgi-biovu" && res.eligible) {
        expect(res.sparsePanelWarning).toBe(true);
      }
      expect(classifyColocEligibility({ datasetId, samples: null })).toMatchObject({
        eligible: false,
        code: "MISSING_SAMPLE_SIZE",
      });
    }

    expect(
      classifyColocEligibility({
        datasetId: "cartagene",
        phenocode: "E11",
        cases: 2100,
        controls: 27_000,
        samples: 29_100,
      }),
    ).toMatchObject({ eligible: false, code: "UNCONFIRMED_BINARY_SCALE" });

    expect(
      classifyColocEligibility({
        datasetId: "cartagene",
        phenocode: "Glucose",
        samples: 29_000,
      }),
    ).toMatchObject({ eligible: true, colocType: "quant", n: 29_000 });

    // Missing controls (controls: null) on a confirmed binary portal must FAIL CLOSED,
    // never silently reclassify as quantitative (only explicit controls === 0 or TPMI quantitative trait does).
    expect(
      classifyColocEligibility({
        datasetId: "finngen-r13",
        phenocode: "E4_DM2",
        label: "Type 2 diabetes",
        category: "Endocrine",
        cases: 50_000,
        controls: null,
        samples: null,
      }),
    ).toMatchObject({ eligible: false });
  });
});
