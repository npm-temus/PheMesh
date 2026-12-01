import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PlotTooltip, TOOLTIP_WIDTH, tooltipRows } from "@/features/phenotype-page/plot-tooltip";
import { locus } from "@/features/phenotype-page/test-fixtures";
import { MINUS, P_UNDERFLOW } from "@/features/variant-page/format";
import type { ManhattanPointModel, ManhattanSourcePoint } from "@/features/visualizations-next/phenotype/manhattan/contracts";
import { manhattanFixtureSource } from "@/features/visualizations-next/phenotype/manhattan/manhattan-fixture";
import { buildManhattanModel } from "@/features/visualizations-next/phenotype/manhattan/manhattan-model";

/**
 * The old PheWeb hover card's own example (a missense variant near G6PC2), so the
 * rows can be read against the card they stand in for, line by line.
 */
const OLD_CARD: Partial<ManhattanSourcePoint> = {
  chrom: "2",
  pos: 168_907_981,
  ref: "T",
  alt: "C",
  variantId: "2:168907981:T:C",
  rsids: ["rs2232326"],
  geneName: "G6PC2",
  nearestGenes: ["G6PC2", "SPC25"],
  consequence: "missense_variant",
  pval: 1.5e-138,
  q: 137.82,
  isPeak: true,
  significantInPeak: 390,
  beta: -0.25,
  se: 0.0098,
  af: 0.053,
  maf: 0.053,
};

/** One dot, built the way the page builds them: through the real model. */
function dot(overrides: Partial<ManhattanSourcePoint> = {}): ManhattanPointModel {
  const model = buildManhattanModel(manhattanFixtureSource({ peaks: [{ ...OLD_CARD, ...overrides }] }), { focus: null });
  return model.points[0];
}

const text = (rows: ReturnType<typeof tooltipRows>) => rows.map((row) => `${row.label}: ${row.value}`);

describe("the rows under a dot's heading", () => {
  it("are the old card's, in its order, with formatted consequence for a dot that has every field", () => {
    expect(text(tooltipRows(dot(), undefined))).toEqual([
      "rsID: rs2232326",
      "Nearest genes: G6PC2, SPC25",
      "Consequence: Missense variant",
      `P-value: 1.50e${MINUS}138`,
      `Beta: ${MINUS}0.2500 (SE: 0.0098)`,
      "AF: 0.053",
      "Significant variants in peak: 390",
    ]);
  });

  it("leave out the annotated gene and the allele count, which this build's files do not carry", () => {
    const labels = tooltipRows(dot(), undefined).map((row) => row.label);
    expect(labels).not.toContain("Gene");
    expect(labels).not.toContain("AC");
  });

  it("list every nearest gene, not just the one the plot labels the dot with", () => {
    const rows = tooltipRows(dot({ nearestGenes: ["AC104389.5", "HBE1", "HBG2", "OR51B5", "OR52D1"], geneName: "AC104389.5" }), undefined);
    expect(rows.find((row) => row.label === "Nearest genes")?.value).toBe("AC104389.5, HBE1, HBG2, OR51B5, OR52D1");
  });

  it("say so when there is no nearest gene, as the card always did, rather than drop the row", () => {
    const rows = tooltipRows(dot({ nearestGenes: [], geneName: null }), undefined);
    expect(rows.find((row) => row.label === "Nearest genes")?.value).toBe("none");
  });

  it("read a p of zero as the bound it is, not as a number and not in words", () => {
    const rows = tooltipRows(dot({ pval: 0, q: 323 }), undefined);
    expect(rows.find((row) => row.label === "P-value")?.value).toBe(P_UNDERFLOW);
  });

  it("show a rare allele's frequency as it is, not as 0.000", () => {
    const rows = tooltipRows(dot({ af: 6.6e-5, maf: 6.6e-5 }), undefined);
    expect(rows.find((row) => row.label === "AF")?.value).toBe(`6.6e${MINUS}5`);
  });

  it("shows the source AF without a second folded value when AF exceeds 0.5", () => {
    const rows = tooltipRows(dot({ af: 0.947, maf: 0.053 }), undefined);
    expect(rows.filter((row) => /AF/.test(row.label))).toEqual([{ label: "AF", value: "0.947" }]);
  });

  it("falls back to MAF explicitly labelled MAF when AF is null and MAF is supplied", () => {
    const rows = tooltipRows(dot({ af: null, maf: 0.26 }), undefined);
    expect(rows.filter((row) => /AF/.test(row.label))).toEqual([{ label: "MAF", value: "0.260" }]);
  });

  it("leave out whatever the source did not supply, instead of printing a dash for it", () => {
    const bare = dot({ rsids: [], consequence: null, beta: null, se: null, af: null, maf: null, significantInPeak: null, isPeak: false });
    expect(text(tooltipRows(bare, undefined))).toEqual(["Nearest genes: G6PC2, SPC25", `P-value: 1.50e${MINUS}138`]);
  });

  it("omits placeholder consequences like '.' or 'NA'", () => {
    expect(tooltipRows(dot({ consequence: "." }), undefined).some((row) => row.label === "Consequence")).toBe(false);
    expect(tooltipRows(dot({ consequence: "NA" }), undefined).some((row) => row.label === "Consequence")).toBe(false);
  });

  it("give the effect without its standard error when only that is missing", () => {
    const rows = tooltipRows(dot({ se: null }), undefined);
    expect(rows.find((row) => row.label === "Beta")?.value).toBe(`${MINUS}0.2500`);
  });

  it("keep a zero effect, which is a value and not an absence", () => {
    const rows = tooltipRows(dot({ beta: 0, se: 0.01 }), undefined);
    expect(rows.find((row) => row.label === "Beta")?.value).toBe("0.0000 (SE: 0.0100)");
  });
});

