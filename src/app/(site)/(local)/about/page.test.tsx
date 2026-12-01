import * as localDatasetMetadata from "@/lib/pheweb/local-dataset";
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAncestryLookup, type AncestryLookup } from "@/lib/ancestry";
import { SAMPLE_LOOKUP, SECOND_RELEASE_LOOKUP } from "@/lib/ancestry-fixtures";
import type { CoverageRange } from "@/lib/pheweb/queries";
import * as datasets from "@/lib/datasets";

/**
 * WHAT THE ABOUT PAGE SAYS ABOUT THE RELEASE, as opposed to about how it was analysed.
 *
 * Cohort claims and methods must follow dataset metadata; strata and coverage
 * follow the loaded catalog. Neither a familiar phenotype nor an ancestry label
 * establishes the cohort's identity.
 */
const mocks = vi.hoisted(() => ({
  getCatalogCounts: vi.fn(),
  getAncestries: vi.fn(),
  getCoverageRange: vi.fn(),
}));
vi.mock("@/lib/pheweb/queries", () => mocks);

import AboutPage from "./page";

const COUNTS = { traits: 10, ancestries: 4, series: 40 };

async function about(options: { ancestries: AncestryLookup | null; coverage?: CoverageRange | null }) {
  mocks.getCatalogCounts.mockReturnValue(COUNTS);
  if (options.ancestries === null) {
    mocks.getAncestries.mockImplementation(() => { throw Object.assign(new Error("none"), { code: "NO_VALID_RELEASE" }); });
  } else {
    mocks.getAncestries.mockReturnValue(options.ancestries);
  }
  mocks.getCoverageRange.mockReturnValue(options.coverage ?? null);
  render(await AboutPage({}));
  return document.body.textContent?.replace(/\s+/g, " ") ?? "";
}

const SAMPLE_COVERAGE: CoverageRange = {
  smallest: { ancestry: "pakistan", variants: 1_326_984 },
  largest: { ancestry: "all-mega", variants: 3_817_368 },
  fold: 3_817_368 / 1_326_984,
};

beforeEach(() => {
  mocks.getCatalogCounts.mockReset();
  mocks.getAncestries.mockReset();
  mocks.getCoverageRange.mockReset();
});

describe("the About page for the sample release", () => {
  it("lists the populations and the pooled stratum, as it always did", async () => {
    const text = await about({ ancestries: SAMPLE_LOOKUP, coverage: SAMPLE_COVERAGE });
    expect(text).toContain(
      "Results are reported for each population separately (Bangladesh, Pakistan, Sri Lanka) and for All-mega, which pools them. All positions are on GRCh38.",
    );
  });

  it("states the pooled stratum's inflation caveat and the coverage spread from the release", async () => {
    const text = await about({ ancestries: SAMPLE_LOOKUP, coverage: SAMPLE_COVERAGE });
    expect(text).toContain("A genomic-inflation factor is reported for every stratum, including All-mega. If that stratum’s p-values were already corrected");
    expect(text).toContain(
      "Strata differ greatly in coverage. The number of variants analysed ranges from 1.33M (Pakistan) to 3.82M (All-mega), a 2.9-fold spread.",
    );
  });
});

