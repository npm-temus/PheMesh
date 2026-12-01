import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AboutSection, type RelatedLink } from "@/features/phenotype-page/about-section";
import { CANDIDATE_TEXT, GENOME_WIDE_TEXT } from "@/features/phenotype-page/answer";
import { strata } from "@/features/phenotype-page/test-fixtures";
import { lambdaCaveat } from "@/lib/ancestry";
import { SAMPLE_ANCESTRY_IDS as ANCESTRIES, SAMPLE_LOOKUP } from "@/lib/ancestry-fixtures";

const NO_RESULT = { tested: null, genomeWide: 0, candidate: 0, lambda: null, lead: null } as const;
const NULL_STRATUM = { ...NO_RESULT, status: "null" } as const;
const MISSING_STRATUM = { ...NO_RESULT, status: "missing" } as const;

const FOOTNOTE = `* ${lambdaCaveat(SAMPLE_LOOKUP, "all-mega")}`;

function mount(
  overrides: Parameters<typeof strata>[0] = {},
  related: readonly RelatedLink[] = [],
  ancestryLabel = "Bangladesh",
  category?: string | null,
) {
  return render(
    <AboutSection
      strata={strata(overrides)}
      related={related}
      ancestryLabel={ancestryLabel}
      ancestries={SAMPLE_LOOKUP}
      category={category}
    />,
  );
}

const table = () => screen.getByRole("table", { name: "Association summary for each ancestry" });
/** The cells of the row headed `label`, header excluded, in column order. */
const cellsOf = (label: string) =>
  within(within(table()).getByRole("rowheader", { name: label }).closest("tr")!).getAllByRole("cell").map((cell) => cell.textContent);

describe("the metrics table", () => {
  it("has a column for the metric and one for each of the four strata, in the data's order", () => {
    mount();
    const headers = within(table()).getAllByRole("columnheader").map((header) => header.textContent);
    expect(headers).toEqual(["Metric", ...ANCESTRIES.map((ancestry) => SAMPLE_LOOKUP.label(ancestry))]);
  });

  it("is labelled, and sits in a region named for the section", () => {
    mount();
    expect(screen.getByRole("region", { name: "About this phenotype" })).toBeInTheDocument();
    expect(table()).toBeInTheDocument();
  });

  it("shows every metric for every stratum", () => {
    mount();
    expect(cellsOf("Variants tested")).toEqual(Array(4).fill("1,000,000"));
    expect(cellsOf(`Loci ≤ ${GENOME_WIDE_TEXT}`)).toEqual(Array(4).fill("3"));
    expect(cellsOf(`Loci ≤ ${CANDIDATE_TEXT}`)).toEqual(Array(4).fill("4"));
    const bestP = cellsOf("Best p-value");
    expect(bestP).toHaveLength(4);
    for (const cell of bestP) {
      expect(cell).toContain("1.09 times 10 to the power of minus 19");
      expect(cell).toContain("1.09×10−19");
    }
    expect(cellsOf("λGC (median)")).toEqual(["1.000*", "1.000", "1.000", "1.000"]);
  });

  it("shows supplied sample, case and control counts while leaving missing counts missing", () => {
    mount({ bangladesh: { numSamples: 4321, numCases: 0, numControls: 4321 }, pakistan: MISSING_STRATUM });
    expect(cellsOf("Samples")).toEqual(["—", "4,321", "Not analyzed", "—"]);
    expect(cellsOf("Cases")).toEqual(["—", "0", "Not analyzed", "—"]);
    expect(cellsOf("Controls")).toEqual(["—", "4,321", "Not analyzed", "—"]);
  });

  it("omits participant-count rows when the source supplies none", () => {
    mount();
    for (const name of ["Samples", "Cases", "Controls"]) {
      expect(within(table()).queryByRole("rowheader", { name })).not.toBeInTheDocument();
    }
  });

  it("says Not analysed, in every row, for a stratum that was never run", () => {
    mount({ pakistan: MISSING_STRATUM });
    for (const row of ["Variants tested", `Loci ≤ ${GENOME_WIDE_TEXT}`, `Loci ≤ ${CANDIDATE_TEXT}`, "Best p-value", "λGC (median)"]) {
      expect(cellsOf(row)[2], row).toBe("Not analyzed");
      expect(cellsOf(row)[1], row).not.toBe("Not analyzed");
    }
    // Nothing more to say about it, so no Status row either.
    expect(screen.queryByRole("rowheader", { name: "Status" })).not.toBeInTheDocument();
  });

  it("shows a dash, not a number, for what a stratum with no association lacks, and adds a Status row", () => {
    mount({ bangladesh: NULL_STRATUM, pakistan: MISSING_STRATUM });
    for (const row of ["Variants tested", `Loci ≤ ${GENOME_WIDE_TEXT}`, `Loci ≤ ${CANDIDATE_TEXT}`, "Best p-value", "λGC (median)"]) {
      expect(cellsOf(row)[1], row).toBe("—");
    }
    expect(cellsOf("Status")).toEqual(["", "No association returned", "Not analyzed in this release", ""]);
  });

  it("shows a best p of zero as the superscript bound it is, never as 0 and never in words", () => {
    mount({ srilanka: { lead: { ...strata()[0].lead!, p: 0, atFloor: true } } });
    const value = cellsOf("Best p-value")[3] ?? "";
    expect(value).toContain("less than 10 to the power of minus 308");
    expect(value.replace(/\s/g, " ")).toContain("< 10−308");
    expect(value).not.toMatch(/floor/i);
  });
});

