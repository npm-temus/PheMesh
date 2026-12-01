import { beforeEach, describe, expect, it, vi } from "vitest";

/* A factory with no `importOriginal`: the real module reads the data tree. */
const queries = vi.hoisted(() => ({ getTraitTopLoci: vi.fn(), getRelatedTraits: vi.fn() }));
vi.mock("@/lib/pheweb/queries", () => queries);

import { LOCI_CAP, leadLocus, loadLoci, loadTraitLoci, relatedLinks } from "@/features/phenotype-page/server";
import { locusFromEvidence, locusFromHit, locusFromPoint } from "@/features/phenotype-page/locus";
import type { ManhattanPointModel, ManhattanVariantEvidence } from "@/features/visualizations-next/phenotype/manhattan/contracts";
import { type Ancestry } from "@/lib/constants";
import { SAMPLE_ANCESTRY_IDS as ANCESTRIES } from "@/lib/ancestry-fixtures";
import type { PhewebSeries, PhewebTopHit } from "@/lib/pheweb/catalog";

function hit(ancestry: Ancestry, variantId: string, pval: number): PhewebTopHit {
  const [chrom, pos, ref, alt] = variantId.split(":");
  return {
    phenocode: `B_${ancestry}`,
    trait: "fan31_bmi",
    ancestry,
    traitLabel: "BMI",
    category: "Anthropometry",
    variantId,
    chrom,
    pos: Number(pos),
    ref,
    alt,
    rsids: ["rs1"],
    nearestGenes: ["FTO"],
    pval,
    beta: 0.1,
    se: 0.01,
    af: 0.2,
    maf: 0.2,
    numSignificantInPeak: 2,
  };
}

const BANGLADESH = [hit("bangladesh", "16:53767042:T:C", 1e-12), hit("bangladesh", "5:154176115:A:T", 3e-9)];
const PAKISTAN = [hit("pakistan", "11:117649835:A:G", 5e-8)];

beforeEach(() => {
  queries.getTraitTopLoci.mockReset();
  queries.getRelatedTraits.mockReset();
  queries.getTraitTopLoci.mockReturnValue(new Map<Ancestry, PhewebTopHit[]>([["bangladesh", BANGLADESH], ["pakistan", PAKISTAN]]));
});

describe("loadTraitLoci", () => {
  it("reads the trait's top hits ONCE, capped at the page's limit, however many leads it is asked for", () => {
    const { loci, leadFor } = loadTraitLoci("fan31_bmi", "bangladesh");
    for (const ancestry of ANCESTRIES) leadFor(ancestry);
    expect(loci.length).toBeGreaterThan(0);
    expect(queries.getTraitTopLoci).toHaveBeenCalledExactlyOnceWith("fan31_bmi", LOCI_CAP);
  });

  it("lists the selected stratum's loci strongest first, as the table and inspector read them", () => {
    const { loci } = loadTraitLoci("fan31_bmi", "bangladesh");
    expect(loci.map((locus) => locus.id)).toEqual(["16:53767042:T:C", "5:154176115:A:T"]);
    expect(loci).toEqual(BANGLADESH.map(locusFromHit));
    expect(loci.every((locus) => locus.isLocus)).toBe(true);
  });

  it("names the selected stratum's lead with the SAME object as the table's first row", () => {
    const { loci, leadFor } = loadTraitLoci("fan31_bmi", "bangladesh");
    expect(leadFor("bangladesh")).toBe(loci[0]);
  });

  it("gives another stratum's lead from the head of that stratum's own list", () => {
    const { leadFor } = loadTraitLoci("fan31_bmi", "bangladesh");
    expect(leadFor("pakistan")).toEqual(locusFromHit(PAKISTAN[0]));
    expect(leadFor("pakistan")?.id).toBe("11:117649835:A:G");
  });

  it("has no lead for a stratum with no hits, and no loci when the selected stratum has none", () => {
    const { leadFor } = loadTraitLoci("fan31_bmi", "bangladesh");
    expect(leadFor("srilanka")).toBeNull();
    expect(leadFor("all-mega")).toBeNull();

    const empty = loadTraitLoci("fan31_bmi", "srilanka");
    expect(empty.loci).toEqual([]);
    expect(empty.leadFor("srilanka")).toBeNull();
    expect(empty.leadFor("bangladesh")?.id).toBe("16:53767042:T:C");
  });

  it("is empty for a trait with no top hits at all", () => {
    queries.getTraitTopLoci.mockReturnValue(new Map());
    const { loci, leadFor } = loadTraitLoci("not_a_trait", "all-mega");
    expect(loci).toEqual([]);
    for (const ancestry of ANCESTRIES) expect(leadFor(ancestry)).toBeNull();
  });
});