describe("the About page for another release", () => {
  const range: CoverageRange = { smallest: { ancestry: "malay", variants: 900_000 }, largest: { ancestry: "trans", variants: 1_000_000 }, fold: 1_000_000 / 900_000 };

  it("names that release's populations and its pooled stratum, and none of the sample's", async () => {
    const text = await about({ ancestries: SECOND_RELEASE_LOOKUP, coverage: range });
    expect(text).toContain("(Chinese, Malay, Indian) and for Trans-ethnic, which pools them.");
    expect(text).toContain("including Trans-ethnic. If that stratum’s p-values");
    expect(text).toContain("ranges from 0.90M (Malay) to 1.00M (Trans-ethnic), a 1.1-fold spread");
    expect(text).not.toMatch(/Bangladesh|Pakistan|Sri Lanka|All-mega/);
  });

  it("does not call a 1.1-fold spread 'great'", async () => {
    const text = await about({ ancestries: SECOND_RELEASE_LOOKUP, coverage: range });
    expect(text).toContain("Strata differ in coverage.");
    expect(text).not.toContain("differ greatly");
  });

  it("claims nothing about pooling for a release with no pooled stratum", async () => {
    const none = createAncestryLookup(SECOND_RELEASE_LOOKUP.list.map((entry) => ({ ...entry, pooled: false })));
    const text = await about({ ancestries: none, coverage: range });
    expect(text).toContain("Results are reported for each population separately (Chinese, Malay, Indian, Trans-ethnic). All positions");
    expect(text).toContain("A genomic-inflation factor is reported for every stratum.");
    expect(text).not.toContain("corrected for genomic inflation upstream");
  });

  it("says only that coverage differs when the release reports no counts to compare", async () => {
    const text = await about({ ancestries: SECOND_RELEASE_LOOKUP, coverage: null });
    expect(text).toContain("Strata differ in coverage. The number of variants analysed differs between strata.");
  });

  it("avoids nested parentheses and repeated labels when multi-stratum labels contain parentheses", async () => {
    const parenLookup = createAncestryLookup([
      { id: "sg-all", label: "Singapore (Chinese, Malay & Indian)", color: "#584199", pooled: true },
      { id: "eur", label: "European (EUR)", color: "#2d5da1", pooled: false },
    ]);
    const crossStratumRange: CoverageRange = {
      smallest: { ancestry: "sg-all", variants: 10_090_093 },
      largest: { ancestry: "eur", variants: 12_500_000 },
      fold: 12_500_000 / 10_090_093,
    };
    const crossText = await about({ ancestries: parenLookup, coverage: crossStratumRange });
    expect(crossText).toContain(
      "Results are reported separately for European (EUR) and for Singapore (Chinese, Malay & Indian), which pools them.",
    );
    expect(crossText).toContain(
      "Strata differ in coverage. The number of variants analysed ranges from 10.09M in Singapore (Chinese, Malay & Indian) to 12.50M in European (EUR), a 1.2-fold spread.",
    );
    expect(crossText).not.toContain("(Singapore (");
    expect(crossText).not.toContain("(European (");
    expect(crossText).not.toContain("Indian))");
    expect(crossText).not.toContain("EUR))");

    const sameStratumRange: CoverageRange = {
      smallest: { ancestry: "sg-all", variants: 10_090_093 },
      largest: { ancestry: "sg-all", variants: 10_155_495 },
      fold: 10_155_495 / 10_090_093,
    };
    const sameText = await about({ ancestries: parenLookup, coverage: sameStratumRange });
    expect(sameText).toContain(
      "Variant coverage across strata. The number of variants analysed ranges from 10.09M to 10.16M, with both extremes in Singapore (Chinese, Malay & Indian).",
    );
    expect(sameText).not.toContain("1.0-fold");
  });
});

describe("the About page for a single-stratum local release", () => {
  const heliosLookup = createAncestryLookup([
    { id: "sg-all", label: "Singapore (Chinese, Malay & Indian)", color: "#584199", pooled: true },
  ]);

  it("writes clean single-cohort coverage and inflation copy without repeated labels, nested parentheses, or 1.0-fold spread", async () => {
    const coverage: CoverageRange = {
      smallest: { ancestry: "sg-all", variants: 10_090_093 },
      largest: { ancestry: "sg-all", variants: 10_155_495 },
      fold: 10_155_495 / 10_090_093,
    };
    const text = await about({ ancestries: heliosLookup, coverage });
    expect(text).toContain("Results are reported for Singapore (Chinese, Malay & Indian). All positions are on GRCh38.");
    expect(text).toContain(
      "Variant coverage. Across phenotypes in Singapore (Chinese, Malay & Indian), the number of variants analysed ranges from 10.09M to 10.16M.",
    );
    expect(text).toContain(
      "A genomic-inflation factor is reported per phenotype for Singapore (Chinese, Malay & Indian). If its p-values were already corrected",
    );
    expect(text).not.toContain("Strata differ");
    expect(text).not.toContain("1.0-fold");
    expect(text).not.toContain("(Singapore (");
    expect(text).not.toContain("Indian))");
  });

  it("reports a fold spread when a single-stratum release varies substantially across phenotypes", async () => {
    const coverage: CoverageRange = {
      smallest: { ancestry: "sg-all", variants: 4_200_000 },
      largest: { ancestry: "sg-all", variants: 10_160_000 },
      fold: 10_160_000 / 4_200_000,
    };
    const text = await about({ ancestries: heliosLookup, coverage });
    expect(text).toContain(
      "Variant coverage varies greatly. Across phenotypes in Singapore (Chinese, Malay & Indian), the number of variants analysed ranges from 4.20M to 10.16M, a 2.4-fold spread.",
    );
  });

  it("avoids a redundant range when every phenotype analyses the same number of variants", async () => {
    const coverage: CoverageRange = {
      smallest: { ancestry: "sg-all", variants: 10_160_000 },
      largest: { ancestry: "sg-all", variants: 10_160_000 },
      fold: 1,
    };
    const text = await about({ ancestries: heliosLookup, coverage });
    expect(text).toContain(
      "Variant coverage. Each phenotype in Singapore (Chinese, Malay & Indian) analyses 10.16M variants.",
    );
  });
});

