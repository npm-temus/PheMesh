import { Profiler } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExportsEnabledProvider } from "@/components/ExportsEnabledProvider";
import {
  subscribeVisualizationExport,
  type ExportAnnouncementEvent,
} from "@/features/visualizations-next/export/export-announcements";
import { parsePublicQqSummary, type PublicQqSummary } from "@/lib/pheweb/public-model";
import {
  approxPFromQ,
  PUBLIC_QQ_STRATUM_COLORS,
  PublicQqCard,
} from "./public-qq-card";

const SAMPLE_RAW_QQ = {
  overall: {
    count: 48_028_652,
    gc_lambda: { "0.5": 1.048, "0.1": 1.041, "0.01": 1.055, "0.001": 1.092 },
  },
  by_maf: [
    {
      maf_range: [0.0001, 0.0005],
      count: 12_007_163,
      qq: {
        bins: [
          [0, 0],
          [1.5, 1.52],
          [4.2, 4.9],
          [6.8, 8.4],
        ],
        max_exp_qval: 7.08,
      },
    },
    {
      maf_range: [0.05, 0.5],
      count: 12_007_163,
      qq: {
        bins: [
          [0, 0],
          [2.0, 2.2],
          [5.0, 7.8],
          [6.9, 15.0],
        ],
        max_exp_qval: 7.08,
      },
    },
  ],
  ci: [
    { x: 0, y_min: 0, y_max: 0 },
    { x: 3, y_min: 2.8, y_max: 3.2 },
    { x: 7, y_min: 5.9, y_max: 8.1 },
  ],
};

afterEach(() => {
  vi.restoreAllMocks();
  document.querySelectorAll("[data-visualization-export-live-region]").forEach((el) => el.remove());
});

describe("parsePublicQqSummary", () => {
  it("parses overall λGC quantiles, MAF strata bins, and 95% CI band from PheWeb 1/2 payloads", () => {
    const parsed = parsePublicQqSummary(SAMPLE_RAW_QQ);
    expect(parsed.count).toBe(48_028_652);
    expect(parsed.lambda).toBe(1.048);
    expect(parsed.gcLambda).toEqual({ "0.5": 1.048, "0.1": 1.041, "0.01": 1.055, "0.001": 1.092 });
    expect(parsed.byMaf).toHaveLength(2);
    expect(parsed.byMaf?.[0]).toEqual({
      mafRange: [0.0001, 0.0005],
      count: 12_007_163,
      maxExpQval: 7.08,
      points: [
        [0, 0],
        [1.5, 1.52],
        [4.2, 4.9],
        [6.8, 8.4],
      ],
    });
    expect(parsed.ci).toEqual([
      { x: 0, yMin: 0, yMax: 0 },
      { x: 3, yMin: 2.8, yMax: 3.2 },
      { x: 7, yMin: 5.9, yMax: 8.1 },
    ]);
  });

  it("handles minimal payloads without by_maf or ci cleanly", () => {
    expect(parsePublicQqSummary({ overall: { count: 1000, gc_lambda: { "0.5": 1.01 } } })).toEqual({
      count: 1000,
      lambda: 1.01,
      gcLambda: { "0.5": 1.01 },
    });
  });

  it("parses unstratified overall.qq bins when by_maf is absent", () => {
    const parsed = parsePublicQqSummary({
      overall: {
        count: 500_000,
        gc_lambda: { "0.5": 1.02 },
        qq: {
          bins: [
            [0, 0],
            [2.5, 2.6],
            [5.8, 9.2],
          ],
          max_exp_qval: 6.0,
        },
      },
    });
    expect(parsed.overall).toEqual({
      maxExpQval: 6.0,
      points: [
        [0, 0],
        [2.5, 2.6],
        [5.8, 9.2],
      ],
    });
    expect(parsed.byMaf).toBeUndefined();
  });

  it("retains real obsQ > 1000 peaks, caps expQ and max_exp_qval to 100, sorts/dedups bins & by_maf, and rejects invalid ranges/ci", () => {
    const parsed = parsePublicQqSummary({
      overall: {
        count: 10_000_000,
        gc_lambda: { "0.5": 1.04 },
        qq: {
          bins: [
            [6.5, 1500.7],
            [0, 0],
            [6.5, 1500.7],
            [2.0, 2.1],
            [1e9, 10], // expQ > 100 dropped
            [5.0, 2e6], // obsQ > 1e6 dropped
          ],
          max_exp_qval: 1e12, // > 100 rejected -> null
        },
      },
      by_maf: [
        {
          maf_range: [0.1, 0.5],
          count: 500_000,
          qq: {
            bins: [
              [4.0, 1250.5],
              [1.0, 1.0],
              [1.0, 1.0],
            ],
            max_exp_qval: 6.0,
          },
        },
        {
          maf_range: [0.001, 0.01, 0.05], // length !== 2 rejected
          count: 500_000,
          qq: { bins: [[0, 0], [2, 2]], max_exp_qval: 6.0 },
        },
        {
          maf_range: [0.001, 0.01],
          count: 500_000,
          qq: {
            bins: [
              [3.0, 3.5],
              [0, 0],
            ],
            max_exp_qval: 6.0,
          },
        },
      ],
      ci: [
        { x: 0, y_min: 0, y_max: 0 },
        { x: 0, y_min: 0, y_max: 0.2 }, // zero-span x -> rejected
      ],
    });

    expect(parsed.overall).toEqual({
      maxExpQval: null,
      points: [
        [0, 0],
        [2.0, 2.1],
        [6.5, 1500.7],
      ],
    });
    expect(parsed.byMaf).toHaveLength(2);
    expect(parsed.byMaf?.[0].mafRange).toEqual([0.001, 0.01]);
    expect(parsed.byMaf?.[1].mafRange).toEqual([0.1, 0.5]);
    expect(parsed.byMaf?.[1].points).toEqual([
      [1.0, 1.0],
      [4.0, 1250.5],
    ]);
    expect(parsed.ci).toBeUndefined();

    const parsedHighCi = parsePublicQqSummary({
      overall: { count: 10_000_000, gc_lambda: { "0.5": 1.0 } },
      ci: [
        { x: 7, y_min: 5.5, y_max: 2500 },
        { x: 0, y_min: 0, y_max: 0 },
        { x: 150, y_min: 0, y_max: 10 }, // x > 100 dropped
      ],
    });
    expect(parsedHighCi.ci).toEqual([
      { x: 0, yMin: 0, yMax: 0 },
      { x: 7, yMin: 5.5, yMax: 2500 },
    ]);
  });
});

