import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { RegionRow } from "@/features/regional-page/contracts";
import { SelectedVariant } from "@/features/regional-page/selected-variant";
import { formatSe } from "@/features/variant-page/format";

const row = (over: Partial<Record<"p" | "beta" | "se" | "af" | "gene" | "rsid", number | string | null>> = {}): RegionRow => [
  5226943, "C", "T",
  (over.p as number) ?? 0,
  over.beta === undefined ? 0.43 : (over.beta as number | null),
  over.se === undefined ? 0.0085 : (over.se as number | null),
  over.af === undefined ? 0.115 : (over.af as number | null),
  over.gene === undefined ? "HBB" : (over.gene as string | null),
  over.rsid === undefined ? "rs33950507" : (over.rsid as string | null),
];

function mount(overrides: Partial<Parameters<typeof SelectedVariant>[0]> = {}) {
  const handlers = { onUseAsReference: vi.fn(), onClear: vi.fn() };
  render(
    <SelectedVariant
      chrom="11"
      row={row()}
      trait="dlab27_hba1c_percent"
      ancestry="bangladesh"
      r2={undefined}
      isReference={false}
      ldActive
      {...handlers}
      {...overrides}
    />,
  );
  return handlers;
}

const card = () => screen.getByRole("region", { name: "Selected variant" });

