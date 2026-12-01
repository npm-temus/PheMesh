import axe from "axe-core";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DatasetProvider } from "@/components/DatasetProvider";
import { SAMPLE_ANCESTRIES } from "@/lib/ancestry-fixtures";
import type { AncestryInfo } from "@/lib/ancestry";
import type { PhewebTopHit } from "@/lib/pheweb/catalog";

const nav = vi.hoisted(() => ({ pathname: "/top-hits" }));
const saveFileSpy = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
}));

vi.mock("@/features/top-hits/export", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/top-hits/export")>();
  return {
    ...actual,
    saveFile: saveFileSpy,
  };
});

import { TopHitsExplorer, type TopHitsExplorerProps } from "./top-hits-explorer";

async function axeViolations(container: HTMLElement) {
  const result = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
}

const SINGLE_COHORT: readonly AncestryInfo[] = [
  { id: "study-cohort", label: "Study cohort", color: "#2d5da1", pooled: false },
];

const SAMPLE_HITS: readonly PhewebTopHit[] = [
  {
    phenocode: "272.1",
    trait: "272.1",
    ancestry: "all-mega",
    traitLabel: "Hyperlipidemia",
    category: "endocrine/metabolic",
    variantId: "1:109274968:G:T",
    chrom: "1",
    pos: 109274968,
    ref: "G",
    alt: "T",
    rsids: ["rs12740374"],
    nearestGenes: ["CELSR2", "PSRC1", "SORT1"],
    pval: 0,
    beta: -0.412,
    se: 0,
    af: 0.221,
    maf: 0.221,
    numSignificantInPeak: 85,
  },
  {
    phenocode: "272.11",
    trait: "272.11",
    ancestry: "all-mega",
    traitLabel: "Hypercholesterolemia",
    category: "endocrine/metabolic",
    variantId: "1:109274968:G:T",
    chrom: "1",
    pos: 109274968,
    ref: "G",
    alt: "T",
    rsids: ["rs12740374"],
    nearestGenes: ["CELSR2", "PSRC1", "SORT1"],
    pval: 1.2e-180,
    beta: -0.39,
    se: 0.015,
    af: 0.221,
    maf: 0.221,
    numSignificantInPeak: 72,
  },
  {
    phenocode: "714.1",
    trait: "714.1",
    ancestry: "bangladesh",
    traitLabel: "Rheumatoid arthritis",
    category: "musculoskeletal|autoimmune",
    variantId: "6:32605235:A:G",
    chrom: "6",
    pos: 32605235,
    ref: "A",
    alt: "G",
    rsids: ["rs9272346"],
    nearestGenes: ["HLA-DQA1"],
    pval: 4.5e-60,
    beta: 0.68,
    se: 0.041,
    af: 0.38,
    maf: 0.38,
    numSignificantInPeak: 210,
  },
  {
    phenocode: "250.2",
    trait: "250.2",
    ancestry: "pakistan",
    traitLabel: "Type 2 diabetes",
    category: "endocrine/metabolic",
    variantId: "10:112998590:C:T",
    chrom: "10",
    pos: 112998590,
    ref: "C",
    alt: "T",
    rsids: ["rs7903146", "rs7903146_alt"],
    nearestGenes: ["TCF7L2"],
    pval: 2.1e-42,
    beta: 0.31,
    se: 0.022,
    af: 0.295,
    maf: 0.295,
    numSignificantInPeak: 44,
  },
];

function renderExplorer(overrides: Partial<TopHitsExplorerProps> = {}) {
  const props: TopHitsExplorerProps = {
    hits: SAMPLE_HITS,
    total: 1356,
    cap: 1000,
    ancestries: SAMPLE_ANCESTRIES,
    genomeBuild: "GRCh38",
    publicSource: false,
    datasetId: "local",
    releaseId: "rel-test",
    releaseKind: "manifest",
    ...overrides,
  };
  return render(
    <DatasetProvider>
      <TopHitsExplorer {...props} />
    </DatasetProvider>,
  );
}

beforeEach(() => {
  nav.pathname = "/top-hits";
  saveFileSpy.mockReset();
});

