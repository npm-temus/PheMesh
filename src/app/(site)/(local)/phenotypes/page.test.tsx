import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Facet } from "@/components/FilterSidebar";
import { GeneLinks } from "@/components/associations/GeneLinks";
import type { PhewebSeries } from "@/lib/pheweb/catalog";

/* The page is an async server component: the data module is replaced by a seam, and the three
   client components that read the router (search + sort, facets, paging) report what the page
   handed them. What is under test is the page's own decisions: what it asks the data for, which
   facets and columns it offers, and what each row says and opens. */
const mocks = vi.hoisted(() => ({
  getCategories: vi.fn(),
  searchPhenotypes: vi.fn(),
  getCatalog: vi.fn(),
}));

vi.mock("@/lib/pheweb/queries", () => ({
  getCategories: mocks.getCategories,
  searchPhenotypes: mocks.searchPhenotypes,
  isPhenoSortKey: (value: string) =>
    ["best_pval", "trait", "num_peaks", "num_samples", "num_cases", "num_tested"].includes(value),
}));
vi.mock("@/lib/pheweb/catalog", () => ({
  getCatalog: mocks.getCatalog,
}));
vi.mock("@/components/ListControls", () => ({
  default: (props: { entityNoun: string; sortBy: string; total: number; page: number; searchPlaceholder?: string; sortOptions: readonly { key: string }[] }) => (
    <div
      data-testid="controls"
      data-noun={props.entityNoun}
      data-sort-by={props.sortBy}
      data-total={props.total}
      data-page={props.page}
      data-search-placeholder={props.searchPlaceholder ?? ""}
      data-sort-keys={props.sortOptions.map((option) => option.key).join(",")}
    />
  ),
}));
vi.mock("@/components/FilterSidebar", () => ({
  default: ({ facets }: { facets: Facet[] }) => (
    <ul data-testid="facets">
      {facets.map((facet) => (
        <li
          key={facet.param}
          data-param={facet.param}
          data-kind={facet.kind}
          data-description={facet.kind === "toggle" ? (facet.description ?? "") : undefined}
        >
          {facet.kind === "toggle" ? facet.label : `${facet.title}: ${facet.options.map((o) => `${o.label} ${o.count}`).join(", ")}`}
        </li>
      ))}
    </ul>
  ),
}));
vi.mock("@/components/Pagination", () => ({
  default: (props: { page: number; totalPages: number }) => (
    <div data-testid="pagination" data-page={props.page} data-total-pages={props.totalPages} />
  ),
}));

import PhenotypesPage from "./page";

/** A phenotype as the list receives it: the series that stands for it, in whichever stratum is strongest. */
function row(trait: string, traitLabel: string, over: Partial<PhewebSeries> = {}): PhewebSeries {
  const ancestry = over.ancestry ?? "all-mega";
  return {
    phenocode: ancestry === "all-mega" ? trait : `B_${trait}`,
    trait, ancestry, traitLabel, category: "Anthropometry",
    numPeaks: 19, secondaryNumPeaks: 30, gcLambdaAtHundredth: null, lambdaGC: 1, numVariantsTested: 3_814_707,
    best: { variantId: "16:53767042:T:C", chrom: "16", pos: 53767042, ref: "T", alt: "C", rsids: [], nearestGenes: ["SEC16B"], pval: 2e-22 },
    bestEffect: null,
    ...over,
  };
}

const BMI = row("fan31_bmi", "BMI");
// Its strongest stratum is Bangladesh's, whose phenocode carries the stratum prefix.
const SPECIFIC = row("fan8_height_value", "Body Height", {
  ancestry: "bangladesh", numPeaks: 5, numVariantsTested: 2_438_616,
  best: { variantId: "15:48134287:A:G", chrom: "15", pos: 48134287, ref: "A", alt: "G", rsids: [], nearestGenes: ["SLC24A5"], pval: 3.7e-55 },
});