describe("the one-stratum entry points", () => {
  it("loadLoci is the selected stratum's list and leadLocus its head", () => {
    expect(loadLoci("fan31_bmi", "bangladesh")).toEqual(loadTraitLoci("fan31_bmi", "bangladesh").loci);
    expect(leadLocus("fan31_bmi", "bangladesh")?.id).toBe("16:53767042:T:C");
    expect(leadLocus("fan31_bmi", "pakistan")?.id).toBe("11:117649835:A:G");
    expect(leadLocus("fan31_bmi", "srilanka")).toBeNull();
  });
});

describe("relatedLinks", () => {
  it("links each related phenotype to the same stratum, labelled with its display name", () => {
    queries.getRelatedTraits.mockReturnValue([
      { trait: "fan31_weight", traitLabel: "Body Weight" },
      { trait: "fan31_fat mass", traitLabel: "Fat Mass" },
    ] as unknown as PhewebSeries[]);
    expect(relatedLinks("fan31_bmi", "pakistan")).toEqual([
      { label: "Body Weight", href: "/pheno/fan31_weight?ancestry=pakistan" },
      { label: "Fat Mass", href: "/pheno/fan31_fat%20mass?ancestry=pakistan" },
    ]);
    expect(queries.getRelatedTraits).toHaveBeenCalledWith("fan31_bmi", "pakistan");
  });
});

describe("optional locus annotations", () => {
  it("carries consequence and case/control AF from top hits while omitting absent fields", () => {
    const plain = locusFromHit(BANGLADESH[0]);
    expect("consequence" in plain).toBe(false);
    expect("caseAf" in plain).toBe(false);
    expect("controlAf" in plain).toBe(false);

    const enriched = locusFromHit({
      ...BANGLADESH[0],
      consequence: "intergenic_variant",
      caseAf: 0.42,
      controlAf: 0.14,
    });
    expect(enriched).toMatchObject({
      consequence: "intergenic_variant",
      caseAf: 0.42,
      controlAf: 0.14,
    });
  });

  it("carries consequence and optional case/control AF through locusFromPoint and locusFromEvidence", () => {
    const point = {
      recordId: "6:31321100:T:C",
      associationId: null,
      chrom: "6",
      pos: 31321100,
      ref: "T",
      alt: "C",
      variantId: "6:31321100:T:C",
      rsids: ["rs1"],
      pval: 0,
      q: 323,
      geneName: "HLA-B",
      nearestGenes: ["HLA-B"],
      consequence: "regulatory_region_variant",
      isPeak: true,
      significantInPeak: 40,
      beta: 2.1,
      se: null,
      af: 0.14,
      maf: 0.14,
      x: 100,
      y: 20,
      color: "#b42318",
      atPValueFloor: true,
      isGenomeWideSignificant: true,
      isPeakCandidate: true,
      extraStats: { case_af: 0.42, control_af: 0.138 },
    } as ManhattanPointModel;

    expect(locusFromPoint(point)).toMatchObject({
      consequence: "regulatory_region_variant",
      caseAf: 0.42,
      controlAf: 0.138,
    });

    const evidence: ManhattanVariantEvidence = {
      associationId: null,
      associationRecordCount: null,
      sourceRank: null,
      sourceRecordNumber: null,
      variantId: "6:31321100:T:C",
      chrom: "6",
      pos: 31321100,
      ref: "T",
      alt: "C",
      pval: 1e-12,
      beta: 0.5,
      se: 0.05,
      af: 0.2,
      maf: 0.2,
      geneName: "HLA-B",
      consequence: "missense_variant",
    };

    expect(locusFromPoint(point, evidence)).toMatchObject({
      consequence: "missense_variant",
      caseAf: 0.42,
      controlAf: 0.138,
    });
    expect(locusFromEvidence(evidence, 5)).toMatchObject({
      consequence: "missense_variant",
      sig: 5,
    });
    expect("caseAf" in locusFromEvidence(evidence, 5)).toBe(false);
  });
});
