import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { GeneModelOutcome, RegionGene } from "@/features/regional-page/contracts";
import { GeneModelCard } from "@/features/regional-page/gene-model-card";

/**
 * THE GENE MODEL ON A PAGE WITH NO PLOT.
 *
 * The data holds only a gene's name and span, so its model comes from the portal, and this card
 * says so. What it must never do is look like a failure when there is simply nothing to add: a
 * layer switched off, or a gene the portal cannot serve, says nothing at all.
 */
const gene = (extra: Partial<RegionGene> = {}): RegionGene => ({
  id: "ENSG00000244734.4",
  name: "HBB",
  type: "protein_coding",
  start: 5_225_464,
  end: 5_229_395,
  strand: "-",
  exons: [[5_225_464, 5_225_726], [5_226_576, 5_226_798], [5_227_021, 5_229_395]],
  transcriptId: "ENST00000335295.4",
  linked: false,
  ...extra,
});
const ok = (extra: Partial<RegionGene> = {}): Extract<GeneModelOutcome, { status: "ok" }> => ({
  status: "ok",
  gene: gene(extra),
  source: "LocusZoom portal (University of Michigan)",
});

describe("GeneModelCard", () => {
  it("shows the model with its facts and names where it came from", () => {
    render(<GeneModelCard name="HBB" outcome={ok()} />);
    expect(screen.getByRole("heading", { name: "Gene model" })).toBeInTheDocument();
    expect(screen.getByText(/From the LocusZoom portal \(University of Michigan\), GRCh38/)).toBeInTheDocument();
    const facts = new Map([...document.querySelectorAll("dt")].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]));
    expect(facts.get("Gene type")).toBe("protein coding");
    expect(facts.get("Strand")).toBe("− (reverse)");
    expect(facts.get("Ensembl gene ID")).toBe("ENSG00000244734.4");
    expect(facts.get("Transcript shown")).toBe("ENST00000335295.4");
    expect(facts.get("Exons")).toBe("3");
    expect(facts.get("Span in this model")).toBe("5,225,464-5,229,395 (3,932 bp)");
  });

  it("draws one box per exon, and chevrons that point the way the gene is read", () => {
    const { container, rerender } = render(<GeneModelCard name="HBB" outcome={ok()} />);
    const svg = container.querySelector("svg")!;
    expect(svg.querySelectorAll("[data-exon]")).toHaveLength(3);
    expect(svg).toHaveAccessibleName(/HBB, 3 exons, reverse strand, 5,225,464 to 5,229,395/);
    const tip = (path: Element) => Number(path.getAttribute("d")!.match(/^M([\d.]+) [\d.]+L([\d.]+)/)!.slice(1, 3).reduce((a, b) => String(Number(b) - Number(a))));
    // On the reverse strand the tip of each chevron is LEFT of its tails; on the forward strand it is right of them.
    expect([...svg.querySelectorAll("[data-chevron]")].every((path) => tip(path) < 0)).toBe(true);
    rerender(<GeneModelCard name="HBB" outcome={ok({ strand: "+" })} />);
    expect([...container.querySelectorAll("[data-chevron]")].every((path) => tip(path) > 0)).toBe(true);
  });

  it("draws the line alone, with no chevrons, when the strand is not known, and says the exons are not", () => {
    const { container } = render(<GeneModelCard name="HBB" outcome={ok({ strand: null, exons: [], transcriptId: null, type: null, id: null })} />);
    expect(container.querySelectorAll("[data-exon]")).toHaveLength(0);
    expect(container.querySelectorAll("[data-chevron]")).toHaveLength(0);
    expect(container.querySelector("svg")).toHaveAccessibleName(/exons not known, unknown strand/);
    const facts = new Map([...document.querySelectorAll("dt")].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]));
    expect(facts.get("Strand")).toBe("not stated");
    expect(facts.get("Gene type")).toBe("not stated");
    expect(facts.get("Transcript shown")).toBe("none; the gene's span only");
  });

  it("keeps every exon inside the drawing even when the portal reports one past the gene's span", () => {
    const { container } = render(<GeneModelCard name="HBB" outcome={ok({ exons: [[5_000_000, 5_226_000], [5_229_000, 5_300_000]] })} />);
    for (const rect of container.querySelectorAll("[data-exon]")) {
      const x = Number(rect.getAttribute("x"));
      const width = Number(rect.getAttribute("width"));
      expect(x).toBeGreaterThanOrEqual(10);
      expect(x + width).toBeLessThanOrEqual(630.0001);
    }
  });

  it("reads a gene type it knows in words and one it does not as it is, without underscores", () => {
    const { rerender } = render(<GeneModelCard name="X" outcome={ok({ type: "lncRNA" })} />);
    expect(screen.getByText("long non-coding RNA")).toBeInTheDocument();
    rerender(<GeneModelCard name="X" outcome={ok({ type: "transcribed_unprocessed_pseudogene" })} />);
    expect(screen.getByText("transcribed unprocessed pseudogene")).toBeInTheDocument();
  });

  it("says plainly that the portal has no model for the gene, which is an answer", () => {
    render(<GeneModelCard name="ZZZ1" outcome={{ status: "absent" }} />);
    expect(screen.getByText("The LocusZoom portal (University of Michigan) has no gene model for ZZZ1.")).toBeInTheDocument();
  });

  it("says once, quietly, that the portal could not be reached", () => {
    render(<GeneModelCard name="ZZZ1" outcome={{ status: "unavailable", reason: "timeout" }} />);
    expect(screen.getByText(/could not be reached, so no gene model is shown for ZZZ1/)).toBeInTheDocument();
  });

  it("says nothing at all when the layer is switched off or the gene is one the portal cannot serve", () => {
    for (const reason of ["disabled", "invalid"] as const) {
      const { container, unmount } = render(<GeneModelCard name="MT-ND1" outcome={{ status: "unavailable", reason }} />);
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });

  it("renders the genome build the portal answered for", () => {
    render(<GeneModelCard name="HBB" outcome={{ ...ok(), genomeBuild: "GRCh37" }} />);
    expect(screen.getByText(/From the LocusZoom portal \(University of Michigan\), GRCh37/)).toBeInTheDocument();
  });

  it("keys exons with index and coordinates so duplicate exon starts do not warn", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { container } = render(
      <GeneModelCard name="HBB" outcome={ok({ exons: [[5_225_464, 5_225_726], [5_225_464, 5_225_900]] })} />,
    );
    expect(container.querySelectorAll("[data-exon]")).toHaveLength(2);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
});