async function renderPage(searchParams: Record<string, string | string[] | undefined> = {}) {
  return render(await PhenotypesPage({ searchParams: Promise.resolve(searchParams) }));
}

beforeEach(() => {
  mocks.getCategories.mockReset().mockReturnValue([
    { category: "Anthropometry", count: 9 },
    { category: "Clinical Chemistry", count: 1 },
  ]);
  mocks.searchPhenotypes.mockReset().mockReturnValue({ rows: [SPECIFIC, BMI], total: 2 });
  mocks.getCatalog.mockReset().mockReturnValue({ series: [SPECIFIC, BMI] });
});

describe("PhenotypesPage: one row per phenotype", () => {
  it("has no ancestry column and no ancestry filter", async () => {
    await renderPage();
    const headers = screen.getAllByRole("columnheader").map((th) => th.textContent);
    expect(headers).toEqual([
      "Phenotype",
      "Category",
      "Variants tested",
      "λGC",
      "Signal",
      "Top variant",
      "Best P-value",
      "Nearest gene",
    ]);
    const facets = within(screen.getByTestId("facets")).getAllByRole("listitem");
    expect(facets.map((li) => li.getAttribute("data-param"))).toEqual(["sig", "cat"]);
    expect(screen.queryByText(/ancestry/i, { selector: "th, li" })).not.toBeInTheDocument();
  });

  it("counts the domains in phenotypes, as the data hands them over", async () => {
    await renderPage();
    expect(screen.getByTestId("facets")).toHaveTextContent("Category: Anthropometry 9, Clinical Chemistry 1");
  });

  it("displays pipe-delimited categories with slash separators while preserving raw filter values", async () => {
    const raw = "Diseases|Medication and supplements";
    mocks.getCategories.mockReturnValue([{ category: raw, count: 3 }]);
    mocks.searchPhenotypes.mockReturnValue({ rows: [row("mpv", "Mean platelet volume", { category: raw })], total: 1 });
    await renderPage({ cat: raw });
    expect(mocks.searchPhenotypes).toHaveBeenCalledWith(expect.objectContaining({ categories: [raw] }));
    expect(screen.getByTestId("facets")).toHaveTextContent("Category: Diseases / Medication and supplements 3");
    const body = screen.getAllByRole("rowgroup")[1];
    expect(body).toHaveTextContent("Diseases / Medication and supplements");
    expect(body).not.toHaveTextContent(raw);
  });

  it("asks for phenotypes, and says so", async () => {
    await renderPage({ q: "height", sig: "1", cat: "Anthropometry", sortBy: "num_peaks", page: "2" });
    expect(mocks.searchPhenotypes).toHaveBeenCalledExactlyOnceWith({
      q: "height", categories: ["Anthropometry"], sigOnly: true, sortBy: "num_peaks", page: 2, limit: 25,
    });
    expect(screen.getByTestId("controls")).toHaveAttribute("data-noun", "phenotypes");
    expect(screen.getByTestId("controls")).toHaveAttribute("data-total", "2");
  });

  it("ignores an ancestry filter left in an old link instead of forwarding it", async () => {
    await renderPage({ anc: "bangladesh" });
    expect(mocks.searchPhenotypes.mock.calls[0][0]).not.toHaveProperty("ancestries");
  });

  it("shows a phenotype once, by its trait id, and opens the stratum of the series it shows", async () => {
    await renderPage();
    const body = screen.getAllByRole("rowgroup")[1];
    const rows = within(body).getAllByRole("row");
    expect(rows).toHaveLength(2);

    const [height, bmi] = rows;
    const heightLink = within(height).getByRole("link", { name: "Body Height" });
    expect(heightLink).toHaveAttribute("href", "/pheno/fan8_height_value?ancestry=bangladesh");
    expect(bmi).toBeDefined();
    expect(within(bmi).getByRole("link", { name: "BMI" })).toHaveAttribute("href", "/pheno/fan31_bmi?ancestry=all-mega");

    // The id under the name is the trait, not the Bangladesh series' `B_` phenocode.
    expect(height).toHaveTextContent("fan8_height_value");
    expect(height).not.toHaveTextContent("B_fan8_height_value");
    // No ancestry is named on the row, and every figure is that one series'.
    expect(height).not.toHaveTextContent(/bangladesh/i);
    expect(height).toHaveTextContent("2,438,616");
    expect(height).toHaveTextContent("5 sig.");
  });

  it("links a row's gene to the regional plot of the series it shows", async () => {
    await renderPage();
    const [height] = within(screen.getAllByRole("rowgroup")[1]).getAllByRole("row");
    const href = within(height).getByRole("link", { name: "SLC24A5" }).getAttribute("href")!;
    const params = new URLSearchParams(href.split("?")[1]);
    expect(href.startsWith("/gene/SLC24A5?")).toBe(true);
    expect(params.get("trait")).toBe("fan8_height_value");
    expect(params.get("ancestry")).toBe("bangladesh");
  });

  it("explains what a row is, without asking the reader to know about ancestries", async () => {
    await renderPage();
    expect(screen.getByText(/Each row is one phenotype, shown for the ancestry with its strongest association/)).toBeInTheDocument();
    expect(screen.queryByText(/phenotype × ancestry/)).not.toBeInTheDocument();
  });

  it("says plainly when nothing matches", async () => {
    mocks.searchPhenotypes.mockReturnValue({ rows: [], total: 0 });
    await renderPage({ q: "zzz" });
    expect(screen.getByText("No phenotypes match these filters.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("normalizes repeated scalar params to their first value to match client searchParams.get()", async () => {
    await renderPage({
      q: ["height", "bmi"],
      sig: ["1", "0"],
      sortBy: ["num_peaks", "trait"],
      page: ["2", "9"],
      cat: ["Anthropometry"],
    });
    expect(mocks.searchPhenotypes).toHaveBeenCalledExactlyOnceWith({
      q: "height", categories: ["Anthropometry"], sigOnly: true, sortBy: "num_peaks", page: 2, limit: 25,
    });
  });

  it("clamps an out-of-range page to totalPages before slicing and displaying controls", async () => {
    mocks.searchPhenotypes
      .mockReturnValueOnce({ rows: [], total: 30 })
      .mockReturnValueOnce({ rows: [BMI], total: 30 });
    await renderPage({ page: "5" });
    expect(mocks.searchPhenotypes.mock.calls).toEqual([
      [{ q: "", categories: [], sigOnly: false, sortBy: "best_pval", page: 5, limit: 25 }],
      [{ q: "", categories: [], sigOnly: false, sortBy: "best_pval", page: 2, limit: 25 }],
    ]);
    expect(screen.getByTestId("controls")).toHaveAttribute("data-page", "2");
    expect(screen.getByTestId("pagination")).toHaveAttribute("data-page", "2");
    expect(screen.getByTestId("pagination")).toHaveAttribute("data-total-pages", "2");
    expect(screen.getByRole("link", { name: "BMI" })).toBeInTheDocument();
  });

  it("computes showVariantsTested from the catalog rather than current-page rows", async () => {
    // Catalog has variant counts, even though the current page's row has none (or filter matched 0 rows).
    mocks.getCatalog.mockReturnValue({ series: [SPECIFIC] });
    mocks.searchPhenotypes.mockReturnValue({ rows: [row("uncounted", "Uncounted", { numVariantsTested: null })], total: 1 });
    const first = await renderPage();
    expect(screen.getByTestId("controls").getAttribute("data-sort-keys")).toContain("num_tested");
    expect(screen.getByRole("columnheader", { name: "Variants tested" })).toBeInTheDocument();
    first.unmount();

    // Even when no rows match the current filter, the catalog still supports num_tested sorting.
    mocks.searchPhenotypes.mockReturnValue({ rows: [], total: 0 });
    const second = await renderPage({ q: "zzz" });
    expect(screen.getByTestId("controls").getAttribute("data-sort-keys")).toContain("num_tested");
    second.unmount();

    // When no series in the catalog reports variant counts, hide the column and sort option.
    mocks.getCatalog.mockReturnValue({ series: [row("uncounted", "Uncounted", { numVariantsTested: null })] });
    mocks.searchPhenotypes.mockReturnValue({ rows: [row("uncounted", "Uncounted", { numVariantsTested: null })], total: 1 });
    await renderPage();
    expect(screen.getByTestId("controls").getAttribute("data-sort-keys")).not.toContain("num_tested");
    expect(screen.queryByRole("columnheader", { name: "Variants tested" })).not.toBeInTheDocument();
  });

  it("preserves comma-containing category values while supporting legacy comma-delimited links", async () => {
    const endocrine = "Endocrine, nutritional and metabolic diseases";
    mocks.getCategories.mockReturnValue([
      { category: "Anthropometry", count: 9 },
      { category: "Clinical Chemistry", count: 1 },
      { category: endocrine, count: 4 },
    ]);

    const first = await renderPage({ cat: [endocrine, "Anthropometry"] });
    expect(mocks.searchPhenotypes).toHaveBeenCalledWith({
      q: "",
      categories: [endocrine, "Anthropometry"],
      sigOnly: false,
      sortBy: "best_pval",
      page: 1,
      limit: 25,
    });
    first.unmount();

    mocks.searchPhenotypes.mockClear();
    const second = await renderPage({ cat: endocrine });
    expect(mocks.searchPhenotypes).toHaveBeenCalledWith({
      q: "",
      categories: [endocrine],
      sigOnly: false,
      sortBy: "best_pval",
      page: 1,
      limit: 25,
    });
    second.unmount();

    mocks.searchPhenotypes.mockClear();
    await renderPage({ cat: "Anthropometry,Clinical Chemistry" });
    expect(mocks.searchPhenotypes).toHaveBeenCalledWith({
      q: "",
      categories: ["Anthropometry", "Clinical Chemistry"],
      sigOnly: false,
      sortBy: "best_pval",
      page: 1,
      limit: 25,
    });
  });

  it("ignores sortBy=num_tested when variant counts are not supplied and computes showCategory from the catalog", async () => {
    mocks.getCatalog.mockReturnValue({
      series: [row("uncounted", "Uncounted", { numVariantsTested: null, category: null })],
    });
    // Current page rows have no category, but the full dataset catalog has categories.
    mocks.getCategories.mockReturnValue([{ category: "Anthropometry", count: 9 }]);
    mocks.searchPhenotypes.mockReturnValue({
      rows: [row("uncounted", "Uncounted", { numVariantsTested: null, category: null })],
      total: 1,
    });

    const first = await renderPage({ sortBy: "num_tested" });
    expect(mocks.searchPhenotypes).toHaveBeenCalledExactlyOnceWith({
      q: "",
      categories: [],
      sigOnly: false,
      sortBy: "best_pval",
      page: 1,
      limit: 25,
    });
    expect(screen.getByTestId("controls")).toHaveAttribute("data-sort-by", "best_pval");
    expect(screen.getByRole("columnheader", { name: "Category" })).toBeInTheDocument();
    first.unmount();

    // When no categories exist in the dataset catalog, omit the Category column.
    mocks.getCategories.mockReturnValue([]);
    await renderPage();
    expect(screen.queryByRole("columnheader", { name: "Category" })).not.toBeInTheDocument();
  });

  it("renders a visible page heading, quiet count pill, genome build, single-click category facet, and search placeholder", async () => {
    await renderPage();
    const heading = screen.getByRole("heading", { level: 1, name: "Phenotypes" });
    expect(heading.className).not.toContain("sr-only");
    expect(screen.getByText("2 phenotypes")).toBeInTheDocument();
    expect(screen.getByText("GRCh38")).toBeInTheDocument();
    expect(screen.getByTestId("controls")).toHaveAttribute(
      "data-search-placeholder",
      "Search phenotypes, codes, categories, genes, or lead variants…",
    );
    const facetItems = within(screen.getByTestId("facets")).getAllByRole("listitem");
    expect(facetItems[0]).toHaveAttribute("data-description", "p ≤ 5×10⁻⁸");
    expect(facetItems[1]).toHaveAttribute("data-kind", "multi");
  });

  it("shows Cases / Controls, GC λ0.01, Top variant with rsID, and mixed sample sort options when supplied", async () => {
    const caseControl = row("celiac", "Celiac disease", {
      numVariantsTested: null,
      lambdaGC: null,
      gcLambdaAtHundredth: 1.42,
      numCases: 1_846,
      numControls: 333_378,
      numSamples: 335_224,
      best: {
        variantId: "6:32605884:G:A",
        chrom: "6",
        pos: 32605884,
        ref: "G",
        alt: "A",
        rsids: ["rs2187668", "rs9999999"],
        nearestGenes: ["HLA-DQA1"],
        pval: 1e-120,
      },
    });
    const quantitative = row("height", "Standing height", {
      numVariantsTested: null,
      lambdaGC: null,
      gcLambdaAtHundredth: 1.18,
      numCases: null,
      numControls: null,
      numSamples: 361_194,
      best: {
        variantId: "9:136120091:GGGGGGGGGGGG:A",
        chrom: "9",
        pos: 136120091,
        ref: "GGGGGGGGGGGG",
        alt: "A",
        rsids: ["rs9411471"],
        nearestGenes: ["ABO"],
        pval: 1e-80,
      },
    });
    const missing = row("other", "Other trait", {
      numVariantsTested: null,
      lambdaGC: null,
      gcLambdaAtHundredth: null,
      numCases: null,
      numControls: null,
      numSamples: null,
      best: null,
    });
    mocks.getCatalog.mockReturnValue({ series: [caseControl, quantitative, missing] });
    mocks.searchPhenotypes.mockReturnValue({ rows: [caseControl, quantitative, missing], total: 3 });

    await renderPage();
    const headers = screen.getAllByRole("columnheader").map((th) => th.textContent);
    expect(headers).toEqual([
      "Phenotype",
      "Category",
      "Cases / Controls",
      "GC λ0.01",
      "Signal",
      "Top variant",
      "Best P-value",
      "Nearest gene",
    ]);
    expect(screen.getByTestId("controls").getAttribute("data-sort-keys")).toBe(
      "best_pval,num_peaks,trait,num_cases,num_samples",
    );
    expect(
      screen.getByText(
        (_, node) =>
          node?.tagName === "P" &&
          /GC λ0\.01 is reported at the 0\.01 tail quantile/.test(node.textContent ?? ""),
      ),
    ).toBeInTheDocument();

    const bodyRows = within(screen.getAllByRole("rowgroup")[1]).getAllByRole("row");
    expect(bodyRows[0]).toHaveTextContent("1,846 / 333,378");
    expect(bodyRows[0]).toHaveTextContent("1.42");
    const variantLink = within(bodyRows[0]).getByRole("link", { name: "6:32,605,884 G/A" });
    expect(variantLink).toHaveAttribute("href", "/variant/6%3A32605884%3AG%3AA");
    expect(bodyRows[0]).toHaveTextContent("rs2187668 +1");

    expect(bodyRows[1]).toHaveTextContent("361,194");
    expect(bodyRows[1]).toHaveTextContent("1.18");
    const truncatedVariant = within(bodyRows[1]).getByRole("link", { name: "9:136,120,091 GGGGGGGGG…/A" });
    expect(truncatedVariant).toHaveAttribute("title", "9:136,120,091 GGGGGGGGGGGG/A — open variant PheWAS");
    expect(bodyRows[1]).toHaveTextContent("rs9411471");

    expect(within(bodyRows[2]).getAllByText("—").length).toBeGreaterThanOrEqual(4);
  });

  it("shows a Samples column and Largest N sort without Most cases when only total sample counts are supplied", async () => {
    const quantitative = row("height", "Standing height", {
      numVariantsTested: null,
      lambdaGC: null,
      numSamples: 361_194,
    });
    mocks.getCatalog.mockReturnValue({ series: [quantitative] });
    mocks.searchPhenotypes.mockReturnValue({ rows: [quantitative], total: 1 });

    await renderPage({ sortBy: "num_cases" });
    const headers = screen.getAllByRole("columnheader").map((th) => th.textContent);
    expect(headers).toEqual(["Phenotype", "Category", "Samples", "Signal", "Top variant", "Best P-value", "Nearest gene"]);
    expect(screen.getByTestId("controls").getAttribute("data-sort-keys")).toBe("best_pval,num_peaks,trait,num_samples");
    expect(screen.getByTestId("controls")).toHaveAttribute("data-sort-by", "best_pval");
    const [onlyRow] = within(screen.getAllByRole("rowgroup")[1]).getAllByRole("row");
    expect(onlyRow).toHaveTextContent("361,194");
  });

  it("offers Most cases without redundant Largest N on purely case-control catalogs", async () => {
    const caseControl = row("t2d", "Type 2 diabetes", {
      numVariantsTested: null,
      lambdaGC: null,
      numCases: 45_383,
      numControls: 132_032,
      numSamples: null,
    });
    mocks.getCatalog.mockReturnValue({ series: [caseControl] });
    mocks.searchPhenotypes.mockReturnValue({ rows: [caseControl], total: 1 });

    await renderPage({ sortBy: "num_cases" });
    expect(screen.getByTestId("controls").getAttribute("data-sort-keys")).toBe("best_pval,num_peaks,trait,num_cases");
    expect(screen.getByTestId("controls")).toHaveAttribute("data-sort-by", "num_cases");
  });

  it("renders multi-gene nearest lists as compact inline links with top-aligned cells and balanced column width", async () => {
    const genes = ["UGT1A10", "UGT1A4", "UGT1A5", "UGT1A6", "UGT1A7", "UGT1A8", "UGT1A9"];
    const bili = row("Bili", "Total Bilirubin, heme byproduct excreted by liver", {
      category: "Liver function",
      numVariantsTested: null,
      numPeaks: 5,
      best: {
        variantId: "2:233760233:C:T",
        chrom: "2",
        pos: 233760233,
        ref: "C",
        alt: "T",
        rsids: [],
        nearestGenes: genes,
        pval: 0,
      },
    });
    mocks.getCatalog.mockReturnValue({ series: [bili] });
    mocks.searchPhenotypes.mockReturnValue({ rows: [bili], total: 1 });

    await renderPage();
    const geneHeader = screen.getByRole("columnheader", { name: "Nearest gene" });
    expect(geneHeader.className).not.toContain("w-[1%]");

    const [onlyRow] = within(screen.getAllByRole("rowgroup")[1]).getAllByRole("row");
    const cells = onlyRow.querySelectorAll("th, td");
    for (const cell of cells) {
      expect(cell.className).toContain("align-top");
    }

    const geneCell = cells[cells.length - 1];
    expect(geneCell.textContent).toBe(genes.join(", "));
    for (const gene of genes) {
      const link = within(geneCell as HTMLElement).getByRole("link", { name: gene });
      expect(link.className).not.toContain("border-[#e2e4e8]");
    }
  });
});

describe("GeneLinks", () => {
  it("links every gene inline, comma separated, and shows a dash when there is none", () => {
    const { container, rerender } = render(<GeneLinks genes={["APOE", "PCSK9"]} />);
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveTextContent("APOE");
    expect(links[0]).toHaveAttribute("href", "/gene/APOE");
    expect(container.textContent).toBe("APOE, PCSK9");

    rerender(<GeneLinks genes={[]} />);
    expect(container.textContent).toBe("—");
  });
});
