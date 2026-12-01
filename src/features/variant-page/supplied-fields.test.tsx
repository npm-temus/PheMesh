import { createRef } from "react";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { decodeVariantPayload, encodeVariantPayload } from "./dataset";
import { buildFamilyView } from "./family";
import { Inspector } from "./inspector";
import { makeRow } from "./test-fixtures";
import { SAMPLE_ANCESTRIES } from "@/lib/ancestry-fixtures";
import type { AncestryInfo } from "@/lib/ancestry";
import type { PhewasTraitRow } from "@/lib/pheweb/phewas";

const SINGLE_COHORT: readonly AncestryInfo[] = [
  { id: "study-cohort", label: "Study cohort", color: "#584199", pooled: false },
];

function mount(withFields: boolean) {
  const rows = [
    {
      ...makeRow("a", "C", {
        "all-mega": { pval: 0.01, num_samples: withFields ? 4321 : null },
        bangladesh: { pval: 0.2, num_samples: withFields ? 0 : null },
      }, "Trait A"),
      consequence: withFields ? "missense_variant" : null,
    },
  ];
  const decoded = decodeVariantPayload(JSON.parse(JSON.stringify(encodeVariantPayload(rows, SAMPLE_ANCESTRIES))));
  const view = buildFamilyView(decoded.rows, decoded.ancestries);
  render(<Inspector view={view} selection={{ t: 0, missingFocus: null }} open closeRef={createRef()} onClose={vi.fn()} onFind={vi.fn()} />);
  return screen.getByRole("complementary", { name: "Selected phenotype" });
}

function mountSingleCohort(stat: Partial<PhewasTraitRow["stats"][string]>, category = "musculoskeletal") {
  const rows: PhewasTraitRow[] = [
    {
      trait: "716.9",
      trait_label: "Arthropathy NOS",
      category,
      gene_name: null,
      consequence: null,
      num_ancestries_tested: 1,
      stats: {
        "study-cohort": {
          pval: 1e-8,
          beta: 1.2,
          se: 0,
          af: 0.23,
          maf: 0.23,
          num_samples: 380661,
          ...stat,
        },
      },
    },
  ];
  const decoded = decodeVariantPayload(JSON.parse(JSON.stringify(encodeVariantPayload(rows, SINGLE_COHORT))));
  const view = buildFamilyView(decoded.rows, decoded.ancestries);
  render(<Inspector view={view} selection={{ t: 0, missingFocus: null }} open closeRef={createRef()} onClose={vi.fn()} onFind={vi.fn()} />);
  return screen.getByRole("complementary", { name: "Selected phenotype" });
}

