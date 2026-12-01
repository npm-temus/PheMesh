import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExportsEnabledProvider } from "@/components/ExportsEnabledProvider";
import type { AlignedForestRow } from "@/features/global-variant-compare/model";
import { GlobalColocPanel } from "./coloc-panel";
import type { ColocApiResponse } from "./contracts";

function makeRow(datasetId: string, shortName: string, ancestryGroup: "European" | "East Asian", phenocode: string): AlignedForestRow {
  return {
    rowId: `${datasetId}::${phenocode}`,
    cohort: {
      datasetId,
      datasetName: shortName,
      shortName,
      ancestryGroup,
      modality: "EHR & Disease",
      genomeBuild: "GRCh38",
      status: "ok",
      variant: {
        variantId: "10:112998590:C:T",
        chrom: "10",
        pos: 112_998_590,
        ref: "C",
        alt: "T",
        rsids: ["rs7903146"],
        nearestGenes: ["TCF7L2"],
        consequence: "intron_variant",
      },
      associations: [],
      elapsedMs: 100,
    },
    association: {
      key: `${phenocode}::study-cohort`,
      phenocode,
      label: "Type 2 diabetes",
      category: "Endocrine",
      stratumId: "study-cohort",
      stratumLabel: "Study cohort",
      pval: 1e-40,
      beta: 0.30,
      se: 0.02,
      af: 0.25,
      caseAf: null,
      controlAf: null,
      maf: 0.25,
      cases: 30_000,
      controls: 300_000,
      samples: null,
      effectScale: "log_odds",
      scaleReason: "Confirmed SAIGE logistic model",
      sourceTest: null,
    },
    aligned: {
      classification: {
        status: "aligned",
        sign: 1,
        palindromic: false,
        reason: "Exact match",
      },
      targetRef: "C",
      targetAlt: "T",
      sourceRef: "C",
      sourceAlt: "T",
      effectScale: "log_odds",
      rawBeta: 0.30,
      rawSe: 0.02,
      rawAf: 0.25,
      alignedBeta: 0.30,
      alignedSe: 0.02,
      ci95: [0.26, 0.34],
      alignedOr: 1.35,
      alignedOrCi95: [1.30, 1.40],
      alignedAf: 0.25,
      alignedCaseAf: null,
      alignedControlAf: null,
    },
  } as unknown as AlignedForestRow;
}