describe("the About page with no readable release", () => {
  it("still renders its identity status, and names no population it cannot know", async () => {
    const text = await about({ ancestries: null });
    expect(text).toContain("About PheMesh");
    expect(text).toContain("All positions are on GRCh38.");
    expect(text).not.toContain("Results are reported for each population");
    expect(text).toContain("Cohort identity: unverified.");
    expect(text).toContain("Analysis methods and QC have not been supplied");
    expect(text).not.toMatch(/REGENIE|METAL|unverified-cohort-contact/);
  });
});

describe("dataset-specific provenance and methods", () => {
  it("uses supplied identity and methods while keeping live counts separate from release claims", async () => {
    vi.spyOn(localDatasetMetadata, "getLocalDataset").mockReturnValue({
      ...datasets.LOCAL_DATASET,
      name: "Example cohort R4",
      identityStatus: "confirmed",
      description: "Two phenotypes supplied from release 4.",
      provenance: "Verified against the release 4 manifest.",
      participants: "2,300 in the documented study",
      methods: [{ title: "Study model", text: "The dataset's documented analysis protocol." }],
    });
    const text = await about({ ancestries: SAMPLE_LOOKUP });
    expect(text).toContain("Example cohort R4");
    expect(text).toContain("Cohort identity: confirmed. Verified against the release 4 manifest.");
    expect(text).toContain("Currently serving 10 phenotypes across 40 ancestry series.");
    expect(text).toContain("Participants: 2,300 in the documented study.");
    expect(text).toContain("Study modelThe dataset's documented analysis protocol.");
    expect(text).not.toMatch(/REGENIE|METAL/);
    // Verify clean h1 -> h2 -> h3 heading hierarchy (no h3 card title above h2 methods).
    const headings = [...document.querySelectorAll("h1, h2, h3, h4")].map((el) => [el.tagName, el.textContent]);
    expect(headings).toEqual([
      ["H1", "About PheMesh"],
      ["H2", "Example cohort R4"],
      ["H2", "Analysis methods and QC"],
      ["H3", "Study model"],
      ["H2", "Interpreting these results"],
      ["H2", "Authors, affiliations and citation"],
    ]);
    expect(text).toContain("Data & AI, Temus, Singapore.");
    expect(text).toContain("Precision Health Research, Singapore (PRECISE), Singapore.");
    expect(text).toContain("Lee Kong Chian School of Medicine, Nanyang Technological University, Singapore.");
  });

  it("keeps public study information readable during a catalog outage", async () => {
    vi.spyOn(localDatasetMetadata, "getLocalDataset").mockReturnValue(datasets.DATASETS[1]);
    mocks.getCatalogCounts.mockImplementation(() => { throw new Error("catalog outage"); });
    render(await AboutPage({}));
    expect(document.body.textContent).toContain(datasets.DATASETS[1].description);
    expect(mocks.getCatalogCounts).not.toHaveBeenCalled();
  });
});