describe("source-supplied variant details", () => {
  it("shows consequence and each ancestry's own sample size after the server payload round trip", () => {
    const inspector = mount(true);
    expect(within(inspector).getByText("Consequence").nextElementSibling).toHaveTextContent("missense_variant");
    expect(within(inspector).getByText("All-mega").closest("div.border-b")).toHaveTextContent("Samples 4,321");
    expect(within(inspector).getByText("Bangladesh").closest("div.border-b")).toHaveTextContent("Samples 0");
  });

  it("adds no consequence or sample-size fact when none was supplied", () => {
    const inspector = mount(false);
    expect(within(inspector).queryByText("Consequence")).not.toBeInTheDocument();
    expect(within(inspector).queryByText(/Samples/)).not.toBeInTheDocument();
  });

  it.each([".", " . ", "NA", "na", "   "])("suppresses VCF missing consequence placeholder %j", (placeholder) => {
    const rows = [
      {
        ...makeRow("a", "C", { "all-mega": { pval: 0.01 } }, "Trait A"),
        consequence: placeholder,
      },
    ];
    const decoded = decodeVariantPayload(JSON.parse(JSON.stringify(encodeVariantPayload(rows, SAMPLE_ANCESTRIES))));
    const view = buildFamilyView(decoded.rows, decoded.ancestries);
    render(<Inspector view={view} selection={{ t: 0, missingFocus: null }} open closeRef={createRef()} onClose={vi.fn()} onFind={vi.fn()} />);
    const inspector = screen.getByRole("complementary", { name: "Selected phenotype" });
    expect(within(inspector).queryByText("Consequence")).not.toBeInTheDocument();
  });

  it("never renders SE 0.0000 and shows a single-cohort metric grid above the forest track", () => {
    const inspector = mountSingleCohort({ se: 0, num_cases: 12450, num_controls: 368211 });
    expect(inspector.textContent).not.toContain("SE 0.0000");
    expect(within(inspector).getByText("Musculoskeletal")).toBeInTheDocument();
    expect(within(inspector).getByRole("combobox", { name: "Find a phenotype" })).toHaveAttribute(
      "placeholder",
      "Jump to another phenotype…",
    );
    expect(within(inspector).getByText("Significant")).toBeInTheDocument();
    const effectValue = within(inspector).getByText("Effect (β)").nextElementSibling!;
    expect(effectValue).toHaveTextContent("▲+1.2000");
    expect(within(effectValue as HTMLElement).getByText("▲")).toHaveClass("font-sans", "text-[10px]");
    expect(within(inspector).getByText("Alt AF")).toBeInTheDocument();
    expect(within(inspector).getByText("0.230")).toBeInTheDocument();
    expect(within(inspector).getByText("Cases / Controls")).toBeInTheDocument();
    expect(within(inspector).getByText("12,450 / 368,211")).toBeInTheDocument();
    expect(within(inspector).queryByText("Samples")).not.toBeInTheDocument();
    expect(within(inspector).getByText("Effect size (β) · phenotype’s own scale")).toBeInTheDocument();
    expect(within(inspector).getByText("+1.5")).toBeInTheDocument();
    // Stats appear above the SVG forest track so the track rests directly on the axis.
    const metricGrid = inspector.querySelector("dl")!;
    const svg = inspector.querySelector("svg[viewBox='0 0 300 26']")!;
    expect(metricGrid.compareDocumentPosition(svg) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows positive SE, 95% CI caption, and Samples fallback when cases/controls are absent", () => {
    const inspector = mountSingleCohort({ pval: 0.25, beta: -0.45, se: 0.12, num_samples: 380661, num_cases: null, num_controls: null });
    expect(within(inspector).queryByText("Significant")).not.toBeInTheDocument();
    const effectValue = within(inspector).getByText("Effect (β)").nextElementSibling!;
    expect(effectValue).toHaveTextContent("▼−0.4500");
    expect(within(effectValue as HTMLElement).getByText("▼")).toHaveClass("font-sans", "text-[10px]");
    expect(within(inspector).getByText("SE 0.1200")).toBeInTheDocument();
    expect(within(inspector).getByText("Samples")).toBeInTheDocument();
    expect(within(inspector).getByText("380,661")).toBeInTheDocument();
    expect(within(inspector).getByText("Effect size (β) with 95% CI · phenotype’s own scale")).toBeInTheDocument();
  });

  it("suppresses SE 0.0000 and shows Cases / Controls in multi-ancestry mode too", () => {
    const rows = [
      makeRow("bin", "cardiovascular", {
        "all-mega": { pval: 1e-7, beta: 0.35, se: 0, af: 0.12, num_samples: 5000, num_cases: 1000, num_controls: 4000 },
        bangladesh: { pval: 0.2, beta: 0.1, se: 0.04, af: 0.09, num_samples: 500 },
      }, "Hypertension"),
    ];
    const decoded = decodeVariantPayload(JSON.parse(JSON.stringify(encodeVariantPayload(rows, SAMPLE_ANCESTRIES))));
    const view = buildFamilyView(decoded.rows, decoded.ancestries);
    render(<Inspector view={view} selection={{ t: 0, missingFocus: null }} open closeRef={createRef()} onClose={vi.fn()} onFind={vi.fn()} />);
    const inspector = screen.getByRole("complementary", { name: "Selected phenotype" });
    expect(within(inspector).getByText("Cardiovascular")).toBeInTheDocument();
    const allMega = within(inspector).getByText("All-mega").closest("div.border-b")!;
    expect(allMega).toHaveTextContent("▲ β +0.3500");
    expect(allMega.textContent).not.toContain("SE 0.0000");
    expect(allMega).toHaveTextContent("Alt AF 0.120");
    expect(allMega).toHaveTextContent("Cases / Controls 1,000 / 4,000");
    const bangladesh = within(inspector).getByText("Bangladesh").closest("div.border-b")!;
    expect(bangladesh).toHaveTextContent("▲ β +0.1000 (SE 0.0400)");
    expect(bangladesh).toHaveTextContent("Alt AF 0.090");
    expect(bangladesh).toHaveTextContent("Samples 500");
    expect(within(inspector).getByText("Effect size (β) on a shared scale, with 95% CI where SE supplied · phenotype’s own scale")).toBeInTheDocument();
  });
});
