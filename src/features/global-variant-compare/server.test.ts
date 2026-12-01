import { describe, expect, it } from "vitest";
import { LOCAL_DATASET } from "@/lib/datasets";
import type { LocalDatasetMetadata } from "@/lib/pheweb/local-dataset";
import type { CohortAssociationCandidate, CohortVariantResult, ParsedCompareQuery } from "./contracts";
import { ORIENTATION_PRIORITY, selectDefaultOrientation, toDatasetDescriptor } from "./server";

function makeAssoc(patch: Partial<CohortAssociationCandidate> = {}): CohortAssociationCandidate {
  const phenocode = patch.phenocode ?? "T2D";
  const stratumId = patch.stratumId ?? "study-cohort";
  return {
    key: `${phenocode}::${stratumId}`,
    phenocode,
    label: "Type 2 diabetes",
    category: "Disease",
    stratumId,
    stratumLabel: "Study cohort",
    pooled: false,
    pval: 1e-20,
    atFloor: false,
    beta: 0.25,
    se: 0.02,
    af: 0.1,
    caseAf: null,
    controlAf: null,
    maf: null,
    samples: 100_000,
    cases: 10_000,
    controls: 90_000,
    consequence: "intron_variant",
    effectScale: "log_odds",
    phenoHref: `/datasets/bbj/pheno/${phenocode}`,
    ...patch,
  };
}

function makeCohort(
  datasetId: string,
  ref: string,
  alt: string,
  associations: readonly CohortAssociationCandidate[],
  ancestryGroup: CohortVariantResult["ancestryGroup"] = "East Asian",
): CohortVariantResult {
  return {
    datasetId,
    datasetName: datasetId,
    shortName: datasetId,
    ancestryGroup,
    modality: "Multi-domain",
    genomeBuild: datasetId === "bbj" || datasetId === "ukb-saige" ? "GRCh37" : "GRCh38",
    apiLabel: "PheWeb 1",
    cohortLabel: null,
    binaryEffectScale: "log_odds",
    participants: "100,000",
    dataUsageUrl: null,
    homeHref: `/datasets/${datasetId}`,
    status: "ready",
    resolutionMethod: "rsid_autocomplete",
    variant: {
      variantId: `10:112998590:${ref}:${alt}`,
      chrom: "10",
      pos: 112998590,
      ref,
      alt,
      rsids: ["rs7903146"],
      geneName: "TCF7L2",
      consequence: "intron_variant",
      variantHref: `/datasets/${datasetId}/variant/10%3A112998590%3A${ref}%3A${alt}`,
    },
    strata: [{ id: "study-cohort", label: "Study cohort", pooled: false }],
    associations,
    totalAssociations: associations.length,
    retrievedAt: "2026-11-30T00:00:00.000Z",
    elapsedMs: 100,
  };
}

const RSID_QUERY: ParsedCompareQuery = {
  kind: "rsid",
  rsid: "rs7903146",
  raw: "rs7903146",
};

describe("global-variant-compare server orientation & descriptor metadata", () => {
  it("ranks canonical reference portals ahead of ckb and mgi-biovu in ORIENTATION_PRIORITY", () => {
    const idxOf = (id: string) => ORIENTATION_PRIORITY.indexOf(id);
    for (const canonical of ["finngen-r13", "ukb-topmed", "estbb", "tpmi", "ukb-saige", "bbj", "koges"]) {
      expect(idxOf(canonical)).toBeGreaterThanOrEqual(0);
      expect(idxOf(canonical)).toBeLessThan(idxOf("ckb"));
      expect(idxOf(canonical)).toBeLessThan(idxOf("mgi-biovu"));
    }
  });

  it("prioritizes visible trait-matched cohorts over unmatched background portals when selecting default orientation", () => {
    const ckbUnmatched = makeCohort(
      "ckb",
      "T",
      "C",
      [makeAssoc({ phenocode: "ABO", label: "Plasma ABO protein", category: "Plasma proteome" })],
      "East Asian",
    );
    const finngenUnmatched = makeCohort(
      "finngen-r13",
      "T",
      "C",
      [makeAssoc({ phenocode: "HEIGHT", label: "Standing height", category: "Anthropometric" })],
      "European",
    );
    const bbjMatched = makeCohort(
      "bbj",
      "C",
      "T",
      [makeAssoc({ phenocode: "ASTHMA", label: "Asthma", category: "ICD10 J" })],
      "East Asian",
    );

    // With traitFilter="asthma", sole visible discovery row (bbj) anchors orientation instead of unmatched finngen-r13 or ckb.
    expect(
      selectDefaultOrientation(RSID_QUERY, [ckbUnmatched, finngenUnmatched, bbjMatched], {
        traitFilter: "asthma",
      }),
    ).toEqual({ ref: "C", alt: "T" });

    // Even without a trait filter, canonical bbj outranks ckb so ckb's swapped rare-variant alleles do not override bbj.
    expect(selectDefaultOrientation(RSID_QUERY, [ckbUnmatched, bbjMatched])).toEqual({
      ref: "C",
      alt: "T",
    });

    // Ready cohort with 0 associations yields to a cohort with visible associations.
    const finngenEmpty = makeCohort("finngen-r13", "T", "C", [], "European");
    expect(selectDefaultOrientation(RSID_QUERY, [finngenEmpty, bbjMatched])).toEqual({
      ref: "C",
      alt: "T",
    });

    // When no cohort matches traitFilter, fallback still prefers canonical portals ahead of ckb / mgi-biovu.
    expect(
      selectDefaultOrientation(RSID_QUERY, [ckbUnmatched, bbjMatched], {
        traitFilter: "nonexistent trait",
      }),
    ).toEqual({ ref: "C", alt: "T" });

    // Explicit variant_id query always honors the queried orientation directly.
    const coordQuery: ParsedCompareQuery = {
      kind: "variant_id",
      variant: { chrom: "10", pos: 112998590, ref: "G", alt: "A" },
      canonicalId: "10:112998590:G:A",
      requestedBuild: "GRCh38",
      raw: "10:112998590:G:A",
    };
    expect(selectDefaultOrientation(coordQuery, [bbjMatched])).toEqual({ ref: "G", alt: "A" });
  });

  it("forwards local dataset identityStatus, overlapGroups, and declaredDisjointPublic onto compare descriptors", () => {
    const localWithDecl: LocalDatasetMetadata = {
      ...LOCAL_DATASET,
      identityStatus: "confirmed",
      overlapGroups: ["ukb"],
      declaredDisjointPublic: false,
    };
    const desc = toDatasetDescriptor(localWithDecl);
    expect(desc.identityStatus).toBe("confirmed");
    expect(desc.overlapGroups).toEqual(["ukb"]);
    expect(desc.declaredDisjointPublic).toBe(false);
  });
});
