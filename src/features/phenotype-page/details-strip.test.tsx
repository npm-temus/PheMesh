import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DetailsStrip, type PhenotypeDetails } from "@/features/phenotype-page/details-strip";
import { GENOME_BUILD } from "@/lib/constants";
import { lambdaCaveat } from "@/lib/ancestry";
import { SAMPLE_LOOKUP } from "@/lib/ancestry-fixtures";

const DETAILS = {
  category: "Anthropometric",
  trait: "fan31_bmi",
  phenocode: "BMI_31",
  lambda: 1.0234,
};

/** The strip for an ancestry of the sample release, as the page builds it: its label, and the caveat only a pooled stratum carries. */
const detailsFor = (ancestry: string): PhenotypeDetails => ({
  ...DETAILS,
  ancestry,
  ancestryLabel: SAMPLE_LOOKUP.label(ancestry),
  pooledCaveat: SAMPLE_LOOKUP.isPooled(ancestry) ? lambdaCaveat(SAMPLE_LOOKUP, ancestry) : null,
});

const FOOTNOTE = `* ${lambdaCaveat(SAMPLE_LOOKUP, "all-mega")}`;

function mount(overrides: Partial<PhenotypeDetails> = {}) {
  return render(<DetailsStrip details={{ ...detailsFor(overrides.ancestry ?? "all-mega"), ...overrides }} />);
}

/** The value paired with a label: the <dd> beside the <dt> that says it. */
const valueOf = (label: string) =>
  screen
    .getAllByRole("term")
    .find((term) => term.textContent === label)!
    .closest("div")!
    .querySelector("dd")!;

describe("DetailsStrip", () => {
  it("states six facts, each under its own label, in a region named for them", () => {
    mount();
    expect(screen.getByRole("region", { name: "Phenotype details" })).toBeInTheDocument();
    expect(screen.getAllByRole("term").map((term) => term.textContent)).toEqual([
      "Category", "Trait ID", "Phenocode", "Ancestry", "Genome build", "λGC",
    ]);
    expect(screen.getAllByRole("definition").map((value) => value.textContent)).toEqual([
      "Anthropometric", "fan31_bmi", "BMI_31", "All-mega", GENOME_BUILD, "1.023 *",
    ]);
  });

  describe("the category", () => {
    it("is a link to the phenotypes in it", () => {
      mount();
      expect(screen.getByRole("link", { name: "Anthropometric" })).toHaveAttribute("href", "/phenotypes?cat=Anthropometric");
    });

    it("is encoded in the address, so a name with spaces, an ampersand or a slash still reaches the list", () => {
      mount({ category: "Metabolic & endocrine / lipids" });
      expect(screen.getByRole("link", { name: "Metabolic & endocrine / lipids" })).toHaveAttribute(
        "href",
        "/phenotypes?cat=Metabolic%20%26%20endocrine%20%2F%20lipids",
      );
    });

    it("is a dash, not an empty link, when the phenotype has none", () => {
      mount({ category: null });
      expect(valueOf("Category")).toHaveTextContent("—");
      expect(screen.queryByRole("link")).not.toBeInTheDocument();
    });

    it("formats pipe-separated categories with slashes while keeping the raw filter value in the link", () => {
      mount({ category: "Diseases|Medication and supplements" });
      expect(screen.getByRole("link", { name: "Diseases / Medication and supplements" })).toHaveAttribute(
        "href",
        "/phenotypes?cat=Diseases%7CMedication%20and%20supplements",
      );
    });
  });

  it("inserts dot break opportunities in long phenocodes without altering their text content", () => {
    mount({ phenocode: "BLD_MPV_COM.all.combined" });
    const cell = valueOf("Phenocode");
    expect(cell).toHaveTextContent("BLD_MPV_COM.all.combined");
    expect(cell.querySelectorAll("wbr")).toHaveLength(2);
  });

  it("sets the identifiers in monospace and the descriptive facts in the page's own face", () => {
    mount();
    for (const label of ["Trait ID", "Phenocode", "Genome build", "λGC"]) expect(valueOf(label), label).toHaveClass("font-mono");
    for (const label of ["Category", "Ancestry"]) expect(valueOf(label), label).not.toHaveClass("font-mono");
  });

  describe("λGC", () => {
    it("is shown to three decimals", () => {
      mount({ ancestry: "bangladesh", lambda: 0.9996 });
      expect(valueOf("λGC")).toHaveTextContent("1.000");
    });

    it.each(["bangladesh", "all-mega"] as const)("is a dash when the release supplied none (%s)", (ancestry) => {
      mount({ ancestry, lambda: null });
      expect(valueOf("λGC")).toHaveTextContent(/^—$/);
    });

    it("carries a star and the caveat for the pooled stratum, because its value may be ~1 by construction", () => {
      mount();
      expect(valueOf("λGC")).toHaveTextContent("1.023 *");
      expect(screen.getByText(FOOTNOTE)).toBeInTheDocument();
    });

    it.each(["bangladesh", "pakistan", "srilanka"] as const)("carries neither for %s, which is not pooled", (ancestry) => {
      mount({ ancestry });
      expect(valueOf("λGC")).toHaveTextContent(/^1\.023$/);
      expect(screen.queryByText(FOOTNOTE)).not.toBeInTheDocument();
    });

    it("carries no caveat for the pooled stratum when there is no value for it to qualify", () => {
      mount({ ancestry: "all-mega", lambda: null });
      expect(valueOf("λGC")).toHaveTextContent(/^—$/);
      expect(screen.queryByText(FOOTNOTE)).not.toBeInTheDocument();
    });
  });

  describe("deduplication and sample size", () => {
    it("deduplicates Trait ID and Phenocode when they match", () => {
      mount({ trait: "557.1", phenocode: "557.1", ancestry: "bangladesh" });
      expect(screen.getAllByRole("term").map((term) => term.textContent)).toEqual([
        "Category", "Phenocode", "Ancestry", "Genome build", "λGC",
      ]);
      expect(screen.queryByText("Trait ID")).not.toBeInTheDocument();
      expect(valueOf("Phenocode")).toHaveTextContent("557.1");
    });

    it("renders case and control sample counts alongside deduplicated phenocode", () => {
      mount({
        trait: "557.1",
        phenocode: "557.1",
        ancestry: "bangladesh",
        numCases: 1846,
        numControls: 333378,
      });
      expect(screen.getAllByRole("term").map((term) => term.textContent)).toEqual([
        "Category", "Phenocode", "Ancestry", "Sample size", "Genome build", "λGC",
      ]);
      const cell = valueOf("Sample size");
      expect(cell).toHaveTextContent("1,846 cases / 333,378 controls");
      expect(cell).toHaveClass("font-mono", "tabular-nums");
      expect(cell.querySelector("[title]")).toHaveAttribute("title", "Total N = 335,224");
    });

    it("renders total sample size when case/control breakdown is absent", () => {
      mount({ ancestry: "bangladesh", numSamples: 400000 });
      expect(screen.getAllByRole("term").map((term) => term.textContent)).toEqual([
        "Category", "Trait ID", "Phenocode", "Ancestry", "Sample size", "Genome build", "λGC",
      ]);
      const cell = valueOf("Sample size");
      expect(cell).toHaveTextContent("400,000");
      expect(cell).toHaveClass("font-mono", "tabular-nums");
    });

    it("falls back to total sample size when only one of cases or controls is supplied", () => {
      mount({ ancestry: "bangladesh", numCases: 1200, numControls: null, numSamples: 50000 });
      expect(valueOf("Sample size")).toHaveTextContent("50,000");
    });
  });
});