describe("SelectedVariant", () => {
  it("names the variant, its rsID and nearest gene, with the gene linked to its page", () => {
    mount();
    expect(within(card()).getByRole("heading", { level: 3 })).toHaveTextContent("11:5,226,943 C/T");
    expect(card()).toHaveTextContent("rs33950507");
    // The gene's page for THIS phenotype and ancestry, with this variant in view; a bare /gene/HBB opened the gene's strongest phenotype.
    expect(within(card()).getByRole("link", { name: "HBB" })).toHaveAttribute("href", "/gene/HBB?trait=dlab27_hba1c_percent&ancestry=bangladesh&focus=11%3A5226943%3AC%3AT");
  });

  it("shows a p of zero as the bound it is, not as zero and not in words", () => {
    mount();
    const pValue = within(card()).getByText("P-value").parentElement!;
    expect(pValue).toHaveTextContent("< 10-308");
    expect(card().textContent).not.toMatch(/floor/i);
  });

  it("shows a subnormal p-value below the IEEE-754 normal floor as the underflow bound", () => {
    mount({ row: row({ p: 1e-320 }) });
    expect(within(card()).getByText("P-value").parentElement!).toHaveTextContent("< 10-308");
  });

  it("links to the variant across all phenotypes, with this phenotype focused and nothing about an ancestry: that page shows them all", () => {
    mount();
    const href = new URL(within(card()).getByRole("link", { name: /This variant across all phenotypes/ }).getAttribute("href")!, "http://localhost");
    expect(decodeURIComponent(href.pathname)).toBe("/variant/11:5226943:C:T");
    expect(href.searchParams.get("focus")).toBe("dlab27_hba1c_percent");
    expect([...href.searchParams.keys()]).toEqual(["focus"]);
  });

  describe("the catalog and dbSNP, as the old tooltip offered", () => {
    it("links the rsID to the GWAS Catalog and dbSNP, in new tabs that cannot reach back", () => {
      mount();
      const catalog = within(card()).getByRole("link", { name: /See hits in GWAS Catalog/ });
      expect(catalog).toHaveAttribute("href", "https://www.ebi.ac.uk/gwas/search?query=rs33950507");
      const dbsnp = within(card()).getByRole("link", { name: /dbSNP/ });
      expect(dbsnp).toHaveAttribute("href", "https://www.ncbi.nlm.nih.gov/snp/rs33950507");
      for (const link of [catalog, dbsnp]) {
        expect(link).toHaveAttribute("target", "_blank");
        expect(link.getAttribute("rel")).toContain("noopener");
        expect(link).toHaveTextContent("(opens in a new tab)");
      }
    });

    it("offers neither without an rsID, and says there is none", () => {
      mount({ row: row({ rsid: null }) });
      expect(within(card()).queryByRole("link", { name: /GWAS Catalog/ })).toBeNull();
      expect(within(card()).queryByRole("link", { name: /dbSNP/ })).toBeNull();
      expect(card()).toHaveTextContent("No rsID");
    });

    it("encodes the rsID into the link rather than trusting it", () => {
      mount({ row: row({ rsid: "rs1?x=<script>" }) });
      const href = within(card()).getByRole("link", { name: /See hits in GWAS Catalog/ }).getAttribute("href")!;
      expect(href).toBe("https://www.ebi.ac.uk/gwas/search?query=rs1%3Fx%3D%3Cscript%3E");
    });

    it("states the best catalog claim at the position, with its p-value and how many entries there are", () => {
      mount({ catalog: { pos: 5226943, rsid: "rs33950507", trait: "Hemoglobin concentration", logP: 33.4, count: 6 } });
      expect(card()).toHaveTextContent("In the GWAS Catalog: Hemoglobin concentration (p = 3.98e−34), 6 entries at this position");
    });

    it("formats extreme catalog -log10(p) values without underflowing to 0.00e+0", () => {
      mount({ catalog: { pos: 5226943, rsid: "rs33950507", trait: "Hemoglobin concentration", logP: 400, count: 1 } });
      expect(card()).toHaveTextContent("In the GWAS Catalog: Hemoglobin concentration (p = 1.00e−400)");
      expect(card()).not.toHaveTextContent("0.00e+0");
    });

    it("does not say entries when there is only one", () => {
      mount({ catalog: { pos: 5226943, rsid: null, trait: "Fetal hemoglobin levels", logP: 9, count: 1 } });
      expect(card()).toHaveTextContent("In the GWAS Catalog: Fetal hemoglobin levels");
      expect(card()).not.toHaveTextContent("entries at this position");
    });
  });

  describe("r² with the reference", () => {
    it("shows 1.000 with Active LD reference note for the reference itself, and the button stays focusable with aria-disabled", () => {
      const { onUseAsReference } = mount({ isReference: true, r2: undefined });
      const r2Card = within(card()).getByText("r² with reference").parentElement!;
      expect(r2Card).toHaveTextContent("1.000");
      expect(r2Card).toHaveTextContent("Active LD reference");
      const button = within(card()).getByRole("button", { name: "Current LD reference" });
      expect(button).toHaveAttribute("aria-disabled", "true");
      expect(button).not.toBeDisabled();
      fireEvent.click(button);
      expect(onUseAsReference).not.toHaveBeenCalled();
    });

    it("shows a number with its LD colour, and offers to make the variant the reference", () => {
      const { onUseAsReference } = mount({ r2: 0.912 });
      expect(card()).toHaveTextContent("0.912");
      fireEvent.click(within(card()).getByRole("button", { name: "Use as LD reference" }));
      expect(onUseAsReference).toHaveBeenCalledOnce();
    });

    it("says not available for a variant the panel lacks", () => {
      mount({ r2: undefined });
      expect(card()).toHaveTextContent("not available");
    });

    it("is a dash when LD colouring is off for the plot", () => {
      mount({ ldActive: false });
      expect(within(card()).getByText("r² with reference").parentElement).toHaveTextContent("—");
    });
  });

  it("clears on request", () => {
    const { onClear } = mount();
    fireEvent.click(within(card()).getByRole("button", { name: "Clear" }));
    expect(onClear).toHaveBeenCalledOnce();
  });

  it("shows a missing effect as a dash rather than zero", () => {
    mount({ row: row({ beta: null }) });
    const betaCard = within(card()).getByText("Effect (β)").parentElement!;
    expect(betaCard).toHaveTextContent("—");
    expect(betaCard).not.toHaveTextContent("per alt");
  });

  it("shows Ref/Alt allele direction next to the heading and per-alt captions with unverified effect allele caveat", () => {
    mount();
    expect(within(card()).getByText("Ref C · Alt T")).toBeInTheDocument();
    expect(within(card()).getByText("Effect (β)").parentElement!).toHaveTextContent("per alt T (effect allele unverified)");
    expect(within(card()).getByText("AF").parentElement!).toHaveTextContent("alt allele T");
  });

  it("omits the alt allele caption when AF is missing", () => {
    mount({ row: row({ af: null }) });
    const afCard = within(card()).getByText("AF").parentElement!;
    expect(afCard).toHaveTextContent("—");
    expect(afCard).not.toHaveTextContent("alt allele");
  });

  it("shows odds ratio exp(β) alongside β only when effectScale is confirmed log_odds and omits it otherwise", () => {
    const first = render(
      <SelectedVariant
        chrom="6"
        row={[31_321_100, "T", "C", 0, 2.2, null, 0.15, "HLA-B", "rs7748141"]}
        trait="557.1"
        ancestry="study-cohort"
        r2={undefined}
        isReference={false}
        ldActive
        effectScale="log_odds"
        onUseAsReference={vi.fn()}
        onClear={vi.fn()}
      />,
    );
    const betaCard = within(card()).getByText("Effect (β)").parentElement!;
    expect(betaCard).toHaveTextContent("OR 9.03 · per alt C (effect allele unverified)");
    first.unmount();

    mount({ row: row({ beta: 2.2 }) });
    const quantCard = within(card()).getByText("Effect (β)").parentElement!;
    expect(quantCard).toHaveTextContent("per alt T (effect allele unverified)");
    expect(quantCard).not.toHaveTextContent("OR ");
  });

  it("explains unavailable SE when p-value is at the underflow floor and SE is zero or normalized to null", () => {
    const first = render(
      <SelectedVariant
        chrom="11"
        row={row({ p: 0, se: 0 })}
        trait="dlab27_hba1c_percent"
        ancestry="bangladesh"
        r2={undefined}
        isReference={false}
        ldActive
        onUseAsReference={vi.fn()}
        onClear={vi.fn()}
      />,
    );
    const seCard = within(card()).getByText("Standard error").parentElement!;
    expect(seCard).toHaveTextContent(formatSe(0));
    const note = within(seCard).getByText("Unavailable (p < 10⁻³⁰⁰)");
    expect(note).toHaveAttribute(
      "title",
      "Standard error is unavailable because the source reports 0 or omits SE when the p-value underflows floating-point precision (< 10⁻³⁰⁰).",
    );
    first.unmount();

    const second = render(
      <SelectedVariant
        chrom="11"
        row={row({ p: 0, beta: 2.2, se: null })}
        trait="dlab27_hba1c_percent"
        ancestry="bangladesh"
        r2={undefined}
        isReference={false}
        ldActive
        onUseAsReference={vi.fn()}
        onClear={vi.fn()}
      />,
    );
    const normalizedSeCard = within(card()).getByText("Standard error").parentElement!;
    expect(normalizedSeCard).toHaveTextContent("—");
    const normalizedNote = within(normalizedSeCard).getByText("Unavailable (p < 10⁻³⁰⁰)");
    expect(normalizedNote).toHaveAttribute(
      "title",
      "Standard error is unavailable because the source reports 0 or omits SE when the p-value underflows floating-point precision (< 10⁻³⁰⁰).",
    );
    second.unmount();

    mount({ row: row({ p: 1e-320, se: 0 }) });
    expect(within(card()).getByText("Standard error").parentElement!).toHaveTextContent("Unavailable (p < 10⁻³⁰⁰)");
  });

  it("does not show an unavailable SE explanation for normal standard errors, missing effects, or non-underflow p-values", () => {
    const first = render(
      <SelectedVariant
        chrom="11"
        row={row({ p: 0, se: 0.0085 })}
        trait="dlab27_hba1c_percent"
        ancestry="bangladesh"
        r2={undefined}
        isReference={false}
        ldActive
        onUseAsReference={vi.fn()}
        onClear={vi.fn()}
      />,
    );
    expect(within(card()).getByText("Standard error").parentElement!).not.toHaveTextContent("Unavailable");
    first.unmount();

    const second = render(
      <SelectedVariant
        chrom="11"
        row={row({ p: 0, beta: null, se: null })}
        trait="dlab27_hba1c_percent"
        ancestry="bangladesh"
        r2={undefined}
        isReference={false}
        ldActive
        onUseAsReference={vi.fn()}
        onClear={vi.fn()}
      />,
    );
    expect(within(card()).getByText("Standard error").parentElement!).not.toHaveTextContent("Unavailable");
    second.unmount();

    mount({ row: row({ p: 0.05, se: 0 }) });
    expect(within(card()).getByText("Standard error").parentElement!).not.toHaveTextContent("Unavailable");
  });

  it("renders a purple diamond swatch and check icon inside the active LD reference indicator while keeping it focusable", () => {
    mount({ isReference: true });
    const button = within(card()).getByRole("button", { name: "Current LD reference" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).not.toBeDisabled();
    expect(button.className).toContain("text-[#584199]");
    const swatch = button.querySelector("span[aria-hidden='true']") as HTMLElement | null;
    expect(swatch).not.toBeNull();
    expect(swatch!.style.transform).toContain("rotate(45deg)");
  });
});
