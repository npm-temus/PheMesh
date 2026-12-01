import axe from "axe-core";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COPY_FEEDBACK_MS } from "@/features/variant-page/copy-button";
import { heroIdentity } from "@/features/variant-page/hero-identity";
import { VariantHero, type HeroVariant } from "@/features/variant-page/variant-hero";

const identity = heroIdentity({ chrom: "16", pos: 53767042, ref: "T", alt: "C" }, "GRCh38");
const hero = (patch: Partial<HeroVariant> = {}) =>
  render(<VariantHero variant={{ ...identity, rsids: ["rs1421085"], geneName: "FTO", ...patch }} />);
const facts = () =>
  Array.from(document.querySelectorAll("dl > div")).map((div) => [
    div.querySelector("dt")?.textContent,
    div.querySelector("dd")?.textContent?.trim(),
  ]);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the identity band", () => {
  it("names the variant by position and Ref → Alt alleles, as the page's one h1", () => {
    hero();
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading).toHaveTextContent("16:53,767,042 T→C");
    const alleles = within(heading).getByTitle("Reference T, alternate C");
    expect(alleles).toHaveTextContent("T→C");
    const arrow = within(alleles).getByText("→");
    expect(arrow).toHaveAttribute("aria-hidden", "true");
    expect(arrow.className).toContain("font-sans");
    expect(arrow.className).toContain("mx-1");
    expect(within(heading).getByText("(ref T, alt C)")).toHaveClass("sr-only");
    expect(screen.getByText("Ref → Alt")).toBeInTheDocument();
  });

  it("lists rsID, nearest gene and build as labelled facts, with no breadcrumb", () => {
    hero();
    expect(facts()).toEqual([["rsID", "rs1421085"], ["Nearest gene", "FTO by position"], ["Build", "GRCh38"]]);
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).not.toBeInTheDocument();
  });

  it("links the gene, and says it is by position, not a functional annotation", () => {
    hero();
    expect(screen.getByRole("link", { name: "FTO" })).toHaveAttribute("href", "/gene/FTO");
    expect(screen.getByText("by position")).toBeInTheDocument();
  });

  it("states that the build is configured rather than attested", () => {
    hero();
    expect(screen.getByTitle("Configured for this site, not attested by the source data")).toHaveTextContent("GRCh38");
  });

  it("shows up to three rsIDs and counts the rest, naming them on hover", () => {
    hero({ rsids: ["rs1", "rs2", "rs3", "rs4", "rs5"] });
    expect(facts()[0]).toEqual(["rsIDs", "rs1 rs2 rs3+2 more"]);
    expect(screen.getByText("+2 more")).toHaveAttribute("title", "rs4, rs5");
  });

  it("says plainly when there is no rsID on record", () => {
    hero({ rsids: [] });
    expect(facts()[0]).toEqual(["rsID", "No rsID on record"]);
  });

  it("claims nothing it does not know: no rsID, gene or consequence until the data loads", () => {
    hero({ rsids: null, geneName: null, consequence: null });
    expect(facts()).toEqual([["Build", "GRCh38"]]);
    expect(screen.queryByText("No rsID on record")).not.toBeInTheDocument();
    expect(screen.queryByText("Nearest gene")).not.toBeInTheDocument();
    expect(screen.queryByText("Consequence")).not.toBeInTheDocument();
  });

  describe("variant-level consequence", () => {
    it("renders a human-readable consequence with the raw SO term on hover when supplied", () => {
      hero({ consequence: "intron_variant" });
      expect(facts()).toEqual([
        ["rsID", "rs1421085"],
        ["Nearest gene", "FTO by position"],
        ["Consequence", "Intron variant"],
        ["Build", "GRCh38"],
      ]);
      expect(screen.getByTitle("intron_variant")).toHaveTextContent("Intron variant");
    });

    it("formats compound VEP consequences and preserves uppercase acronyms like UTR and NMD", () => {
      hero({ consequence: "missense_variant&NMD_transcript_variant" });
      expect(screen.getByTitle("missense_variant&NMD_transcript_variant")).toHaveTextContent(
        "Missense variant, NMD transcript variant",
      );
    });

    it("preserves UTR casing in untranslated-region terms", () => {
      hero({ consequence: "3_prime_UTR_variant" });
      expect(screen.getByTitle("3_prime_UTR_variant")).toHaveTextContent("3 prime UTR variant");
    });

    it.each([null, undefined, "", "   ", ".", "NA"])(
      "omits the consequence fact cleanly for %j",
      (consequence) => {
        hero({ consequence });
        expect(screen.queryByText("Consequence")).not.toBeInTheDocument();
      },
    );
  });

  describe("one-click copy buttons", () => {
    it("copies the canonical variant ID with polite live-region feedback that resets after ~1.8s", async () => {
      vi.useFakeTimers();
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

      hero();
      const button = screen.getByRole("button", { name: "Copy variant ID" });
      expect(button.className).toContain("focus-visible:ring-2");
      expect(button.className).toContain("focus-visible:ring-offset-[#584199]");

      await act(async () => {
        fireEvent.click(button);
        await Promise.resolve();
      });

      expect(writeText).toHaveBeenCalledExactlyOnceWith("16:53767042:T:C");
      const status = button.parentElement!.querySelector("[role='status']")!;
      expect(status).toHaveAttribute("aria-live", "polite");
      expect(status).toHaveTextContent("Copied");

      await act(async () => {
        vi.advanceTimersByTime(COPY_FEEDBACK_MS);
      });
      expect(status).toHaveTextContent("");
    });

    it("copies the displayed rsID when present and omits the button when rsIDs are empty or unknown", async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

      const { unmount } = hero({ rsids: ["rs1421085"] });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Copy rsID" }));
        await Promise.resolve();
      });
      expect(writeText).toHaveBeenCalledExactlyOnceWith("rs1421085");
      unmount();

      writeText.mockClear();
      const multi = hero({ rsids: ["rs1", "rs2", "rs3", "rs4"] });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Copy rsID" }));
        await Promise.resolve();
      });
      expect(writeText).toHaveBeenCalledExactlyOnceWith("rs1, rs2, rs3");
      multi.unmount();

      const empty = hero({ rsids: [] });
      expect(screen.queryByRole("button", { name: "Copy rsID" })).not.toBeInTheDocument();
      empty.unmount();

      hero({ rsids: null });
      expect(screen.queryByRole("button", { name: "Copy rsID" })).not.toBeInTheDocument();
    });

    it("clears the 'Copied' indicator immediately when the variant changes", async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

      const { rerender } = hero();
      const button = screen.getByRole("button", { name: "Copy variant ID" });
      await act(async () => {
        fireEvent.click(button);
        await Promise.resolve();
      });
      const status = button.parentElement!.querySelector("[role='status']")!;
      expect(status).toHaveTextContent("Copied");

      const nextIdentity = heroIdentity({ chrom: "1", pos: 12345, ref: "A", alt: "G" }, "GRCh38");
      rerender(<VariantHero variant={{ ...nextIdentity, rsids: ["rs1"], geneName: "G1" }} />);
      expect(status).toHaveTextContent("");
    });

    it("reports failure instead of 'Copied' when clipboard access is rejected", async () => {
      const writeText = vi.fn().mockRejectedValue(new Error("permission denied"));
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

      hero();
      const button = screen.getByRole("button", { name: "Copy variant ID" });
      await act(async () => {
        fireEvent.click(button);
        await Promise.resolve();
      });
      const status = button.parentElement!.querySelector("[role='status']")!;
      expect(status).toHaveTextContent("Copy failed");
    });
  });

  it("offers gnomAD and UCSC in a new tab, and says so to a screen reader", () => {
    hero();
    for (const name of ["gnomAD", "UCSC"]) {
      const link = screen.getByRole("link", { name: new RegExp(`^${name}`) });
      expect(link).toHaveAttribute("target", "_blank");
      expect(link.getAttribute("rel")).toContain("noreferrer");
      expect(within(link).getByText("(opens in a new tab)")).toBeInTheDocument();
    }
    expect(screen.getByRole("link", { name: /gnomAD/ })).toHaveAttribute("href", identity.gnomadHref);
  });

  describe("GWAS Catalog and dbSNP, the old page's links for the rsID", () => {
    const outside = () => screen.getAllByRole("link").map((link) => link.textContent?.replace(" (opens in a new tab)", ""));

    it("offers one of each for a variant with one rsID, after gnomAD and UCSC, in new tabs", () => {
      hero();
      expect(outside()).toEqual(["FTO", "gnomAD", "UCSC", "GWAS Catalog", "dbSNP"]);
      const gwas = screen.getByRole("link", { name: /^GWAS Catalog/ });
      const dbsnp = screen.getByRole("link", { name: /^dbSNP/ });
      expect(gwas).toHaveAttribute("href", "https://www.ebi.ac.uk/gwas/search?query=rs1421085");
      expect(dbsnp).toHaveAttribute("href", "https://www.ncbi.nlm.nih.gov/snp/rs1421085");
      for (const link of [gwas, dbsnp]) {
        expect(link).toHaveAttribute("target", "_blank");
        expect(link.getAttribute("rel")).toContain("noopener");
        expect(within(link).getByText("(opens in a new tab)")).toBeInTheDocument();
      }
      expect(gwas).toHaveAttribute("title", "Search the GWAS Catalog for rs1421085");
    });

    it("names the rsID on each when there are several, every GWAS Catalog link first and each dbSNP link to its own id", () => {
      hero({ rsids: ["rs1", "rs2"] });
      expect(outside()).toEqual(["FTO", "gnomAD", "UCSC", "GWAS Catalog for rs1", "GWAS Catalog for rs2", "dbSNP for rs1", "dbSNP for rs2"]);
      // The old page pointed every "dbSNP for ..." link at the FIRST id.
      expect(screen.getByRole("link", { name: /^dbSNP for rs2/ })).toHaveAttribute("href", "https://www.ncbi.nlm.nih.gov/snp/rs2");
      expect(screen.getByRole("link", { name: /^GWAS Catalog for rs2/ })).toHaveAttribute("href", "https://www.ebi.ac.uk/gwas/search?query=rs2");
    });

    it("links the rsIDs the band names, not the ones it only counts", () => {
      hero({ rsids: ["rs1", "rs2", "rs3", "rs4", "rs5"] });
      expect(outside()).toEqual([
        "FTO", "gnomAD", "UCSC",
        "GWAS Catalog for rs1", "GWAS Catalog for rs2", "GWAS Catalog for rs3",
        "dbSNP for rs1", "dbSNP for rs2", "dbSNP for rs3",
      ]);
    });

    it("adds nothing for a variant with no rsID on record, as the old page did", () => {
      hero({ rsids: [] });
      expect(outside()).toEqual(["FTO", "gnomAD", "UCSC"]);
    });

    it("adds nothing until the data loads and the rsIDs are known", () => {
      hero({ rsids: null });
      expect(outside()).toEqual(["FTO", "gnomAD", "UCSC"]);
    });

    it("builds no link from an id that is not an rsID, and does not call the rest 'several' because of it", () => {
      hero({ rsids: ["rs1421085", "not an id", "rs1421085; drop"] });
      expect(outside()).toEqual(["FTO", "gnomAD", "UCSC", "GWAS Catalog", "dbSNP"]);
      expect(facts()[0]).toEqual(["rsIDs", "rs1421085 not an id rs1421085; drop"]);
    });

    it("deduplicates repeated rsIDs when building GWAS Catalog and dbSNP links", () => {
      hero({ rsids: ["rs1421085", "rs1421085"] });
      expect(outside()).toEqual(["FTO", "gnomAD", "UCSC", "GWAS Catalog", "dbSNP"]);
    });
  });

  it("scopes vertical fact dividers to sm: and drops them on the first fact, avoiding orphan dividers on mobile wrap or missing first facts", () => {
    hero({ rsids: null });
    const first = document.querySelector("dl > div")!;
    expect(first.className).toContain("sm:border-l");
    expect(first.className).not.toMatch(/(?:^|\s)border-l(?:\s|$)/);
    expect(first.className).toMatch(/sm:first:border-l-0/);
    expect(first.className).toMatch(/sm:first:pl-0/);
  });

  it("passes axe accessibility checks with copy buttons and consequence rendered", async () => {
    const { container } = hero({ consequence: "intron_variant" });
    const result = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(result.violations).toEqual([]);
  });
});