function makeOkResponse(overrides: Partial<ColocApiResponse> = {}): ColocApiResponse {
  return {
    schemaVersion: "phemesh-global-coloc-v1",
    status: "ok",
    snapshotId: "coloc-v1-abcdef0123456789",
    queriedAt: "2026-11-29T12:00:00.000Z",
    completedAt: "2026-11-29T12:00:01.000Z",
    targetBuild: "GRCh38",
    window: { chrom: "10", start: 112_748_590, end: 113_248_590, centerPos: 112_998_590, windowKb: 500 },
    cohort1: {
      datasetId: "ukb-topmed",
      datasetName: "UK Biobank TOPMed",
      shortName: "UKB TOPMed",
      ancestryGroup: "European",
      genomeBuild: "GRCh38",
      phenocode: "250.2",
      label: "Type 2 diabetes",
      category: "Endocrine",
      stratum: null,
      eligibility: { eligible: true, colocType: "cc", n: 400_000, s: 0.06, reason: "Confirmed" },
      ldPopulation: "EUR",
      ldStatus: "ok",
      ldMatchedSnps: 450,
      fetchedWindow: { chrom: "10", start: 112_748_590, end: 113_248_590 },
      liftover: null,
      elapsedMs: 120,
    },
    cohort2: {
      datasetId: "estbb-ukb-nmr",
      datasetName: "EstBB-UKBB NMR",
      shortName: "EstBB-UKBB NMR",
      ancestryGroup: "European",
      genomeBuild: "GRCh38",
      phenocode: "Glucose",
      label: "Glucose",
      category: "Metabolomics",
      stratum: null,
      eligibility: { eligible: true, colocType: "quant", n: 599_249, reason: "Confirmed" },
      ldPopulation: "EUR",
      ldStatus: "ok",
      ldMatchedSnps: 420,
      fetchedWindow: { chrom: "10", start: 112_748_590, end: 113_248_590 },
      liftover: null,
      elapsedMs: 140,
    },
    overlaps: [],
    coloc: {
      status: "ok",
      verdict: "colocalized_h4",
      blockCode: null,
      blockReason: null,
      flags: ["MULTI_SIGNAL_WARNING", "OVERLAP_OVERRIDE_ACTIVE", "LOCAL_OVERLAP_UNVERIFIED"],
      priors: { p1: 1e-4, p2: 1e-4, p12: 1e-5 },
      cohort1SdY: null,
      cohort2SdY: 1.0,
      cohort1PriorVar: 0.04,
      cohort2PriorVar: 0.0225,
      harmonization: {
        cohort1ValidSnps: 500,
        cohort2ValidSnps: 480,
        intersectionSnps: 420,
        alignedSnps: 410,
        flippedSnps: 10,
        strandFlippedSnps: 0,
        excludedPalindromicAmbiguous: 0,
        excludedStrandFlipSuspected: 0,
        excludedIncompatible: 0,
        excludedMultiallelicAmbiguous: 0,
        palindromicNearHalfCount: 0,
      },
      posteriors: { ppH0: 0, ppH1: 0, ppH2: 0, ppH3: 0.01, ppH4: 0.99 },
      priorSensitivity: [
        { p12: 1e-6, ppH0: 0, ppH1: 0, ppH2: 0, ppH3: 0.08, ppH4: 0.92 },
        { p12: 1e-5, ppH0: 0, ppH1: 0, ppH2: 0, ppH3: 0.01, ppH4: 0.99 },
      ],
      priorRobustH4: true,
      cohort1Cs: {
        validSnpCount: 500,
        csSize: 4,
        csMass: 0.96,
        retainedSnpsInIntersection: 4,
        retainedMass: 0.96,
        retainedFraction: 1,
        leadVariantId: "10:112998590:C:T",
        leadPip: 0.6,
        leadMlogp: 120,
        snps: [],
      },
      cohort2Cs: {
        validSnpCount: 480,
        csSize: 3,
        csMass: 0.96,
        retainedSnpsInIntersection: 3,
        retainedMass: 0.96,
        retainedFraction: 1,
        leadVariantId: "10:112998590:C:T",
        leadPip: 0.65,
        leadMlogp: 45,
        snps: [],
      },
      jointCs: [
        {
          variantId: "10:112998590:C:T",
          chrom: "10",
          pos: 112_998_590,
          ref: "C",
          alt: "T",
          rsid: "rs7903146",
          pip: 0.985,
          cumPip: 0.985,
          beta1: 0.32,
          se1: 0.015,
          pval1: 1e-120,
          mlogp1: 120,
          beta2: 0.22,
          se2: 0.025,
          pval2: 1e-45,
          mlogp2: 45,
        },
      ],
      jointCsSize: 1,
      csNarrowingFactor: { vsMinSingleCs: 3, vsCohort1Cs: 4, vsCohort2Cs: 3 },
      spaDiscordance: {
        flagged: false,
        maxAbsMlogpDiff: 0.1,
        worstRatio: 1,
        discordantSnps: [],
        sensitivityPosteriors: null,
        verdictChanged: false,
      },
      multiSignalWarnings: [
        {
          cohort: 1,
          leadVariantId: "10:112998590:C:T",
          secondaryVariantId: "10:112999090:C:T",
          secondaryPos: 112_999_090,
          secondaryPval: 1e-8,
          secondaryMlogp: 8.0,
          r2ToLead: 0.0625,
          rToLead: 0.25,
          usedSignedLd: true,
          leadZ: 25,
          conditionalZ: 6.49,
        },
      ],
      intersectionSeries: [],
    },
    message: null,
    sources: [],
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("GlobalColocPanel overlap blocking UX and explicit conditional-PIP labels", () => {
  it("renders blocked_overlap fail-closed state and lets the user trigger diagnostic override with allowOverlap=true", async () => {
    const blockedResponse = makeOkResponse({
      status: "blocked_overlap",
      overlaps: [
        {
          id: "ukb",
          label: "UK Biobank sample overlap",
          datasetIds: ["ukb-topmed", "estbb-ukb-nmr"],
          explanation: "UK Biobank participants appear across UKB TOPMed and EstBB-UKBB NMR.",
        },
      ],
      coloc: {
        ...makeOkResponse().coloc!,
        status: "blocked_overlap",
        verdict: "blocked_overlap",
        blockCode: "OVERLAP_FORBIDDEN",
        blockReason: "Blocked fail-closed due to UK Biobank sample overlap.",
        flags: ["OVERLAP_FORBIDDEN"],
        posteriors: null,
        priorSensitivity: [],
        jointCs: [],
        jointCsSize: 0,
        multiSignalWarnings: [],
      },
      message: "Blocked fail-closed due to UK Biobank sample overlap.",
    });
    const diagnosticResponse = makeOkResponse({
      overlaps: blockedResponse.overlaps,
    });

    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      requestedUrls.push(url);
      return Response.json(url.includes("allowOverlap=true") ? diagnosticResponse : blockedResponse);
    });
    vi.stubGlobal("fetch", fetchMock);

    const rows = [
      makeRow("ukb-topmed", "UKB TOPMed", "European", "250.2"),
      makeRow("estbb-ukb-nmr", "EstBB-UKBB NMR", "European", "Glucose"),
    ];

    render(
      <ExportsEnabledProvider enabled={true}>
        <GlobalColocPanel rows={rows} />
      </ExportsEnabledProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Run 500 kb coloc\.abf/i }));

    await waitFor(() => {
      expect(screen.getByText(/OVERLAP_FORBIDDEN \(fail-closed\)/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/no PP_H4 or joint credible set computed/i)).toBeInTheDocument();
    expect(screen.queryByText(/Posterior PP_H4/i)).not.toBeInTheDocument();
    expect(requestedUrls[0]).toContain("allowOverlap=false");

    // Click the inline diagnostic override button.
    fireEvent.click(screen.getByRole("button", { name: /Run diagnostic override \(allow overlap\)/i }));

    await waitFor(() => {
      expect(screen.getByText(/Colocalized \(PP_H4 ≥ 0\.80\)/i)).toBeInTheDocument();
    });
    expect(requestedUrls[1]).toContain("allowOverlap=true");
    expect(screen.getByText(/OVERLAP_OVERRIDE_ACTIVE:/i)).toBeInTheDocument();
    expect(screen.getByText(/LOCAL_OVERLAP_UNVERIFIED:/i)).toBeInTheDocument();

    // Explicit Conditional PIP P(SNP | H4) labeling alongside PP_H4, prior robustness, and MULTI_SIGNAL_WARNING.
    expect(screen.getByRole("columnheader", { name: /Conditional PIP P\(SNP \| H4\)/i })).toBeInTheDocument();
    expect(screen.getByText(/assumes a single shared causal variant/i)).toBeInTheDocument();
    expect(screen.getByText(/Prior-robust across p₁₂ sweep/i)).toBeInTheDocument();
    expect(screen.getByText(/MULTI_SIGNAL_WARNING active/i)).toBeInTheDocument();
    expect(screen.getByText(/r = 0\.250, r² = 0\.063, Z_cond = 6\.49/i)).toBeInTheDocument();
  });

  it("renders dual-panel mirror + LocusCompare workbench, 5-hypothesis bar, PIP toggle, window control, focal-window action, and synchronized CS row pinning", async () => {
    const richResponse = makeOkResponse({
      cohort1: {
        ...makeOkResponse().cohort1,
        ldRefVariantId: "10:112998590:C:T",
      },
      cohort2: {
        ...makeOkResponse().cohort2,
        ldRefVariantId: "10:112998590:C:T",
      },
      genes: [
        {
          id: "ENSG00000148737",
          name: "TCF7L2",
          type: "protein_coding",
          start: 112_950_000,
          end: 113_160_000,
          strand: "+",
          exons: [
            [112_950_000, 112_955_000],
            [113_150_000, 113_160_000],
          ],
          transcriptId: "ENST00000369397",
          linked: false,
        },
      ],
      coloc: {
        ...makeOkResponse().coloc!,
        pvalClampedRecovered: { cohort1: 0, cohort2: 14 },
        multiSignalWarnings: [
          {
            cohort: 2,
            leadVariantId: "10:112998590:C:T",
            secondaryVariantId: "10:112840000:A:G",
            secondaryPos: 112_840_000,
            secondaryPval: 1e-12,
            secondaryMlogp: 12,
            r2ToLead: 0.02,
            rToLead: 0.14,
            usedSignedLd: true,
            leadZ: 62,
            conditionalZ: 6.1,
          },
        ],
        jointCs: [
          {
            variantId: "10:112998590:C:T",
            chrom: "10",
            pos: 112_998_590,
            ref: "C",
            alt: "T",
            rsid: "rs7903146",
            pip: 0.99,
            cumPip: 0.99,
            pip1: 0.62,
            pip2: 0.71,
            beta1: 0.32,
            se1: 0.015,
            pval1: 1e-120,
            mlogp1: 120,
            r2_1: 1.0,
            beta2: 0.62,
            se2: 0.01,
            pval2: 1e-300,
            mlogp2: 838.4,
            r2_2: 1.0,
          },
        ],
        intersectionSeries: [
          {
            variantId: "10:112840000:A:G",
            chrom: "10",
            pos: 112_840_000,
            ref: "A",
            alt: "G",
            rsid: "rs1000",
            beta1: 0.02,
            se1: 0.015,
            pval1: 0.18,
            mlogp1: 0.74,
            af1: 0.3,
            r2_1: null,
            beta2: 0.07,
            se2: 0.01,
            pval2: 1e-12,
            mlogp2: 12,
            af2: 0.3,
            r2_2: 0.02,
            snpPpH4: 0.001,
            inJointCs: false,
            pip1: 0.01,
            pip2: 0.04,
            inCs1: false,
            inCs2: true,
          },
          {
            variantId: "10:112998590:C:T",
            chrom: "10",
            pos: 112_998_590,
            ref: "C",
            alt: "T",
            rsid: "rs7903146",
            beta1: 0.32,
            se1: 0.015,
            pval1: 1e-120,
            mlogp1: 120,
            af1: 0.25,
            r2_1: 1.0,
            beta2: 0.62,
            se2: 0.01,
            pval2: 1e-300,
            mlogp2: 838.4,
            af2: 0.25,
            r2_2: 1.0,
            snpPpH4: 0.99,
            inJointCs: true,
            pip1: 0.62,
            pip2: 0.71,
            inCs1: true,
            inCs2: true,
          },
        ],
      },
    });

    const requestedUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        requestedUrls.push(url);
        return Response.json(richResponse);
      }),
    );

    const rows = [
      makeRow("ukb-topmed", "UKB TOPMed", "European", "250.2"),
      makeRow("estbb-ukb-nmr", "EstBB-UKBB NMR", "European", "Glucose"),
    ];

    render(
      <ExportsEnabledProvider enabled={true}>
        <GlobalColocPanel rows={rows} />
      </ExportsEnabledProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Run 500 kb coloc\.abf/i }));

    await waitFor(() => {
      expect(screen.getByText(/Chromosome 10 position \(Mb · GRCh38\)/i)).toBeInTheDocument();
    });

    // 5-hypothesis posterior strip, conditional H4 ratio, direction concordance, and lead distance.
    expect(screen.getByRole("region", { name: /Five-hypothesis posterior distribution/i })).toBeInTheDocument();
    expect(screen.getByText(/PP_H4 \/ \(PP_H3 \+ PP_H4\) = 99\.0%/i)).toBeInTheDocument();
    expect(screen.getByText(/Concordant β₁·β₂ > 0/i)).toBeInTheDocument();
    expect(screen.getByText(/Same lead SNP/i)).toBeInTheDocument();

    // Dual-panel visuals: Mirror plot axes + gene track + LocusCompare + CVD-safe legend + clamping note.
    expect(screen.getAllByText(/^−log₁₀\(p\)$/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/\/\/ compressed upper axis \(>20\)/i)).toBeInTheDocument();
    expect(screen.getByText("TCF7L2")).toBeInTheDocument();
    expect(screen.getByText("LocusCompare")).toBeInTheDocument();
    expect(screen.getByText("No LD")).toBeInTheDocument();
    expect(screen.getByText("Cohort lead")).toBeInTheDocument();
    expect(screen.getByText("Single-cohort CS")).toBeInTheDocument();
    expect(screen.getByText(/Upstream p-value clamping recovered:/i)).toBeInTheDocument();
    expect(screen.getByText(/EstBB-UKBB NMR: 14 variant\(s\)/i)).toBeInTheDocument();
    expect(screen.getByText(/e−839/i)).toBeInTheDocument();

    // PIP (CS) track toggle switches Y-axis to single-cohort PIP.
    fireEvent.click(screen.getByRole("button", { name: /PIP \(CS\)/i }));
    expect(screen.getByText(/^Single-cohort PIP$/)).toBeInTheDocument();

    // Clicking the Joint CS variant row pins it in the shared inspector strip.
    fireEvent.click(screen.getByRole("button", { name: "rs7903146" }));
    expect(screen.getByRole("button", { name: "Unpin" })).toBeInTheDocument();

    // Focal-window suggestion triggers re-run at windowKb=250 when secondary signal lies >110 kb from center.
    fireEvent.click(screen.getByRole("button", { name: /Re-run in 250 kb focal window/i }));
    await waitFor(() => {
      expect(requestedUrls.some((u) => u.includes("windowKb=250"))).toBe(true);
    });
  });

  it("swaps cohorts, switches window size via segmented control, toggles diagnostic overrides, and guards identical cohort pairs", async () => {
    const requestedUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        requestedUrls.push(url);
        return Response.json(makeOkResponse());
      }),
    );

    const rows = [
      makeRow("ukb-topmed", "UKB TOPMed", "European", "250.2"),
      makeRow("bbj-pheweb", "BBJ", "East Asian", "T2D"),
    ];

    render(
      <ExportsEnabledProvider enabled={true}>
        <GlobalColocPanel rows={rows} />
      </ExportsEnabledProvider>,
    );

    const cohort1Select = screen.getByLabelText("Coloc Cohort 1") as HTMLSelectElement;
    const cohort2Select = screen.getByLabelText("Coloc Cohort 2") as HTMLSelectElement;
    expect(cohort1Select.value).toBe("ukb-topmed::250.2");
    expect(cohort2Select.value).toBe("bbj-pheweb::T2D");

    // Swap Discovery and Target cohorts.
    fireEvent.click(screen.getByRole("button", { name: /Swap Cohort 1 and Cohort 2/i }));
    expect(cohort1Select.value).toBe("bbj-pheweb::T2D");
    expect(cohort2Select.value).toBe("ukb-topmed::250.2");

    // Switch window to 250 kb via segmented control, switch CS gate to 60%, and toggle diagnostic overrides.
    fireEvent.click(screen.getByRole("button", { name: "250 kb" }));
    expect(screen.getByRole("button", { name: "250 kb" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "60%" }));
    expect(screen.getByRole("button", { name: "60%" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByLabelText(/Allow HLA region/i));
    fireEvent.click(screen.getByLabelText(/Allow overlapping cohorts/i));

    fireEvent.click(screen.getByRole("button", { name: /Run 250 kb coloc\.abf/i }));
    await waitFor(() => {
      expect(requestedUrls.length).toBe(1);
    });
    expect(requestedUrls[0]).toContain("dataset1=bbj-pheweb");
    expect(requestedUrls[0]).toContain("dataset2=ukb-topmed");
    expect(requestedUrls[0]).toContain("ref=C");
    expect(requestedUrls[0]).toContain("alt=T");
    expect(requestedUrls[0]).toContain("windowKb=250");
    expect(requestedUrls[0]).toContain("minCsCoverage=0.60");
    expect(requestedUrls[0]).toContain("allowHla=true");
    expect(requestedUrls[0]).toContain("allowOverlap=true");

    // Switching away to 500 kb and back to 250 kb restores the cached result immediately without re-fetching.
    fireEvent.click(screen.getByRole("button", { name: "500 kb" }));
    expect(screen.queryByText(/Posterior PP_H4/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "250 kb" }));
    expect(screen.getByText(/Posterior PP_H4/i)).toBeInTheDocument();
    expect(requestedUrls.length).toBe(1);

    // Selecting the same cohort for both disables Run and shows a clear hint.
    fireEvent.change(cohort2Select, { target: { value: cohort1Select.value } });
    expect(screen.getByText(/Select two distinct cohorts/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Run 250 kb coloc\.abf/i })).toBeDisabled();
  });
});