describe("the pooled lambda's footnote", () => {
  const footnote = () => screen.queryByText(FOOTNOTE);

  it("stars the pooled stratum's lambda and no other", () => {
    mount();
    expect(cellsOf("λGC (median)")).toEqual(["1.000*", "1.000", "1.000", "1.000"]);
  });

  it("explains the star below the table", () => {
    mount();
    const note = footnote();
    expect(note).toBeInTheDocument();
    expect(table().compareDocumentPosition(note!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it.each(ANCESTRIES)("is there whichever stratum the page is on (%s), not only the pooled one", (ancestry) => {
    mount({}, [], SAMPLE_LOOKUP.label(ancestry));
    expect(footnote()).toBeInTheDocument();
  });

  it("is drawn once", () => {
    mount();
    expect(screen.getAllByText(FOOTNOTE)).toHaveLength(1);
  });

  it("is absent, with no star, when no lambda was supplied for the pooled stratum", () => {
    mount({ "all-mega": { lambda: null } });
    expect(cellsOf("λGC (median)")).toEqual(["—", "1.000", "1.000", "1.000"]);
    expect(footnote()).not.toBeInTheDocument();
  });

  it("is absent when no stratum has a lambda at all", () => {
    mount({ "all-mega": { lambda: null }, bangladesh: { lambda: null }, pakistan: { lambda: null }, srilanka: { lambda: null } });
    expect(cellsOf("λGC (median)")).toEqual(["—", "—", "—", "—"]);
    expect(footnote()).not.toBeInTheDocument();
  });

  it("is absent when the pooled stratum was never run, even if the data still carries a lambda for it", () => {
    // The cell reads Not analysed and carries no star, so a footnote would explain nothing on the page.
    mount({ "all-mega": { ...MISSING_STRATUM, lambda: 1 } });
    expect(cellsOf("λGC (median)")[0]).toBe("Not analyzed");
    expect(footnote()).not.toBeInTheDocument();
  });

  it("is there when the pooled stratum was analysed but returned no association, if it has a lambda", () => {
    mount({ "all-mega": { ...NULL_STRATUM, lambda: 1.02 } });
    expect(cellsOf("λGC (median)")[0]).toBe("1.020*");
    expect(footnote()).toBeInTheDocument();
  });
});

describe("the related phenotypes", () => {
  const related: RelatedLink[] = [
    { label: "waist circumference", href: "/pheno/fan31_waist" },
    { label: "hip circumference", href: "/pheno/fan31_hip" },
  ];

  it("lists each as a link to its page, under the stratum on screen", () => {
    mount({}, related, "Pakistan");
    const card = screen.getByRole("heading", { name: "Related phenotypes" }).parentElement!;
    expect(within(card).getByText("Same category · Pakistan")).toBeInTheDocument();
    expect(within(card).getAllByRole("link")).toHaveLength(2);
    expect(within(card).getByRole("link", { name: "waist circumference" })).toHaveAttribute("href", "/pheno/fan31_waist");
    expect(within(card).getByRole("link", { name: "hip circumference" })).toHaveAttribute("href", "/pheno/fan31_hip");
  });

  it("says there are none, instead of an empty list", () => {
    mount({}, [], "Sri Lanka");
    const card = screen.getByRole("heading", { name: "Related phenotypes" }).parentElement!;
    expect(within(card).getByText("No other phenotype shares this category in Sri Lanka.")).toBeInTheDocument();
    expect(within(card).queryByRole("link")).not.toBeInTheDocument();
    expect(within(card).queryByRole("list")).not.toBeInTheDocument();
  });

  it("shows a category-specific heading and honest ranking subtitle when category is supplied, and pairs side-by-side for single-cohort releases", () => {
    render(
      <AboutSection
        strata={strata().slice(0, 1)}
        related={related}
        ancestryLabel="Study cohort"
        ancestries={SAMPLE_LOOKUP}
        category="digestive"
        publicSummary
      />,
    );
    const heading = screen.getByRole("heading", { name: "More in Digestive" });
    const card = heading.parentElement!;
    expect(within(card).getByText("Ranked by code proximity & signal · Study cohort")).toBeInTheDocument();
    expect(card.parentElement).toHaveClass("min-[1000px]:grid-cols-2");
    expect(table()).not.toHaveClass("min-w-[560px]");
  });
});

describe("the reading notes", () => {
  it("are present and collapsed", () => {
    mount();
    expect(screen.getByRole("button", { name: /How to read this page/ })).toHaveAttribute("aria-expanded", "false");
  });
});