describe("a dot that is also one of the table's loci", () => {
  /* The scan and PheWeb's top hits count the genome-wide variants in a peak differently, and do for HbA1c's HBB
     peak (71 against 70). The inspector reads the locus, so the card must too: the two sit side by side. */
  const tableLocus = locus({
    id: "2:168907981:T:C",
    p: 1.5e-138,
    genes: ["G6PC2"],
    rsids: ["rs2232326", "rs999"],
    beta: -0.24,
    se: 0.01,
    af: 0.05,
    maf: 0.05,
    sig: 70,
  });

  it("is read from the locus where there is one, so the card and the inspector agree", () => {
    const rows = text(tooltipRows(dot({ significantInPeak: 71 }), tableLocus));
    expect(rows).toContain("Significant variants in peak: 70");
    expect(rows).not.toContain("Significant variants in peak: 71");
    expect(rows).toContain("rsID: rs2232326, rs999");
    expect(rows).toContain("Nearest genes: G6PC2");
    expect(rows).toContain(`Beta: ${MINUS}0.2400 (SE: 0.0100)`);
    expect(rows).toContain("AF: 0.050");
  });

  it("prefers the locus consequence when supplied and falls back to the dot's formatted consequence", () => {
    expect(text(tooltipRows(dot(), tableLocus))).toContain("Consequence: Missense variant");
    expect(text(tooltipRows(dot(), { ...tableLocus, consequence: "stop_gained" }))).toContain("Consequence: Stop gained");
  });

  it("shows MAF from the locus when the locus carries MAF without AF", () => {
    const mafLocus = { ...tableLocus, af: null, maf: 0.26 };
    const rows = tooltipRows(dot({ af: null, maf: 0.26 }), mafLocus);
    expect(rows.filter((row) => /AF/.test(row.label))).toEqual([{ label: "MAF", value: "0.260" }]);
  });

  it("omits the peak's size when the locus has none, rather than fall back to the dot's number", () => {
    const rows = text(tooltipRows(dot({ significantInPeak: 71 }), { ...tableLocus, sig: null }));
    expect(rows.some((row) => row.startsWith("Significant variants"))).toBe(false);
  });
});

describe("where the card sits", () => {
  const point = dot();
  const at = (x: number, y: number) => ({ point, x, y });

  /** jsdom has no layout, so the card's height is whatever the test says it measured. */
  function card(hit: { x: number; y: number }, { width = 700, height = 374, measured = 180 } = {}) {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(measured);
    const { container } = render(<PlotTooltip hit={at(hit.x, hit.y)} locus={undefined} width={width} height={height} />);
    return container.firstElementChild as HTMLElement;
  }

  it("starts with the variant it is about, then the rows", () => {
    const element = card({ x: 100, y: 100 });
    expect(element.firstElementChild?.textContent).toBe("2:168,907,981 T/C");
    expect(element.lastElementChild?.children).toHaveLength(7);
  });

  it("sits beside the dot, a little above it", () => {
    const element = card({ x: 100, y: 100 });
    expect([element.style.left, element.style.top, element.style.width]).toEqual(["114px", "90px", `${TOOLTIP_WIDTH}px`]);
  });

  it("goes to the dot's left when there is no room on its right", () => {
    expect(card({ x: 600, y: 100 }).style.left).toBe(`${600 - TOOLTIP_WIDTH - 14}px`);
  });

  it("moves up so that its bottom stays inside the plot, however tall its rows make it", () => {
    expect(card({ x: 100, y: 360 }, { measured: 180 }).style.top).toBe("190px");
  });

  it("moves up further when it is taller", () => {
    expect(card({ x: 100, y: 300 }, { measured: 120 }).style.top).toBe("250px");
    expect(card({ x: 100, y: 300 }, { measured: 220 }).style.top).toBe("150px");
  });

  it("never rises above the top of the plot", () => {
    expect(card({ x: 100, y: 2 }).style.top).toBe("4px");
  });

  it("narrows to fit a plot narrower than itself", () => {
    expect(card({ x: 50, y: 100 }, { width: 200 }).style.width).toBe("192px");
  });

  it("takes no pointer events, so the dot beneath it stays hoverable", () => {
    expect(card({ x: 100, y: 100 })).toHaveClass("pointer-events-none");
  });

  it("wraps long indel alleles and compound consequences so they never overflow the tooltip card", () => {
    const longPoint = dot({
      ref: "ACGT".repeat(12),
      alt: "T",
      consequence: "missense_variant&splice_region_variant&NMD_transcript_variant",
    });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(180);
    const { container } = render(<PlotTooltip hit={{ point: longPoint, x: 100, y: 100 }} locus={undefined} width={700} height={374} />);
    const element = container.firstElementChild as HTMLElement;
    expect(element).toHaveClass("min-w-0");
    expect(element.firstElementChild).toHaveClass("min-w-0", "break-all");
    const consequenceValue = Array.from(element.querySelectorAll("span")).find((el) =>
      el.textContent?.includes("Missense variant, Splice region"),
    );
    expect(consequenceValue).toHaveClass("break-all");
  });
});