describe("approxPFromQ & palette contract", () => {
  it("computes exact log10-space scientific notation across subnormals and beyond IEEE-754 underflow", () => {
    expect(approxPFromQ(0)).toBe("1.0");
    expect(approxPFromQ(1)).toBe("0.100");
    expect(approxPFromQ(7.30103)).toBe("5.00e−8");
    expect(approxPFromQ(7.30103, true)).toBe("5.00e-8");
    expect(approxPFromQ(320)).toBe("1.00e−320");
    expect(approxPFromQ(320, true)).toBe("1.00e-320");
    expect(approxPFromQ(350.7)).toBe("2.00e−351");
    expect(approxPFromQ(350.0001)).toBe("1.00e−350");
    expect(approxPFromQ(1500.25)).toBe("5.62e−1501");
  });

  it("exports the shared CVD-safe high-contrast stratum palette", () => {
    expect(PUBLIC_QQ_STRATUM_COLORS).toEqual([
      "#0f766e",
      "#0284c7",
      "#b45309",
      "#701a75",
      "#4b5563",
      "#1d4ed8",
    ]);
  });
});

describe("PublicQqCard", () => {
  const summary: PublicQqSummary = parsePublicQqSummary(SAMPLE_RAW_QQ);

  it("renders MAF strata, 95% CI band, λGC badges, and allows isolating a single stratum", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <ExportsEnabledProvider enabled>
        <PublicQqCard
          trait="BLD_MPV_COM"
          traitLabel="Mean platelet volume"
          ancestry="all-combined"
          ancestryLabel="All ancestries · All sexes"
          summary={summary}
        />
      </ExportsEnabledProvider>,
    );

    expect(screen.getByRole("heading", { name: "QQ plot" })).toBeInTheDocument();
    // Outer section must not clip ExportMenu popovers or focus rings.
    expect(container.querySelector("section")).not.toHaveClass("overflow-hidden");
    expect(screen.getByText("1.048")).toBeInTheDocument();
    expect(screen.getByText("1.092")).toBeInTheDocument();
    expect(screen.getByTestId("public-qq-ci")).toBeInTheDocument();
    expect(screen.getByTestId("public-qq-stratum-0")).toBeInTheDocument();
    expect(screen.getByTestId("public-qq-stratum-1")).toBeInTheDocument();
    expect(screen.getByText((_, el) => el?.tagName === "text" && el.textContent === "5×10−8")).toBeInTheDocument();
    // Tight y-axis ceiling avoids jumping from 15 to 20.
    expect(screen.getByText("16")).toBeInTheDocument();
    expect(screen.queryByText("20")).not.toBeInTheDocument();
    // Identity reference is painted after strata curves so curves never hide it.
    const stratum0 = screen.getByTestId("public-qq-stratum-0");
    const identity = screen.getByTestId("public-qq-identity");
    expect(Boolean(stratum0.compareDocumentPosition(identity) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    // CI band uses stroke-free polygon + separate upper/lower polylines (no vertical right closing line).
    const ciGroup = screen.getByTestId("public-qq-ci");
    expect(ciGroup.querySelector("polygon")).toHaveAttribute("stroke", "none");
    expect(ciGroup.querySelectorAll("polyline")).toHaveLength(2);
    // <desc> reflects all visible strata (15.0) initially.
    expect(container.querySelector("svg > desc")).toHaveTextContent("observed −log10(p) 15.0");

    const rareBtn = screen.getByRole("button", { name: /MAF 1\.0e-4-5\.0e-4/ });
    const commonBtn = screen.getByRole("button", { name: /MAF 0\.05-0\.5/ });
    await user.click(rareBtn);
    expect(rareBtn).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Overall cohort")).toBeInTheDocument();
    expect(screen.getByTestId("public-qq-stratum-0")).toBeInTheDocument();
    expect(screen.queryByTestId("public-qq-stratum-1")).not.toBeInTheDocument();
    // <desc> maxObsQ updates to visible stratum's 8.4 instead of hidden 15.0.
    expect(container.querySelector("svg > desc")).toHaveTextContent("observed −log10(p) 8.4");

    await user.click(commonBtn);
    expect(commonBtn).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByTestId("public-qq-stratum-0")).not.toBeInTheDocument();
    expect(screen.getByTestId("public-qq-stratum-1")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "All strata" }));
    expect(screen.getByTestId("public-qq-stratum-0")).toBeInTheDocument();
    expect(screen.getByTestId("public-qq-stratum-1")).toBeInTheDocument();
  });

  it("annotates upstream capped strata, thins dense 2D grid bins, and supports keyboard inspection", async () => {
    const user = userEvent.setup();
    const denseCappedPoints: [number, number][] = Array.from({ length: 600 }, (_, i) => [
      (i / 599) * 3.8,
      (i / 599) * 15,
    ]);
    const cappedSummary = parsePublicQqSummary({
      overall: { count: 47_095_965, gc_lambda: { "0.5": 1.048 } },
      by_maf: [
        {
          maf_range: [0.0026, 0.5],
          count: 11_773_992,
          qq: { bins: denseCappedPoints, max_exp_qval: 7.37 },
        },
      ],
      ci: [
        { x: 0, y_min: 0, y_max: 0 },
        { x: 7.37, y_min: 6.5, y_max: 8.67 },
      ],
    });

    const { container } = render(
      <ExportsEnabledProvider enabled>
        <PublicQqCard
          trait="BLD_MPV_COM"
          traitLabel="Mean platelet volume"
          ancestry="all-combined"
          ancestryLabel="All ancestries · All sexes"
          summary={cappedSummary}
        />
      </ExportsEnabledProvider>,
    );

    // Single-stratum by_maf hides the redundant MAF filter bar.
    expect(screen.queryByRole("button", { name: "All strata" })).not.toBeInTheDocument();
    expect(screen.getByTestId("public-qq-cap-rule")).toHaveTextContent("Upstream cap (15)");
    expect(screen.getByTestId("public-qq-cap-marker-0")).toBeInTheDocument();
    expect(container.querySelector("svg > title")).toHaveTextContent(
      "QQ plot for Mean platelet volume (All ancestries · All sexes)",
    );
    // 600 densely quantized points are thinned to crisp dots instead of 600 overlapping circles.
    const drawnDots = screen.getByTestId("public-qq-stratum-0").querySelectorAll("circle").length;
    expect(drawnDots).toBeGreaterThan(20);
    expect(drawnDots).toBeLessThan(200);

    // Keyboard navigation inspects the curve, announces to screen readers, and clears on Escape.
    const plotContainer = container.querySelector<HTMLElement>("[tabindex='0']")!;
    expect(plotContainer).toHaveAttribute("role", "region");
    expect(plotContainer).toHaveAttribute("aria-roledescription", "interactive QQ plot");
    plotContainer.focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByTestId("public-qq-tooltip")).toHaveTextContent("15.000");
    expect(screen.getByTestId("public-qq-tooltip")).toHaveTextContent(/At upstream cap/i);
    expect(screen.getByTestId("public-qq-tooltip")).toHaveTextContent(/Capped by upstream summary/i);
    expect(screen.getByTestId("public-qq-live-region")).toHaveTextContent("15.00");
    await user.keyboard("{Home}");
    expect(screen.getByTestId("public-qq-tooltip")).toHaveTextContent("0.000");
    await user.keyboard("{End}");
    expect(screen.getByTestId("public-qq-tooltip")).toHaveTextContent("15.000");
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("public-qq-tooltip")).not.toBeInTheDocument();
  });

  it("detects jump-truncated strata below y=10, single-variant truncation, and distinguishes at_cap vs before_cap", async () => {
    const user = userEvent.setup();
    const jumpSummary = parsePublicQqSummary({
      overall: { count: 530_400, gc_lambda: { "0.5": 1.097 } },
      by_maf: [
        {
          maf_range: [0.0062, 0.054],
          count: 132_600,
          qq: {
            bins: [
              [0, 0],
              [2.5, 2.7],
              [4.3, 8.7],
            ],
            max_exp_qval: 5.42,
          },
        },
        {
          maf_range: [0.054, 0.5],
          count: 132_600,
          qq: {
            bins: [
              [0, 0],
              [2.5, 2.8],
              [4.8, 10.92],
            ],
            max_exp_qval: 5.42,
          },
        },
      ],
      ci: [
        { x: 0, y_min: 0, y_max: 0 },
        { x: 5.42, y_min: 4.5, y_max: 6.4 },
      ],
    });

    const { container } = render(
      <ExportsEnabledProvider enabled>
        <PublicQqCard
          trait="TRAIT_JUMP"
          traitLabel="Jump truncated trait"
          ancestry="all"
          ancestryLabel="All ancestries"
          summary={jumpSummary}
        />
      </ExportsEnabledProvider>,
    );

    // Both truncated strata get upward triangle markers; cap rule uses cohort ceiling 10.92.
    expect(screen.getByTestId("public-qq-cap-marker-0")).toBeInTheDocument();
    expect(screen.getByTestId("public-qq-cap-marker-1")).toBeInTheDocument();
    expect(screen.getByTestId("public-qq-cap-rule")).toHaveTextContent("Upstream cap (10.92)");
    // Tightened x-axis uses 5.5 instead of 6, and identity ends at dataSupportMaxX (5.42).
    const xTickLabels = Array.from(
      container.querySelectorAll('svg[role="img"] text[text-anchor="middle"]'),
    ).map((el) => el.textContent);
    expect(xTickLabels).toContain("5.5");
    expect(xTickLabels).not.toContain("6");
    const identity = screen.getByTestId("public-qq-identity");
    const capLine = screen.getByTestId("public-qq-cap-rule").querySelector("line")!;
    expect(Number(identity.getAttribute("x2"))).toBeLessThan(Number(capLine.getAttribute("x2")));

    // Isolating the jump-truncated stratum (y = 8.7) MUST NOT falsely label Upstream cap (8.7).
    await user.click(screen.getByRole("button", { name: /MAF 0\.0062-0\.054/ }));
    expect(screen.getByTestId("public-qq-cap-marker-0")).toBeInTheDocument();
    expect(screen.getByTestId("public-qq-cap-rule")).toHaveTextContent("Upstream cap (10.92)");
    expect(screen.getByTestId("public-qq-cap-rule")).not.toHaveTextContent("8.7");

    // Inspecting its terminal point distinguishes "Truncated before upstream cap".
    const plotContainer = container.querySelector<HTMLElement>("[tabindex='0']")!;
    plotContainer.focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByTestId("public-qq-tooltip")).toHaveTextContent(/Truncated before upstream cap/i);
  });

  it("detects single-variant truncation (0.477 gap) and falls back to count when max_exp_qval is omitted", () => {
    const singleVariantTruncated = parsePublicQqSummary({
      overall: {
        count: 100_000, // -log10(0.5 / 100_000) ≈ 5.301
        gc_lambda: { "0.5": 1.0 },
        qq: {
          bins: [
            [0, 0],
            [3.0, 3.1],
            [4.82, 6.0], // 5.301 - 4.82 = 0.481 > 0.4, obsQ < 10
          ],
        },
      },
    });
    render(
      <ExportsEnabledProvider enabled>
        <PublicQqCard
          trait="SMALL_N"
          traitLabel="Small study"
          ancestry="cohort"
          ancestryLabel="Study cohort"
          summary={singleVariantTruncated}
        />
      </ExportsEnabledProvider>,
    );
    expect(screen.getByTestId("public-qq-cap-marker-0")).toBeInTheDocument();
    expect(screen.getByTestId("public-qq-cap-rule")).toHaveTextContent("Upstream cap (6)");
  });

  it("supports Deviation (Obs − Exp) view mode, ArrowUp/ArrowDown stratum switching, pointer tie-break, hover dimming, and −0.000 guard", async () => {
    const user = userEvent.setup();
    const overlapSummary = parsePublicQqSummary({
      overall: { count: 2_000_000, gc_lambda: { "0.5": 1.02 } },
      by_maf: [
        {
          maf_range: [0.001, 0.01],
          count: 200_000,
          qq: {
            bins: [
              [0, 0],
              [2.0, 1.9999], // diff = -0.0001 -> renders "0.000", not "−0.000"
              [4.5, 5.2],
            ],
            max_exp_qval: 4.8,
          },
        },
        {
          maf_range: [0.05, 0.5],
          count: 1_800_000, // 9× larger than stratum 0 -> heterogeneous CI caveat!
          qq: {
            bins: [
              [0, 0],
              [2.0, 2.0],
              [5.5, 11.5],
            ],
            max_exp_qval: 5.7,
          },
        },
      ],
      ci: [
        { x: 0, y_min: 0, y_max: 0 },
        { x: 2.0, y_min: 1.8, y_max: 2.2 },
        { x: 5.7, y_min: 4.8, y_max: 6.6 },
      ],
    });

    const { container, rerender } = render(
      <ExportsEnabledProvider enabled>
        <PublicQqCard
          trait="T_DEV"
          traitLabel="Deviation test"
          ancestry="eur"
          ancestryLabel="European"
          summary={overlapSummary}
        />
      </ExportsEnabledProvider>,
    );

    // Heterogeneous stratum counts (9× ratio) trigger CI caveat in footnote.
    expect(screen.getByText(/single reference count/i)).toBeInTheDocument();

    // ArrowUp / ArrowDown switches across strata and dims non-hovered stratum.
    const plotContainer = container.querySelector<HTMLElement>("[tabindex='0']")!;
    plotContainer.focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByTestId("public-qq-tooltip")).toHaveTextContent("MAF 0.05-0.5");
    expect(screen.getByTestId("public-qq-stratum-0")).toHaveAttribute("opacity", "0.25");
    expect(screen.getByTestId("public-qq-stratum-1")).toHaveAttribute("opacity", "1");

    await user.keyboard("{ArrowUp}");
    expect(screen.getByTestId("public-qq-tooltip")).toHaveTextContent("MAF 0.001-0.01");
    expect(screen.getByTestId("public-qq-stratum-0")).toHaveAttribute("opacity", "1");
    expect(screen.getByTestId("public-qq-stratum-1")).toHaveAttribute("opacity", "0.25");

    // Step left to (2.0, 1.9999): deviation must render "0.000", never "−0.000".
    await user.keyboard("{ArrowLeft}");
    const tooltip = screen.getByTestId("public-qq-tooltip");
    expect(tooltip).toHaveTextContent("0.000");
    expect(tooltip).not.toHaveTextContent("−0.000");
    expect(tooltip).toHaveTextContent("95% null CI");

    // Switch to Deviation (Obs − Exp) view mode.
    await user.click(screen.getByRole("button", { name: "Deviation (Obs − Exp)" }));
    expect(screen.getByRole("button", { name: "Deviation (Obs − Exp)" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const devIdentity = screen.getByTestId("public-qq-identity");
    expect(devIdentity.getAttribute("y1")).toBe(devIdentity.getAttribute("y2"));
    expect(screen.getByText((_, el) => el?.tagName === "text" && /Observed − Expected/.test(el.textContent ?? ""))).toBeInTheDocument();
    // In Deviation mode, right-anchored 5×10⁻⁸ label sits below the downward-sloping diagonal (y > line y2).
    const devThresholdLine = Array.from(container.querySelectorAll('svg[role="img"] line')).find(
      (line) => line.getAttribute("stroke") === "#c46167",
    )!;
    const devThresholdLabel = screen.getByText(
      (_, el) => el?.tagName === "text" && el.textContent === "5×10−8",
    );
    expect(Number(devThresholdLabel.getAttribute("y"))).toBeGreaterThan(
      Number(devThresholdLine.getAttribute("y2")),
    );
    // Inline legend keeps "5×10−8" inside a single non-flex <span> so gap-1.5 does not split 10 and −8.
    const legendSigSpan = screen.getByText((_, el) => el?.tagName === "SPAN" && el.textContent === "5×10−8" && !el.className.includes("inline-flex"));
    expect(legendSigSpan.querySelector("sup")).toHaveTextContent("−8");

    // Pointer tie-breaking at exact overlap (0, 0) selects top-painted stratum (index 1).
    const svg = container.querySelector<SVGSVGElement>('svg[role="img"]')!;
    const vbHeight = Number(svg.getAttribute("viewBox")!.split(" ")[3]);
    vi.spyOn(svg, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 760,
      height: vbHeight,
      right: 760,
      bottom: vbHeight,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const originX = Number(devIdentity.getAttribute("x1"));
    const originY = Number(devIdentity.getAttribute("y1"));
    fireEvent.pointerMove(svg, { clientX: originX, clientY: originY, pointerType: "mouse" });
    await waitFor(() => {
      expect(screen.getByTestId("public-qq-tooltip")).toHaveTextContent("MAF 0.05-0.5");
    });
    // Mouse pointer sweeps must not churn aria-live polite announcements at 60Hz.
    expect(screen.getByTestId("public-qq-live-region")).toHaveTextContent("");

    // Touch tap-to-inspect works with 26px radius (touch pointerMove stays ignored) and announces to live region.
    fireEvent.pointerLeave(svg);
    expect(screen.queryByTestId("public-qq-tooltip")).not.toBeInTheDocument();
    fireEvent.pointerDown(svg, { clientX: originX + 20, clientY: originY, pointerType: "touch" });
    expect(screen.getByTestId("public-qq-tooltip")).toHaveTextContent("MAF 0.05-0.5");
    expect(screen.getByTestId("public-qq-live-region")).toHaveTextContent("MAF 0.05-0.5");

    // Changing summary prop clears stale hover state cleanly.
    rerender(
      <ExportsEnabledProvider enabled>
        <PublicQqCard
          trait="T_DEV"
          traitLabel="Deviation test"
          ancestry="eur"
          ancestryLabel="European"
          summary={{ ...overlapSummary }}
        />
      </ExportsEnabledProvider>,
    );
    expect(screen.queryByTestId("public-qq-tooltip")).not.toBeInTheDocument();
  });

  it("renders unstratified overall.qq curves cleanly without a MAF strata toolbar or 'Shared' CI label", () => {
    const unstratified = parsePublicQqSummary({
      overall: {
        count: 500_000,
        gc_lambda: { "0.5": 1.02 },
        qq: {
          bins: [
            [0, 0],
            [2.5, 2.6],
            [5.8, 9.2],
          ],
          max_exp_qval: 6.0,
        },
      },
      ci: [
        { x: 0, y_min: 0, y_max: 0 },
        { x: 6.0, y_min: 5.1, y_max: 6.9 },
      ],
    });
    render(
      <ExportsEnabledProvider enabled>
        <PublicQqCard
          trait="250.2"
          traitLabel="Type 2 diabetes"
          ancestry="study-cohort"
          ancestryLabel="Study cohort"
          summary={unstratified}
        />
      </ExportsEnabledProvider>,
    );
    expect(screen.getByTestId("public-qq-stratum-0")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "All strata" })).not.toBeInTheDocument();
    expect(screen.getByText("All variants")).toBeInTheDocument();
    expect(screen.getByText("95% null expectation band")).toBeInTheDocument();
    expect(screen.queryByText(/Shared 95%/i)).not.toBeInTheDocument();
  });

  it("handles edge cases: empty byMaf points, compact count boundary 999_950, non-0.5 gcLambda, single-point series, and qqStatus fallbacks", () => {
    const { rerender } = render(
      <ExportsEnabledProvider enabled>
        <PublicQqCard
          trait="EDGE"
          traitLabel="Edge case trait"
          ancestry="study-cohort"
          ancestryLabel="Study cohort"
          summary={{
            count: 999_950,
            lambda: null,
            gcLambda: { "0.05": 1.03, "0.25": 0.98, "0.1": 1.01 },
            byMaf: [
              { mafRange: [0.01, 0.5], count: 999_950, maxExpQval: 6.0, points: [] },
            ],
          }}
        />
      </ExportsEnabledProvider>,
    );
    // Empty byMaf points falls through to metrics-only fallback (NOT empty chart!) and recognizes non-0.5 gcLambda.
    expect(screen.queryByTestId("public-qq-stratum-0")).not.toBeInTheDocument();
    expect(screen.getByText(/did not return binned QQ coordinates/i)).toBeInTheDocument();
    // Non-standard λ keys sorted numerically descending after LAMBDA_ORDER.
    const dts = Array.from(document.querySelectorAll("dl dt")).map((el) => el.textContent);
    expect(dts).toEqual(["λ0.1", "λ0.25", "λ0.05"]);

    // Compact count 999_950 renders "1.0M" instead of "1000.0k", and single-point series renders without polyline.
    rerender(
      <ExportsEnabledProvider enabled>
        <PublicQqCard
          trait="SINGLE"
          traitLabel="Single point"
          ancestry="study-cohort"
          ancestryLabel="Study cohort"
          summary={{
            count: 999_950,
            lambda: 0,
            gcLambda: {},
            overall: { maxExpQval: null, points: [[0.3, 0.2]] },
          }}
        />
      </ExportsEnabledProvider>,
    );
    expect(screen.getByText("0.000")).toBeInTheDocument();
    expect(screen.getByText("(1.0M)")).toBeInTheDocument();
    expect(screen.queryByText(/1000\.0k/)).not.toBeInTheDocument();
    expect(screen.getByTestId("public-qq-stratum-0").querySelector("polyline")).toBeNull();
    expect(screen.getByTestId("public-qq-stratum-0").querySelectorAll("circle")).toHaveLength(1);

    // Distinct transient unavailable & invalid fallbacks vs not_found.
    rerender(
      <ExportsEnabledProvider enabled>
        <PublicQqCard
          trait="250.2"
          traitLabel="Type 2 diabetes"
          ancestry="study-cohort"
          ancestryLabel="Study cohort"
          summary={null}
          qqStatus="unavailable"
        />
      </ExportsEnabledProvider>,
    );
    expect(screen.getByText(/temporarily unavailable/i)).toBeInTheDocument();

    rerender(
      <ExportsEnabledProvider enabled>
        <PublicQqCard
          trait="250.2"
          traitLabel="Type 2 diabetes"
          ancestry="study-cohort"
          ancestryLabel="Study cohort"
          summary={null}
          qqStatus="invalid"
        />
      </ExportsEnabledProvider>,
    );
    expect(screen.getByText(/malformed or unsupported/i)).toBeInTheDocument();

    rerender(
      <ExportsEnabledProvider enabled>
        <PublicQqCard
          trait="250.2"
          traitLabel="Type 2 diabetes"
          ancestry="study-cohort"
          ancestryLabel="Study cohort"
          summary={{ count: 10000, lambda: 1.12 }}
        />
      </ExportsEnabledProvider>,
    );
    expect(screen.getByText("1.120")).toBeInTheDocument();
    expect(screen.getByText(/did not return binned QQ coordinates/i)).toBeInTheDocument();

    rerender(
      <ExportsEnabledProvider enabled>
        <PublicQqCard
          trait="250.2"
          traitLabel="Type 2 diabetes"
          ancestry="study-cohort"
          ancestryLabel="Study cohort"
          summary={null}
        />
      </ExportsEnabledProvider>,
    );
    expect(screen.getByText(/QQ summary data was not supplied/i)).toBeInTheDocument();
  });

  it("exports portable SVG (clean MIME, no ₁₀ tofu, embedded header/legend/cap key), formula-safe CSV/TSV, JSON, and surfaces PNG errors", async () => {
    const user = userEvent.setup();
    const cappedMulti = parsePublicQqSummary({
      overall: { count: 200_000, gc_lambda: { "0.5": 1.05, "0.1": 1.02 } },
      by_maf: [
        {
          maf_range: [0.001, 0.05],
          count: 100_000,
          qq: {
            bins: [
              [0, 0],
              [3.2, 10.9],
            ],
            max_exp_qval: 5.3,
          },
        },
        {
          maf_range: [0.05, 0.5],
          count: 100_000,
          qq: {
            bins: [
              [0, 0],
              [4.9, 9.1],
            ],
            max_exp_qval: 5.3,
          },
        },
      ],
      ci: [
        { x: 0, y_min: 0, y_max: 0 },
        { x: 5.3, y_min: 4.4, y_max: 6.2 },
      ],
    });

    render(
      <ExportsEnabledProvider enabled>
        <PublicQqCard
          trait="=TRAIT..TEST"
          traitLabel="Platelet count"
          ancestry="all"
          ancestryLabel="All ancestries"
          summary={cappedMulti}
          releaseId="rel-2026"
          genomeBuild="GRCh37"
        />
      </ExportsEnabledProvider>,
    );

    const announcements: ExportAnnouncementEvent[] = [];
    const unsubscribe = subscribeVisualizationExport((event) => announcements.push(event));
    const readBlobText = (blob: Blob): Promise<string> =>
      new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(reader.error ?? new Error("Failed to read Blob"));
        reader.readAsText(blob);
      });
    const downloads: Array<{ filename: string; blob: Blob }> = [];
    const blobsByUrl = new Map<string, Blob>();
    let urlSeq = 0;
    const createObjectURLSpy = vi.spyOn(URL, "createObjectURL").mockImplementation((obj: Blob | MediaSource) => {
      const url = `blob:qq-test-${++urlSeq}`;
      if (obj instanceof Blob) blobsByUrl.set(url, obj);
      return url;
    });
    const revokeObjectURLSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      const blob = blobsByUrl.get(this.href);
      if (blob) downloads.push({ filename: this.download, blob });
    });

    try {
      // 1. Export SVG (exactly 1 announcement)
      await user.click(screen.getByRole("button", { name: "Export QQ" }));
      await user.click(screen.getByRole("menuitem", { name: "Plot · SVG" }));
      expect(downloads).toHaveLength(1);
      expect(announcements).toHaveLength(1);
      expect(downloads[0].blob.type).toBe("image/svg+xml;charset=utf-8");
      expect(downloads[0].filename).not.toContain("..");
      const svgText = await readBlobText(downloads[0].blob);
      expect(svgText).not.toMatch(/[\u2080-\u2089]/);
      expect(svgText).toContain("QQ plot — Platelet count");
      expect(svgText).toContain("All ancestries");
      expect(svgText).toContain("1.050");
      expect(svgText).toContain("Truncated / cap (10.9)");
      expect(svgText).toContain('data-export-provenance="true"');
      expect(svgText).toContain("Dataset: Local dataset");
      expect(svgText).toContain("Release rel-2026");
      expect(svgText).toContain("Genome build GRCh37");
      expect(svgText).toContain("Trait =TRAIT..TEST");
      await waitFor(() => {
        expect(document.querySelector("[data-visualization-export-live-region]")).toHaveTextContent(
          /Export complete: .*\.svg\./,
        );
      });

      // 2. Export CSV (formula-injection safe, direct Uint8Array → Blob without TextDecoder round-trip, 1 announcement)
      const decodeSpy = vi.spyOn(TextDecoder.prototype, "decode");
      await user.click(screen.getByRole("button", { name: "Export QQ" }));
      await user.click(screen.getByRole("menuitem", { name: "Points · CSV" }));
      expect(downloads).toHaveLength(2);
      await waitFor(() => expect(announcements).toHaveLength(2));
      expect(downloads[1].blob.type).toBe("text/csv;charset=utf-8");
      expect(decodeSpy).not.toHaveBeenCalled();
      const csvText = await readBlobText(downloads[1].blob);
      expect(csvText).toContain("expected_neglog10p,observed_neglog10p");
      expect(csvText).toContain(`"'=TRAIT..TEST"`);
      expect(csvText).toContain("at_cap");

      // 3. Export TSV (exactly 1 announcement)
      await user.click(screen.getByRole("button", { name: "Export QQ" }));
      await user.click(screen.getByRole("menuitem", { name: "Points · TSV" }));
      expect(downloads).toHaveLength(3);
      await waitFor(() => expect(announcements).toHaveLength(3));
      expect(downloads[2].blob.type).toBe("text/tab-separated-values;charset=utf-8");
      const tsvText = await readBlobText(downloads[2].blob);
      expect(tsvText).toContain("expected_neglog10p\tobserved_neglog10p");

      // 4. Export JSON (compact JSON.stringify, exactly 1 announcement)
      await user.click(screen.getByRole("button", { name: "Export QQ" }));
      await user.click(screen.getByRole("menuitem", { name: "Summary · JSON" }));
      expect(downloads).toHaveLength(4);
      await waitFor(() => expect(announcements).toHaveLength(4));
      expect(downloads[3].blob.type).toBe("application/json;charset=utf-8");
      const jsonText = await readBlobText(downloads[3].blob);
      expect(jsonText).not.toContain("\n  ");
      const parsedJson = JSON.parse(jsonText);
      expect(parsedJson.inferred_upstream_cap_neglog10p).toBe(10.9);
      expect(parsedJson.gc_lambda).toEqual({ "0.5": 1.05, "0.1": 1.02 });
      expect(parsedJson.strata).toHaveLength(2);

      // 5. PNG export error surfaces in ExportMenu alert banner
      const origImage = globalThis.Image;
      class FailingImage {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_value: string) {
          queueMicrotask(() => this.onerror?.());
        }
      }
      globalThis.Image = FailingImage as unknown as typeof Image;
      try {
        await user.click(screen.getByRole("button", { name: "Export QQ" }));
        await user.click(screen.getByRole("menuitem", { name: "Plot · PNG (2×)" }));
        await waitFor(() => {
          expect(screen.getByRole("alert")).toHaveTextContent(/Unable to rasterize QQ chart/i);
        });
        expect(revokeObjectURLSpy).toHaveBeenCalled();
      } finally {
        globalThis.Image = origImage;
      }
    } finally {
      unsubscribe();
      createObjectURLSpy.mockRestore();
      revokeObjectURLSpy.mockRestore();
      clickSpy.mockRestore();
    }
  });

  it("uses CLS-free responsive stage height, skips stationary pointer re-renders, caches SVG rect, cancels pending rAF on leave, and releases offscreen PNG canvas", async () => {
    expect((PublicQqCard as unknown as { $$typeof?: symbol }).$$typeof).toBe(Symbol.for("react.memo"));
    const user = userEvent.setup();
    let renderCount = 0;
    const { container } = render(
      <ExportsEnabledProvider enabled>
        <Profiler
          id="public-qq"
          onRender={() => {
            renderCount += 1;
          }}
        >
          <PublicQqCard
            trait="BLD_MPV_COM"
            traitLabel="Mean platelet volume"
            ancestry="all-combined"
            ancestryLabel="All ancestries · All sexes"
            summary={summary}
          />
        </Profiler>
      </ExportsEnabledProvider>,
    );

    // Responsive CSS height matches compact (304px) and default (508px) frame heights.
    const stage = container.querySelector<HTMLElement>('[aria-roledescription="interactive QQ plot"]')!;
    expect(stage.className).toContain("h-[304px]");
    expect(stage.className).toContain("@min-[480px]:h-[508px]");

    const svg = container.querySelector<SVGSVGElement>('svg[role="img"]')!;
    const vbHeight = Number(svg.getAttribute("viewBox")!.split(" ")[3]);
    expect(vbHeight).toBe(508);
    const rectSpy = vi.spyOn(svg, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 760,
      height: vbHeight,
      right: 760,
      bottom: vbHeight,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const identity = screen.getByTestId("public-qq-identity");
    const originX = Number(identity.getAttribute("x1"));
    const originY = Number(identity.getAttribute("y1"));

    fireEvent.pointerEnter(svg);
    const rectCallsAfterEnter = rectSpy.mock.calls.length;
    expect(rectCallsAfterEnter).toBe(1);

    // First pointerMove triggers 1 hover render via rAF; 10 stationary moves over the same point trigger 0 extra renders and 0 extra rect reads.
    fireEvent.pointerMove(svg, { clientX: originX, clientY: originY, pointerType: "mouse" });
    await waitFor(() => {
      expect(screen.getByTestId("public-qq-tooltip")).toBeInTheDocument();
    });
    expect(screen.getByTestId("public-qq-live-region")).toHaveTextContent("");
    const rendersAfterFirstHover = renderCount;
    for (let i = 0; i < 10; i += 1) {
      fireEvent.pointerMove(svg, { clientX: originX + 0.1 * (i % 3), clientY: originY, pointerType: "mouse" });
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    expect(renderCount).toBe(rendersAfterFirstHover);
    expect(rectSpy.mock.calls.length).toBe(rectCallsAfterEnter);

    // pointerLeave cancels any pending rAF move so stale tooltips do not reappear after leaving.
    const lastCircle = screen.getByTestId("public-qq-stratum-1").querySelectorAll("circle")[3];
    const xEnd = Number(lastCircle.getAttribute("cx"));
    const yEnd = Number(lastCircle.getAttribute("cy"));
    fireEvent.pointerMove(svg, { clientX: xEnd, clientY: yEnd, pointerType: "mouse" });
    fireEvent.pointerLeave(svg);
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    expect(screen.queryByTestId("public-qq-tooltip")).not.toBeInTheDocument();

    // Scroll invalidates cached rect, and touch tap refreshes rect and populates aria-live region.
    fireEvent.scroll(window);
    fireEvent.pointerDown(svg, { clientX: xEnd, clientY: yEnd, pointerType: "touch" });
    expect(rectSpy.mock.calls.length).toBe(rectCallsAfterEnter + 1);
    expect(screen.getByTestId("public-qq-tooltip")).toHaveTextContent("15.000");
    expect(screen.getByTestId("public-qq-live-region")).toHaveTextContent("15.00");

    // PNG success path zeroes offscreen canvas dimensions in finally and fires exactly 1 announcement.
    const pngAnnouncements: ExportAnnouncementEvent[] = [];
    const unsubPng = subscribeVisualizationExport((event) => pngAnnouncements.push(event));
    let createdCanvas: HTMLCanvasElement | null = null;
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tagName: string, options?: ElementCreationOptions) => {
      const el = origCreateElement(tagName, options);
      if (tagName.toLowerCase() === "canvas") {
        createdCanvas = el as HTMLCanvasElement;
        vi.spyOn(createdCanvas, "getContext").mockReturnValue({
          scale: vi.fn(),
          fillStyle: "",
          fillRect: vi.fn(),
          drawImage: vi.fn(),
        } as unknown as CanvasRenderingContext2D);
        vi.spyOn(createdCanvas, "toBlob").mockImplementation((cb) => {
          cb(new Blob(["png"], { type: "image/png" }));
        });
      }
      return el;
    }) as typeof document.createElement);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:qq-png");
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const origImage = globalThis.Image;
    class SucceedingImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    globalThis.Image = SucceedingImage as unknown as typeof Image;
    try {
      await user.click(screen.getByRole("button", { name: "Export QQ" }));
      await user.click(screen.getByRole("menuitem", { name: "Plot · PNG (2×)" }));
      await waitFor(() => expect(createdCanvas).not.toBeNull());
      await waitFor(() => {
        expect(createdCanvas!.width).toBe(0);
        expect(createdCanvas!.height).toBe(0);
      });
      expect(revokeSpy).toHaveBeenCalledWith("blob:qq-png");
      await waitFor(() => expect(pngAnnouncements).toHaveLength(1));
    } finally {
      unsubPng();
      globalThis.Image = origImage;
    }
  });

  it("simplifies 10k orthogonal staircase bins cleanly and fast in strictly O(n) time", () => {
    // Adversarial PheWeb-style 2D pixel-grid staircase (50% duplicate-X steps) that triggers DP's O(n²) cliff.
    const steps = 5_000;
    const staircaseBins: [number, number][] = [];
    for (let i = 0; i < steps; i += 1) {
      const x = (i / steps) * 7.2;
      const y = x + 0.2 * x * x;
      const nextX = ((i + 1) / steps) * 7.2;
      staircaseBins.push([x, y], [nextX, y]);
    }
    const heavySummary: PublicQqSummary = {
      count: 20_000_000,
      lambda: 1.04,
      gcLambda: { "0.5": 1.04 },
      overall: { maxExpQval: 7.5, points: staircaseBins },
    };

    const start = performance.now();
    render(
      <ExportsEnabledProvider enabled>
        <PublicQqCard
          trait="STAIR_10K"
          traitLabel="Staircase 10k"
          ancestry="all"
          ancestryLabel="All ancestries"
          summary={heavySummary}
        />
      </ExportsEnabledProvider>,
    );
    const elapsedMs = performance.now() - start;

    const polyline = screen.getByTestId("public-qq-stratum-0").querySelector("polyline");
    expect(polyline).not.toBeNull();
    const vertices = polyline!.getAttribute("points")!.trim().split(/\s+/);
    expect(vertices.length).toBeGreaterThanOrEqual(2);
    expect(vertices.length).toBeLessThan(600);
    expect(elapsedMs).toBeLessThan(1_500);
  });

  it("lays out SVG export header/footer without title-vs-lambda collision or overflow and emits ASCII minus in CSV/TSV approx_p", async () => {
    const user = userEvent.setup();
    const heterogeneous = parsePublicQqSummary({
      overall: {
        count: 15_000_000,
        gc_lambda: { "0.5": 1.048, "0.1": 1.041, "0.01": 1.055, "0.001": 1.092 },
      },
      by_maf: [
        {
          maf_range: [0.0001, 0.001],
          count: 1_000_000,
          qq: {
            bins: [
              [0, 0],
              [4.2, 8.4],
            ],
            max_exp_qval: 6.3,
          },
        },
        {
          maf_range: [0.05, 0.5],
          count: 14_000_000,
          qq: {
            bins: [
              [0, 0],
              [6.8, 15.0],
            ],
            max_exp_qval: 7.45,
          },
        },
      ],
      ci: [
        { x: 0, y_min: 0, y_max: 0 },
        { x: 7.45, y_min: 6.1, y_max: 8.8 },
      ],
    });

    // Narrow viewport (360px) forces wrapping of title, lambda row, reference legend items, caveat, and provenance.
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(360);
    render(
      <ExportsEnabledProvider enabled>
        <PublicQqCard
          trait="VERY_LONG_PUBLIC_PHENOTYPE_IDENTIFIER_2026"
          traitLabel="Serum low-density lipoprotein cholesterol adjusted for statin medication use"
          ancestry="all-combined-meta"
          ancestryLabel="All ancestries combined · Both sexes"
          summary={heterogeneous}
          releaseId="release-2026-q4-complete"
          genomeBuild="GRCh38"
        />
      </ExportsEnabledProvider>,
    );

    const readBlobText = (blob: Blob): Promise<string> =>
      new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(reader.error ?? new Error("Failed to read Blob"));
        reader.readAsText(blob);
      });
    const downloads: Array<{ filename: string; blob: Blob }> = [];
    const blobsByUrl = new Map<string, Blob>();
    let seq = 0;
    vi.spyOn(URL, "createObjectURL").mockImplementation((obj: Blob | MediaSource) => {
      const url = `blob:m12-${++seq}`;
      if (obj instanceof Blob) blobsByUrl.set(url, obj);
      return url;
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      const blob = blobsByUrl.get(this.href);
      if (blob) downloads.push({ filename: this.download, blob });
    });

    await user.click(screen.getByRole("button", { name: "Export QQ" }));
    await user.click(screen.getByRole("menuitem", { name: "Plot · SVG" }));
    const svgText = await readBlobText(downloads[0].blob);
    const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
    const rootSvg = doc.documentElement;
    const exportW = Number(rootSvg.getAttribute("width"));
    const exportH = Number(rootSvg.getAttribute("height"));
    expect(exportW).toBe(360);

    // Header title and λGC badges occupy strictly separated rows (no y collision).
    const header = doc.querySelector('[data-export-header="true"]')!;
    const titleEl = header.querySelector("text")!;
    const lambdaEls = Array.from(header.querySelectorAll('[data-export-lambda="true"]'));
    expect(lambdaEls.length).toBeGreaterThanOrEqual(1);
    const titleY = Number(titleEl.getAttribute("y"));
    for (const lambdaEl of lambdaEls) {
      expect(Number(lambdaEl.getAttribute("y"))).toBeGreaterThan(titleY + 14);
    }

    // Footer caveat and provenance wrap into multiple <tspan> rows and stay inside [0, exportH].
    const legend = doc.querySelector('[data-export-legend="true"]')!;
    const provenance = legend.querySelector('[data-export-provenance="true"]')!;
    expect(provenance.querySelectorAll("tspan").length).toBeGreaterThan(1);
    for (const textNode of Array.from(legend.querySelectorAll("text"))) {
      const y = Number(textNode.getAttribute("y"));
      const x = Number(textNode.getAttribute("x"));
      expect(x).toBeLessThan(exportW);
      expect(y).toBeLessThan(exportH);
    }

    // CSV and TSV exports use ASCII "-" (not Unicode U+2212 "−") in approx_p so spreadsheets/pandas parse numerically.
    await user.click(screen.getByRole("button", { name: "Export QQ" }));
    await user.click(screen.getByRole("menuitem", { name: "Points · CSV" }));
    const csvText = await readBlobText(downloads[1].blob);
    const csvLines = csvText.trim().split(/\r?\n/);
    const approxPCol = csvLines[0].split(",").indexOf("approx_p");
    expect(approxPCol).toBeGreaterThan(-1);
    const csvApproxPs = csvLines.slice(1).map((line) => line.split(",")[approxPCol]);
    expect(csvApproxPs.some((val) => /^\d+\.\d+e-\d+$/.test(val))).toBe(true);
    for (const val of csvApproxPs) {
      expect(val).not.toContain("−");
      expect(Number.isFinite(Number(val))).toBe(true);
    }

    await user.click(screen.getByRole("button", { name: "Export QQ" }));
    await user.click(screen.getByRole("menuitem", { name: "Points · TSV" }));
    const tsvText = await readBlobText(downloads[2].blob);
    const tsvLines = tsvText.trim().split(/\r?\n/);
    const tsvApproxPs = tsvLines.slice(1).map((line) => line.split("\t")[approxPCol]);
    expect(tsvApproxPs.some((val) => /^\d+\.\d+e-\d+$/.test(val))).toBe(true);
    for (const val of tsvApproxPs) {
      expect(val).not.toContain("−");
      expect(Number.isFinite(Number(val))).toBe(true);
    }
  });
});