describe("TopHitsExplorer", () => {
  it("renders summary KPI strip, hides zero SE underflow cleanly, exposes accessible table semantics, and passes axe", async () => {
    const { container } = renderExplorer();

    // Summary strip metrics
    const summaryList = screen.getByLabelText("Top hits summary");
    const peakLociTile = within(summaryList).getByText("Peak loci").closest("div")!;
    expect(within(peakLociTile).getByText("4")).toBeInTheDocument();
    expect(within(peakLociTile).getByText("of 1,356 · capped")).toBeInTheDocument();
    const uniqueTile = within(summaryList).getByText("Unique variants").closest("div")!;
    expect(within(uniqueTile).getByText("3")).toBeInTheDocument();
    expect(within(uniqueTile).getByText("1 across traits & groups")).toBeInTheDocument();
    const phenoTile = within(summaryList).getByText("Phenotypes").closest("div")!;
    expect(within(phenoTile).getByText("4")).toBeInTheDocument();
    expect(within(summaryList).getByText(/less than 10 to the power of minus 308/i)).toBeInTheDocument();

    // Semantic table landmarks and attributes
    const region = screen.getByRole("region", { name: "Top associations" });
    expect(region).toHaveAttribute("tabindex", "0");
    expect(container.querySelector("thead")?.className).not.toContain("sticky");
    for (const th of container.querySelectorAll("thead th")) {
      expect(th).toHaveAttribute("scope", "col");
    }

    // SE = 0 on underflowed row NEVER renders (0.000)
    expect(container.textContent).not.toContain("(0.000)");
    const underflowSe = screen.getByTitle("Standard error unavailable (p-value underflow)");
    expect(underflowSe).toHaveTextContent("(—)");

    // Regional plot, Variant, Gene, and Phenotype links
    expect(screen.getAllByRole("link", { name: "Regional plot" })).toHaveLength(4);
    expect(screen.getByRole("link", { name: "Hyperlipidemia" })).toHaveAttribute(
      "href",
      "/pheno/272.1?ancestry=all-mega",
    );
    expect(screen.getByRole("link", { name: "HLA-DQA1" })).toBeInTheDocument();

    // Methodological footer explains underflow SE
    expect(
      screen.getByText(/Standard errors reported as 0 or omitted on underflowed p-values/i),
    ).toBeInTheDocument();

    expect(await axeViolations(container)).toEqual([]);
  });

  it("classifies upstream-normalized null SE on underflowed p-values when the dataset supplies SEs, and preserves export provenance when filtered", () => {
    const ukbNormalizedHits: readonly PhewebTopHit[] = [
      { ...SAMPLE_HITS[0], ancestry: "study-cohort", pval: 0, beta: 2.9, se: null },
      { ...SAMPLE_HITS[3], ancestry: "study-cohort", pval: 2.1e-42, beta: 0.31, se: 0.022 },
    ];
    const { container } = renderExplorer({
      hits: ukbNormalizedHits,
      total: 2,
      ancestries: SINGLE_COHORT,
      publicSource: true,
      datasetId: "ukb-topmed",
    });

    expect(screen.getByText("+2.900")).toBeInTheDocument();
    expect(screen.getByTitle("Standard error unavailable (p-value underflow)")).toHaveTextContent("(—)");
    expect(
      screen.getByText(/Standard errors reported as 0 or omitted on underflowed p-values/i),
    ).toBeInTheDocument();

    // Variant cell preserves min-w-[185px] so standard SNVs stay on 1 line at tablet widths
    const variantCell = screen.getByRole("link", { name: "1:109,274,968 G/T" }).closest("td")!;
    expect(variantCell.className).toContain("min-w-[185px]");

    // Filtering down to only the p=0, se=null row still exports se_unavailable_reason="underflow"
    fireEvent.change(screen.getByRole("searchbox", { name: "Search top hits" }), {
      target: { value: "Hyperlipidemia" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Filtered (1) · JSON + metadata" }));
    expect(saveFileSpy).toHaveBeenCalledTimes(1);
    const exported = JSON.parse(saveFileSpy.mock.calls[0][0].text);
    expect(exported.rows[0].se).toBeNull();
    expect(exported.rows[0].se_unavailable_reason).toBe("underflow");

    // An SE-free study (no row supplies SE) must not emit spurious (—)
    const seFreeHits = ukbNormalizedHits.map((hit) => ({ ...hit, se: null }));
    const { container: seFreeContainer } = renderExplorer({
      hits: seFreeHits,
      total: 2,
      ancestries: SINGLE_COHORT,
    });
    expect(seFreeContainer.querySelector('[title="Standard error unavailable (p-value underflow)"]')).toBeNull();
    expect(container.textContent).not.toContain("(0.000)");
  });

  it("distinguishes trait count vs collapsed row/group count in multi-stratum Unique variants pills", () => {
    nav.pathname = "/datasets/clsa/top-hits";
    const clsaHits: readonly PhewebTopHit[] = [
      // Variant A: 1 other trait ("Platelets") across 3 additional overlapping rows
      {
        ...SAMPLE_HITS[0],
        ancestry: "all-mega",
        trait: "mpv",
        traitLabel: "Mean platelet volume",
        variantId: "12:121779004:A:G",
        chrom: "12",
        pos: 121779004,
        pval: 1e-80,
        se: 0.01,
      },
      {
        ...SAMPLE_HITS[0],
        ancestry: "bangladesh",
        trait: "mpv",
        traitLabel: "Mean platelet volume",
        variantId: "12:121779004:A:G",
        chrom: "12",
        pos: 121779004,
        pval: 1e-70,
        se: 0.01,
      },
      {
        ...SAMPLE_HITS[0],
        ancestry: "all-mega",
        trait: "plt",
        traitLabel: "Platelets",
        variantId: "12:121779004:A:G",
        chrom: "12",
        pos: 121779004,
        pval: 1e-60,
        se: 0.01,
      },
      {
        ...SAMPLE_HITS[0],
        ancestry: "pakistan",
        trait: "plt",
        traitLabel: "Platelets",
        variantId: "12:121779004:A:G",
        chrom: "12",
        pos: 121779004,
        pval: 1e-50,
        se: 0.01,
      },
      // Variant B: same trait repeated across 2 other analysis groups (0 additional traits)
      {
        ...SAMPLE_HITS[3],
        ancestry: "all-mega",
        trait: "t2d",
        traitLabel: "Type 2 diabetes",
        variantId: "10:112998590:C:T",
        pval: 1e-40,
      },
      {
        ...SAMPLE_HITS[3],
        ancestry: "bangladesh",
        trait: "t2d",
        traitLabel: "Type 2 diabetes",
        variantId: "10:112998590:C:T",
        pval: 1e-30,
      },
      {
        ...SAMPLE_HITS[3],
        ancestry: "pakistan",
        trait: "t2d",
        traitLabel: "Type 2 diabetes",
        variantId: "10:112998590:C:T",
        pval: 1e-20,
      },
    ];

    renderExplorer({ hits: clsaHits, total: clsaHits.length, datasetId: "clsa", publicSource: true });

    const uniqueBtn = screen.getByRole("button", { name: /Unique variants/i });
    expect(uniqueBtn).toHaveAttribute(
      "title",
      "Collapse repeated variants across traits and analysis groups to their single strongest association",
    );
    fireEvent.click(uniqueBtn);

    expect(screen.getByText("+1 trait · 3 rows")).toBeInTheDocument();
    expect(screen.getByText("+2 groups")).toBeInTheDocument();
  });

  it("hides Ancestry column and ancestry filter on single-stratum datasets while noting cohort cleanly", async () => {
    const singleHits = SAMPLE_HITS.map((hit) => ({ ...hit, ancestry: "study-cohort" }));
    const { container } = renderExplorer({
      hits: singleHits,
      total: singleHits.length,
      ancestries: SINGLE_COHORT,
      publicSource: true,
    });

    expect(screen.queryByRole("columnheader", { name: "Ancestry" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Filter by ancestry/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Showing 1-4 of 4 loci · Study cohort · GRCh38/)).toBeInTheDocument();
    expect(screen.getByText("Public summary")).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("uses Analysis group terminology on PheWeb 2 datasets (CLSA)", () => {
    nav.pathname = "/datasets/clsa/top-hits";
    renderExplorer({
      datasetId: "clsa",
      publicSource: true,
    });

    expect(screen.getByRole("columnheader", { name: "Analysis group" })).toBeInTheDocument();
    expect(screen.getByLabelText("Filter by analysis group")).toBeInTheDocument();
  });

  it("supports Unique variants deduplication (+N trait pill), Exclude MHC, search, dropdowns, sorting, and clear all filters", async () => {
    const { container } = renderExplorer();

    // Toggle Unique variants ON
    const uniqueBtn = screen.getByRole("button", { name: /Unique variants/i });
    expect(uniqueBtn).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(uniqueBtn);
    expect(uniqueBtn).toHaveAttribute("aria-pressed", "true");

    // 4 rows collapse to 3 unique variants, and Hypercholesterolemia collapses under Hyperlipidemia
    expect(screen.getByText("Rows 1-3 of 3 matching loci")).toBeInTheDocument();
    const collapsedPill = screen.getByText("+1 trait");
    expect(collapsedPill).toHaveAttribute("title", "Also associated with: Hypercholesterolemia");

    // Toggle Exclude MHC ON
    const mhcBtn = screen.getByRole("button", { name: /Exclude MHC/i });
    expect(mhcBtn).toHaveAttribute("title", expect.stringContaining("chr6:25-35 Mb, GRCh38"));
    fireEvent.click(mhcBtn);
    expect(screen.queryByRole("link", { name: "Rheumatoid arthritis" })).not.toBeInTheDocument();
    expect(screen.getByText("Rows 1-2 of 2 matching loci")).toBeInTheDocument();

    // Search filters further and triggers friendly empty state on non-match
    const searchInput = screen.getByRole("searchbox", { name: "Search top hits" });
    fireEvent.change(searchInput, { target: { value: "NOT_A_GENE" } });
    expect(screen.getByText("No top hits match your current filters.")).toBeInTheDocument();

    // Clear all filters restores full list
    fireEvent.click(screen.getAllByRole("button", { name: "Clear all filters" })[0]);
    expect(screen.getByText("Rows 1-4 of 4 loci")).toBeInTheDocument();

    // Category dropdown (formatted label for pipe-delimited category)
    const categorySelect = screen.getByLabelText("Filter by category");
    fireEvent.change(categorySelect, { target: { value: "musculoskeletal|autoimmune" } });
    expect(screen.getByText("Rows 1-1 of 1 matching locus")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Rheumatoid arthritis" })).toBeInTheDocument();

    // Sort updates aria-sort
    fireEvent.click(screen.getByRole("button", { name: "Clear all filters" }));
    const sortSelect = screen.getByLabelText("Sort top hits");
    fireEvent.change(sortSelect, { target: { value: "effect" } });
    expect(screen.getByRole("columnheader", { name: "Effect (SE)" })).toHaveAttribute(
      "aria-sort",
      "descending",
    );

    expect(await axeViolations(container)).toEqual([]);
  });

  it("paginates across pages and updates page size", () => {
    const manyHits: PhewebTopHit[] = Array.from({ length: 30 }, (_, index) => ({
      ...SAMPLE_HITS[3],
      phenocode: `trait_${index + 1}`,
      trait: `trait_${index + 1}`,
      traitLabel: `Trait ${index + 1}`,
      variantId: `2:${100000 + index}:A:G`,
      chrom: "2",
      pos: 100000 + index,
      pval: 1e-10 * (index + 1),
    }));

    renderExplorer({ hits: manyHits, total: 30 });

    expect(screen.getByText("Rows 1-25 of 30 loci")).toBeInTheDocument();
    expect(screen.getByText("1 / 2")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous page" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText("Rows 26-30 of 30 loci")).toBeInTheDocument();
    expect(screen.getByText("2 / 2")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Rows per page"), { target: { value: "50" } });
    expect(screen.getByText("Rows 1-30 of 30 loci")).toBeInTheDocument();
    expect(screen.getByText("1 / 1")).toBeInTheDocument();
  });

  it("offers unfiltered exports by default and both filtered and all-loaded exports when filtered", () => {
    renderExplorer();

    // Unfiltered export menu
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    expect(screen.getByRole("menuitem", { name: "Top hits · TSV" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Top hits · CSV" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Top hits · JSON + metadata" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("menuitem", { name: "Top hits · TSV" }));
    expect(saveFileSpy).toHaveBeenCalledTimes(1);
    expect(saveFileSpy.mock.calls[0][0].filename).toBe("local-top-hits.tsv");

    // Apply a filter -> export menu offers both Filtered and All loaded
    fireEvent.change(screen.getByRole("searchbox", { name: "Search top hits" }), {
      target: { value: "TCF7L2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    expect(screen.getByRole("menuitem", { name: "Filtered (1) · TSV" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "All loaded (4) · TSV" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("menuitem", { name: "Filtered (1) · JSON + metadata" }));
    expect(saveFileSpy).toHaveBeenCalledTimes(2);
    expect(saveFileSpy.mock.calls[1][0].filename).toBe("local-top-hits-filtered.json");
  });

  it("omits Regional plot links when genomeBuild is null and truncates long indels with full title", () => {
    const indelHit: PhewebTopHit = {
      ...SAMPLE_HITS[3],
      variantId: "1:100:AAAAAAAAAAAAAAAAA:T",
      chrom: "1",
      pos: 100,
      ref: "AAAAAAAAAAAAAAAAA",
      alt: "T",
    };
    renderExplorer({ hits: [indelHit], total: 1, genomeBuild: null });

    expect(screen.queryByRole("link", { name: "Regional plot" })).not.toBeInTheDocument();
    const variantLink = screen.getByRole("link", { name: /1:100 AAAAAAAAAAA…\/T/ });
    expect(variantLink).toHaveAttribute("title", "1:100 AAAAAAAAAAAAAAAAA/T");
  });
});
