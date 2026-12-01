import { StrictMode } from "react";
import axe from "axe-core";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExportsEnabledProvider } from "@/components/ExportsEnabledProvider";
import type {
  CohortVariantResult,
  CompareDatasetDescriptor,
  CompareStreamEvent,
} from "./contracts";
import { parseCompareQuery } from "./query";
import { GlobalVariantCompareWorkspace } from "./workspace";

const navigation = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: navigation.replace, push: navigation.push }),
}));

const DESCRIPTORS: readonly CompareDatasetDescriptor[] = [
  {
    datasetId: "ukb-topmed",
    datasetName: "UK Biobank TOPMed-imputed",
    shortName: "UKB TOPMed",
    ancestryGroup: "European",
    modality: "EHR & Disease",
    genomeBuild: "GRCh38",
    apiLabel: "PheWeb 1",
    cohortLabel: "White British (EUR)",
    binaryEffectScale: "log_odds",
    participants: "~400,000",
    dataUsageUrl: "https://pheweb.org/UKB-TOPMed/about",
    homeHref: "/datasets/ukb-topmed",
  },
  {
    datasetId: "ukb-saige",
    datasetName: "UK Biobank HRC-imputed",
    shortName: "UKB HRC",
    ancestryGroup: "European",
    modality: "EHR & Disease",
    genomeBuild: "GRCh37",
    apiLabel: "PheWeb 1",
    cohortLabel: "White British (EUR)",
    binaryEffectScale: "log_odds",
    participants: "~400,000",
    dataUsageUrl: "https://pheweb.org/UKB-SAIGE/about",
    homeHref: "/datasets/ukb-saige",
  },
  {
    datasetId: "bbj",
    datasetName: "BioBank Japan PheWeb",
    shortName: "BioBank Japan",
    ancestryGroup: "East Asian",
    modality: "Multi-domain",
    genomeBuild: "GRCh37",
    apiLabel: "PheWeb 1",
    cohortLabel: null,
    binaryEffectScale: null,
    participants: "Varies by phenotype",
    dataUsageUrl: "https://pheweb.jp/about",
    homeHref: "/datasets/bbj",
  },
  {
    datasetId: "local",
    datasetName: "Local dataset",
    shortName: "Local",
    ancestryGroup: "Unverified",
    modality: "Multi-domain",
    genomeBuild: "GRCh38",
    apiLabel: "Local release",
    cohortLabel: null,
    binaryEffectScale: null,
    participants: "Not supplied",
    dataUsageUrl: null,
    homeHref: "/",
  },
];

function ndjsonResponse(events: readonly CompareStreamEvent[]): Response {
  const encoder = new TextEncoder();
  const payload = `${events.map((e) => JSON.stringify(e)).join("\n")}\n`;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(payload));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "application/x-ndjson" },
  });
}

const STREAM_COHORTS: readonly CohortVariantResult[] = [
  {
    ...DESCRIPTORS[0],
    status: "ready",
    resolutionMethod: "rsid_autocomplete",
    variant: {
      variantId: "10:112998590:C:T",
      chrom: "10",
      pos: 112998590,
      ref: "C",
      alt: "T",
      rsids: ["rs7903146"],
      geneName: "TCF7L2",
      consequence: "intron_variant",
      variantHref: "/datasets/ukb-topmed/variant/10%3A112998590%3AC%3AT",
    },
    strata: [{ id: "study-cohort", label: "White British (EUR)", pooled: false }],
    associations: [
      {
        key: "250.2::study-cohort",
        phenocode: "250.2",
        label: "Type 2 diabetes",
        category: "Endocrine",
        stratumId: "study-cohort",
        stratumLabel: "White British (EUR)",
        pooled: false,
        pval: 1e-120,
        atFloor: false,
        beta: 0.32,
        se: 0.015,
        af: 0.29,
        caseAf: null,
        controlAf: null,
        maf: null,
        samples: 400_000,
        cases: 25_000,
        controls: 375_000,
        consequence: "intron_variant",
        effectScale: "log_odds",
        phenoHref: "/datasets/ukb-topmed/pheno/250.2",
      },
    ],
    totalAssociations: 1,
    retrievedAt: "2026-11-25T14:00:00.000Z",
    elapsedMs: 120,
  },
  {
    ...DESCRIPTORS[1],
    status: "ready",
    resolutionMethod: "rsid_autocomplete",
    variant: {
      variantId: "10:114758349:T:C",
      chrom: "10",
      pos: 114758349,
      ref: "T",
      alt: "C",
      rsids: ["rs7903146"],
      geneName: "TCF7L2",
      consequence: "intron_variant",
      variantHref: "/datasets/ukb-saige/variant/10%3A114758349%3AT%3AC",
    },
    strata: [{ id: "study-cohort", label: "White British (EUR)", pooled: false }],
    associations: [
      {
        key: "250.2::study-cohort",
        phenocode: "250.2",
        label: "Type 2 diabetes",
        category: "Endocrine",
        stratumId: "study-cohort",
        stratumLabel: "White British (EUR)",
        pooled: false,
        pval: 1e-110,
        atFloor: false,
        beta: -0.30,
        se: 0.016,
        af: 0.72,
        caseAf: null,
        controlAf: null,
        maf: null,
        samples: 400_000,
        cases: 24_000,
        controls: 376_000,
        consequence: "intron_variant",
        effectScale: "log_odds",
        phenoHref: "/datasets/ukb-saige/pheno/250.2",
      },
    ],
    totalAssociations: 1,
    retrievedAt: "2026-11-25T14:00:00.000Z",
    elapsedMs: 140,
  },
  {
    ...DESCRIPTORS[2],
    status: "ready",
    resolutionMethod: "rsid_autocomplete",
    variant: {
      variantId: "10:114758349:C:T",
      chrom: "10",
      pos: 114758349,
      ref: "C",
      alt: "T",
      rsids: ["rs7903146"],
      geneName: "TCF7L2",
      consequence: "intron_variant",
      variantHref: "/datasets/bbj/variant/10%3A114758349%3AC%3AT",
    },
    strata: [{ id: "study-cohort", label: "Study cohort", pooled: false }],
    associations: [
      {
        key: "HbA1c::study-cohort",
        phenocode: "HbA1c",
        label: "HbA1c",
        category: "Biomarkers",
        stratumId: "study-cohort",
        stratumLabel: "Study cohort",
        pooled: false,
        pval: 1e-22,
        atFloor: false,
        beta: 0.09,
        se: 0.01,
        af: 0.032,
        caseAf: null,
        controlAf: null,
        maf: null,
        samples: 93_000,
        cases: null,
        controls: null,
        consequence: "intron_variant",
        effectScale: "quantitative",
        phenoHref: "/datasets/bbj/pheno/HbA1c",
      },
    ],
    totalAssociations: 1,
    retrievedAt: "2026-11-25T14:00:00.000Z",
    elapsedMs: 180,
  },
  {
    ...DESCRIPTORS[3],
    status: "no_data",
    strata: [],
    associations: [],
    totalAssociations: 0,
    retrievedAt: null,
    elapsedMs: 0,
    message: "No local release configured.",
  },
];

beforeEach(() => {
  navigation.replace.mockReset();
  navigation.push.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("GlobalVariantCompareWorkspace", () => {
  it("streams 16-biobank results, swaps Ref ↔ Alt instantaneously without refetching, displays overlap & mixed-scale guardrails, and passes axe accessibility checks", async () => {
    const parsed = parseCompareQuery("rs7903146");
    if (!parsed.ok) throw new Error("expected valid query");

    const fetchMock = vi.fn(async () =>
      ndjsonResponse([
        {
          type: "start",
          query: parsed.query,
          queriedAt: "2026-11-25T14:00:00.000Z",
          datasets: DESCRIPTORS,
        },
        ...STREAM_COHORTS.map((result) => ({ type: "cohort" as const, result })),
        {
          type: "done",
          completedAt: "2026-11-25T14:00:01.000Z",
          snapshotId: "global-v1-deadbeef1234",
          localReleaseId: null,
          localReleaseKind: null,
          sources: [],
          liftover: null,
          bridgedRsid: null,
          defaultOrientation: { ref: "C", alt: "T" },
        },
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(
      <ExportsEnabledProvider enabled={true}>
        <GlobalVariantCompareWorkspace
          datasets={DESCRIPTORS}
          initialQuery="rs7903146"
          initialBuild="GRCh38"
          initialTraitFilter=""
          initialError={null}
          initialParsed={parsed.query}
        />
      </ExportsEnabledProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("table", { name: "Allele-aligned cross-biobank comparison" })).toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Check aligned & flipped rows.
    const table = screen.getByRole("table", { name: "Allele-aligned cross-biobank comparison" });
    const hrcRow = table.querySelector('tr[data-cohort-row="ukb-saige"]') as HTMLElement;
    expect(within(hrcRow).getByText("+0.3000")).toBeInTheDocument();
    expect(within(hrcRow).getByText("0.280")).toBeInTheDocument();
    expect(within(hrcRow).getByText("Flipped β & AF")).toBeInTheDocument();

    // Mixed scale partitioning & UKB participant overlap guardrails are visible, with separate scale axes.
    expect(screen.getByText(/Mixed phenotype scales partitioned onto separate axes/i)).toBeInTheDocument();
    expect(screen.getByText(/Participant overlap across plotted biobanks/i)).toBeInTheDocument();
    expect(table.querySelector('tr[data-scale-axis="log_odds"]')).not.toBeNull();
    expect(table.querySelector('tr[data-scale-axis="quantitative"]')).not.toBeNull();

    // Unmounted local cohort reports cleanly in the status tray.
    expect(screen.getByText("No local release configured.")).toBeInTheDocument();

    // Clicking Swap Ref ↔ Alt flips all aligned β signs & EAFs client-side with ZERO extra fetches!
    fireEvent.click(screen.getByRole("button", { name: /Swap Ref ↔ Alt/i }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const topmedRow = table.querySelector('tr[data-cohort-row="ukb-topmed"]') as HTMLElement;
    expect(within(topmedRow).getByText("−0.3200")).toBeInTheDocument();
    expect(within(topmedRow).getByText("0.710")).toBeInTheDocument();
    expect(within(hrcRow).getByText("−0.3000")).toBeInTheDocument();
    expect(within(hrcRow).getByText("0.720")).toBeInTheDocument();

    // Switching to Odds Ratio mode enables log-scale OR for confirmed log-odds rows.
    fireEvent.click(screen.getByRole("button", { name: "Odds Ratio (OR)" }));
    expect(within(table).getByText("OR (95% CI)")).toBeInTheDocument();

    // Export buttons appear when enabled (including JSON export).
    expect(screen.getByRole("button", { name: "SVG figure" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "TSV" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "CSV" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "JSON" })).toBeInTheDocument();

    // Accessibility check via axe-core.
    const a11y = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(a11y.violations).toEqual([]);
  });

  it("hides export buttons when EXPORTS_ENABLED is false", async () => {
    const parsed = parseCompareQuery("rs7903146");
    if (!parsed.ok) throw new Error("expected valid query");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        ndjsonResponse([
          { type: "start", query: parsed.query, queriedAt: "2026-11-25T14:00:00.000Z", datasets: DESCRIPTORS },
          { type: "cohort", result: STREAM_COHORTS[0] },
          { type: "done", completedAt: "2026-11-25T14:00:01.000Z", snapshotId: "global-v1-abc", localReleaseId: null, localReleaseKind: null, sources: [], liftover: null, bridgedRsid: null, defaultOrientation: { ref: "C", alt: "T" } },
        ]),
      ),
    );

    render(
      <ExportsEnabledProvider enabled={false}>
        <GlobalVariantCompareWorkspace
          datasets={DESCRIPTORS}
          initialQuery="rs7903146"
          initialBuild="GRCh38"
          initialTraitFilter=""
          initialError={null}
          initialParsed={parsed.query}
        />
      </ExportsEnabledProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("table", { name: "Allele-aligned cross-biobank comparison" })).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "SVG figure" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "TSV" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "CSV" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "JSON" })).not.toBeInTheDocument();
  });

  it("recovers cleanly from React StrictMode double-mount abort and never renders a contradictory empty state", async () => {
    const parsed = parseCompareQuery("rs7903146");
    if (!parsed.ok) throw new Error("expected valid query");

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      return ndjsonResponse([
        {
          type: "start",
          query: parsed.query,
          queriedAt: "2026-11-25T14:00:00.000Z",
          datasets: DESCRIPTORS,
        },
        ...STREAM_COHORTS.map((result) => ({ type: "cohort" as const, result })),
        {
          type: "done",
          completedAt: "2026-11-25T14:00:01.000Z",
          snapshotId: "global-v1-strictmode",
          localReleaseId: null,
          localReleaseKind: null,
          sources: [],
          liftover: null,
          bridgedRsid: null,
          defaultOrientation: { ref: "C", alt: "T" },
        },
      ]);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <StrictMode>
        <ExportsEnabledProvider enabled={true}>
          <GlobalVariantCompareWorkspace
            datasets={DESCRIPTORS}
            initialQuery="rs7903146"
            initialBuild="GRCh38"
            initialTraitFilter=""
            initialError={null}
            initialParsed={parsed.query}
          />
        </ExportsEnabledProvider>
      </StrictMode>,
    );

    await waitFor(() => {
      expect(screen.getByRole("table", { name: "Allele-aligned cross-biobank comparison" })).toBeInTheDocument();
    });
    expect(screen.queryByText(/No biobank returned associations/i)).not.toBeInTheDocument();
    // StrictMode invokes mount -> cleanup (abort) -> remount, so fetch succeeds on the surviving mount.
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("hides Quantitative only button when only binary scales are mixed, renders forest hover tooltip, and syncs ?trait= in the URL", async () => {
    const parsed = parseCompareQuery("rs7903146");
    if (!parsed.ok) throw new Error("expected valid query");

    window.history.replaceState(null, "", "/variants/compare?q=rs7903146&trait=diabetes");
    const replaceSpy = vi.spyOn(window.history, "replaceState");

    const binaryOnlyCohorts: readonly CohortVariantResult[] = [
      STREAM_COHORTS[0],
      {
        ...STREAM_COHORTS[2],
        associations: [
          {
            ...STREAM_COHORTS[2].associations[0],
            key: "T2D::study-cohort",
            phenocode: "T2D",
            label: "Type 2 diabetes",
            cases: 45_000,
            controls: 165_000,
            samples: 210_000,
            effectScale: "binary_unconfirmed",
          },
          {
            ...STREAM_COHORTS[2].associations[0],
            key: "HbA1c::study-cohort",
            phenocode: "HbA1c",
            label: "HbA1c",
            effectScale: "quantitative",
          },
        ],
        totalAssociations: 2,
      },
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        ndjsonResponse([
          { type: "start", query: parsed.query, queriedAt: "2026-11-25T14:00:00.000Z", datasets: DESCRIPTORS },
          ...binaryOnlyCohorts.map((result) => ({ type: "cohort" as const, result })),
          { type: "done", completedAt: "2026-11-25T14:00:01.000Z", snapshotId: "global-v1-binmix", localReleaseId: null, localReleaseKind: null, sources: [], liftover: null, bridgedRsid: null, defaultOrientation: { ref: "C", alt: "T" } },
        ]),
      ),
    );

    render(
      <ExportsEnabledProvider enabled={true}>
        <GlobalVariantCompareWorkspace
          datasets={DESCRIPTORS}
          initialQuery="rs7903146"
          initialBuild="GRCh38"
          initialTraitFilter="diabetes"
          initialError={null}
          initialParsed={parsed.query}
        />
      </ExportsEnabledProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("table", { name: "Allele-aligned cross-biobank comparison" })).toBeInTheDocument();
    });

    // Mixed binary scales: Log-odds only is shown, Quantitative only is NOT shown, and binary_unconfirmed stays table-only.
    expect(screen.getByRole("button", { name: "Log-odds only" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Quantitative only" })).not.toBeInTheDocument();
    const binTable = screen.getByRole("table", { name: "Allele-aligned cross-biobank comparison" });
    expect(binTable.querySelector('tbody[data-scale-section="log_odds"]')).not.toBeNull();
    expect(binTable.querySelector('tbody[data-scale-section="unplotted"]')).not.toBeNull();
    expect(within(binTable).getByText("Table only · scale unconfirmed")).toBeInTheDocument();

    // Hovering a forest plot track displays the floating tooltip with exact 95% CI details.
    const forestTrack = screen.getAllByRole("img", { name: /aligned β/i })[0];
    fireEvent.mouseEnter(forestTrack);
    expect(screen.getByRole("tooltip")).toBeInTheDocument();
    fireEvent.mouseLeave(forestTrack);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

    // Updating the phenotype filter syncs `?trait=` into the URL.
    const traitInput = screen.getByLabelText("Match phenotype across all biobanks");
    fireEvent.change(traitInput, { target: { value: "glucose" } });
    await waitFor(() => {
      expect(replaceSpy).toHaveBeenCalledWith(null, "", "/variants/compare?q=rs7903146&trait=glucose");
    });

    replaceSpy.mockRestore();
    window.history.replaceState(null, "", "/");
  });

  it("applies deterministic done.defaultOrientation regardless of cohort stream arrival order and flips palindromic SNVs without dropping plotted cohorts", async () => {
    const parsed = parseCompareQuery("rs7903146");
    if (!parsed.ok) throw new Error("expected valid query");

    // Stream ukb-saige (T/C) BEFORE ukb-topmed (C/T), then emit done.defaultOrientation = C/T.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        ndjsonResponse([
          { type: "start", query: parsed.query, queriedAt: "2026-11-25T14:00:00.000Z", datasets: DESCRIPTORS },
          { type: "cohort", result: STREAM_COHORTS[1] },
          { type: "cohort", result: STREAM_COHORTS[0] },
          { type: "done", completedAt: "2026-11-25T14:00:01.000Z", snapshotId: "global-v1-order", localReleaseId: null, localReleaseKind: null, sources: [], liftover: null, bridgedRsid: null, defaultOrientation: { ref: "C", alt: "T" } },
        ]),
      ),
    );

    const first = render(
      <ExportsEnabledProvider enabled={true}>
        <GlobalVariantCompareWorkspace
          datasets={DESCRIPTORS}
          initialQuery="rs7903146"
          initialBuild="GRCh38"
          initialTraitFilter=""
          initialError={null}
          initialParsed={parsed.query}
        />
      </ExportsEnabledProvider>,
    );

    await waitFor(() => {
      const table = screen.getByRole("table", { name: "Allele-aligned cross-biobank comparison" });
      const topmedRow = table.querySelector('tr[data-cohort-row="ukb-topmed"]') as HTMLElement | null;
      expect(topmedRow).not.toBeNull();
      expect(within(topmedRow!).getByText("+0.3200")).toBeInTheDocument();
    });
    first.unmount();

    // Palindromic A/T variant: clicking Swap Ref ↔ Alt inverts β & EAF cleanly without wiping the plot.
    const palParsed = parseCompareQuery("rs12345");
    if (!palParsed.ok) throw new Error("expected valid query");
    const palCohort: CohortVariantResult = {
      ...STREAM_COHORTS[0],
      variant: { ...STREAM_COHORTS[0].variant!, variantId: "1:100:A:T", ref: "A", alt: "T", rsids: ["rs12345"] },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        ndjsonResponse([
          { type: "start", query: palParsed.query, queriedAt: "2026-11-25T14:00:00.000Z", datasets: DESCRIPTORS },
          { type: "cohort", result: palCohort },
          { type: "done", completedAt: "2026-11-25T14:00:01.000Z", snapshotId: "global-v1-pal", localReleaseId: null, localReleaseKind: null, sources: [], liftover: null, bridgedRsid: null, defaultOrientation: { ref: "A", alt: "T" } },
        ]),
      ),
    );

    render(
      <ExportsEnabledProvider enabled={true}>
        <GlobalVariantCompareWorkspace
          datasets={DESCRIPTORS}
          initialQuery="rs12345"
          initialBuild="GRCh38"
          initialTraitFilter=""
          initialError={null}
          initialParsed={palParsed.query}
        />
      </ExportsEnabledProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("table", { name: "Allele-aligned cross-biobank comparison" })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: /Swap Ref ↔ Alt/i }));
    const palTable = screen.getByRole("table", { name: "Allele-aligned cross-biobank comparison" });
    const palRow = palTable.querySelector('tr[data-cohort-row="ukb-topmed"]') as HTMLElement;
    expect(within(palRow).getByText("−0.3200")).toBeInTheDocument();
    expect(within(palRow).getByText("0.710")).toBeInTheDocument();
  });

  it("displays explicit Lifted badge for coordinate-lifted cohorts and hides Unverified when local dataset declares Multi-ancestry", async () => {
    const parsed = parseCompareQuery("10:112998590:C:T", "GRCh38");
    if (!parsed.ok) throw new Error("expected valid query");

    const liftInfo = {
      fromBuild: "GRCh38" as const,
      toBuild: "GRCh37" as const,
      sourceVariantId: "10:112998590:C:T",
      liftedVariantId: "10:114758349:C:T",
      strand: "+" as const,
      chain: "hg38ToHg19.primary",
    };
    const configuredDescriptors: CompareDatasetDescriptor[] = [
      ...DESCRIPTORS.slice(0, 3),
      {
        ...DESCRIPTORS[3],
        ancestryGroup: "Multi-ancestry",
        binaryEffectScale: "log_odds",
      },
    ];
    const liftedBbj: CohortVariantResult = {
      ...STREAM_COHORTS[2],
      resolutionMethod: "lifted_coordinate",
      liftover: liftInfo,
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        ndjsonResponse([
          { type: "start", query: parsed.query, queriedAt: "2026-11-26T00:00:00.000Z", datasets: configuredDescriptors },
          { type: "cohort", result: liftedBbj },
          {
            type: "done",
            completedAt: "2026-11-26T00:00:01.000Z",
            snapshotId: "global-v2-lifted",
            localReleaseId: "pheweb-manifest-v1-local",
            localReleaseKind: "manifest",
            sources: [{ sourceId: "bbj:pheweb1:https://pheweb.jp/api/variant/10-114758349-C-T", contentDigest: "abc", retrievedAt: "2026-11-26T00:00:00.000Z", identityKind: "content" }],
            bridgedRsid: null,
            liftover: liftInfo,
            defaultOrientation: { ref: "C", alt: "T" },
          },
        ]),
      ),
    );

    render(
      <ExportsEnabledProvider enabled={true}>
        <GlobalVariantCompareWorkspace
          datasets={configuredDescriptors}
          initialQuery="10:112998590:C:T"
          initialBuild="GRCh38"
          initialTraitFilter=""
          initialError={null}
          initialParsed={parsed.query}
        />
      </ExportsEnabledProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("table", { name: "Allele-aligned cross-biobank comparison" })).toBeInTheDocument();
    });
    expect(screen.getByText("Lifted GRCh38→GRCh37")).toBeInTheDocument();
    expect(screen.getByText(/Lifted GRCh38 → GRCh37 \(10:114758349:C:T\)/)).toBeInTheDocument();
    expect(screen.getByText(/Local release/)).toBeInTheDocument();
    expect(screen.getByText(/1 source receipts/)).toBeInTheDocument();

    const ancestrySelect = screen.getByLabelText("Filter by ancestry group") as HTMLSelectElement;
    const optionValues = [...ancestrySelect.options].map((o) => o.value);
    expect(optionValues).not.toContain("Unverified");
  });

  it("surfaces STRAND_FLIP_SUSPECTED badge and guardrail note when same-ancestry palindromic cohorts have complementary EAFs", async () => {
    const parsed = parseCompareQuery("rs55555");
    if (!parsed.ok) throw new Error("expected valid query");

    const palEurA: CohortVariantResult = {
      ...STREAM_COHORTS[0],
      variant: { ...STREAM_COHORTS[0].variant!, variantId: "1:500000:A:T", ref: "A", alt: "T", rsids: ["rs55555"] },
      associations: [{ ...STREAM_COHORTS[0].associations[0], beta: 0.30, af: 0.20 }],
    };
    const palEurB: CohortVariantResult = {
      ...STREAM_COHORTS[1],
      variant: { ...STREAM_COHORTS[1].variant!, variantId: "1:500000:A:T", ref: "A", alt: "T", rsids: ["rs55555"] },
      associations: [{ ...STREAM_COHORTS[1].associations[0], beta: -0.28, af: 0.80 }],
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        ndjsonResponse([
          { type: "start", query: parsed.query, queriedAt: "2026-11-29T12:00:00.000Z", datasets: DESCRIPTORS },
          { type: "cohort", result: palEurA },
          { type: "cohort", result: palEurB },
          {
            type: "done",
            completedAt: "2026-11-29T12:00:01.000Z",
            snapshotId: "global-v2-strandflip",
            localReleaseId: null,
            localReleaseKind: null,
            sources: [],
            bridgedRsid: null,
            liftover: null,
            defaultOrientation: { ref: "A", alt: "T" },
          },
        ]),
      ),
    );

    const { container } = render(
      <ExportsEnabledProvider enabled={true}>
        <GlobalVariantCompareWorkspace
          datasets={DESCRIPTORS}
          initialQuery="rs55555"
          initialBuild="GRCh38"
          initialTraitFilter=""
          initialError={null}
          initialParsed={parsed.query}
        />
      </ExportsEnabledProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("table", { name: "Allele-aligned cross-biobank comparison" })).toBeInTheDocument();
    });
    expect(screen.getAllByText(/STRAND_FLIP_SUSPECTED/).length).toBeGreaterThanOrEqual(2);
    const a11y = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(a11y.violations).toEqual([]);
  });

  it("renders Zero-Overlap MIS Heterogeneity decomposition and runs interactive 500 kb coloc.abf with 0 axe violations", async () => {
    const parsed = parseCompareQuery("rs7903146");
    if (!parsed.ok) throw new Error("expected valid query");

    const tpmiDesc: CompareDatasetDescriptor = {
      datasetId: "tpmi",
      datasetName: "Taiwan Precision Medicine Initiative",
      shortName: "TPMI Taiwan",
      ancestryGroup: "East Asian",
      modality: "EHR & Disease",
      genomeBuild: "GRCh38",
      apiLabel: "PheWeb 1",
      cohortLabel: "Han Chinese (EAS)",
      binaryEffectScale: "log_odds",
      participants: "~328,000",
      dataUsageUrl: "https://pheweb.ibms.sinica.edu.tw",
      homeHref: "/datasets/tpmi",
    };
    const finngenDesc: CompareDatasetDescriptor = {
      datasetId: "finngen-r13",
      datasetName: "FinnGen R13",
      shortName: "FinnGen R13",
      ancestryGroup: "European",
      modality: "EHR & Disease",
      genomeBuild: "GRCh38",
      apiLabel: "FinnGen",
      cohortLabel: "Finnish (FIN)",
      binaryEffectScale: "log_odds",
      participants: "500,186",
      dataUsageUrl: "https://www.finngen.fi",
      homeHref: "/datasets/finngen-r13",
    };

    const descs = [DESCRIPTORS[0], DESCRIPTORS[1], finngenDesc, tpmiDesc];
    const finngenCohort: CohortVariantResult = {
      ...STREAM_COHORTS[0],
      ...finngenDesc,
      associations: [
        {
          ...STREAM_COHORTS[0].associations[0],
          phenocode: "E4_DM2",
          key: "E4_DM2::study-cohort",
          beta: 0.29,
          se: 0.015,
          af: 0.20,
        },
      ],
    };
    const tpmiCohort: CohortVariantResult = {
      ...STREAM_COHORTS[0],
      ...tpmiDesc,
      associations: [
        {
          ...STREAM_COHORTS[0].associations[0],
          phenocode: "250.2",
          key: "250.2::study-cohort",
          beta: 0.22,
          se: 0.025,
          af: 0.035,
        },
      ],
    };

    const colocMockResponse = {
      schemaVersion: "phemesh-global-coloc-v1",
      status: "ok",
      snapshotId: "coloc-v1-0123456789abcdef",
      queriedAt: "2026-11-29T12:00:00.000Z",
      completedAt: "2026-11-29T12:00:01.000Z",
      targetBuild: "GRCh38",
      window: { chrom: "10", start: 112748590, end: 113248590, centerPos: 112998590, windowKb: 500 },
      cohort1: {
        datasetId: "ukb-topmed",
        datasetName: "UK Biobank TOPMed-imputed",
        shortName: "UKB TOPMed",
        ancestryGroup: "European",
        genomeBuild: "GRCh38",
        phenocode: "250.2",
        label: "Type 2 diabetes",
        category: "Endocrine",
        stratum: null,
        eligibility: { eligible: true, colocType: "cc", n: 400000, s: 0.0625, reason: "Confirmed" },
        ldPopulation: "EUR",
        ldStatus: "ok",
        ldMatchedSnps: 450,
        fetchedWindow: { chrom: "10", start: 112748590, end: 113248590 },
        liftover: null,
        elapsedMs: 120,
      },
      cohort2: {
        datasetId: "tpmi",
        datasetName: "Taiwan Precision Medicine Initiative",
        shortName: "TPMI Taiwan",
        ancestryGroup: "East Asian",
        genomeBuild: "GRCh38",
        phenocode: "250.2",
        label: "Type 2 diabetes",
        category: "Endocrine",
        stratum: null,
        eligibility: { eligible: true, colocType: "cc", n: 328000, s: 0.18, reason: "Confirmed" },
        ldPopulation: "EAS",
        ldStatus: "ok",
        ldMatchedSnps: 410,
        fetchedWindow: { chrom: "10", start: 112748590, end: 113248590 },
        liftover: null,
        elapsedMs: 150,
      },
      overlaps: [],
      coloc: {
        status: "ok",
        verdict: "colocalized_h4",
        blockCode: null,
        blockReason: null,
        flags: [],
        priors: { p1: 1e-4, p2: 1e-4, p12: 1e-5 },
        cohort1SdY: null,
        cohort2SdY: null,
        cohort1PriorVar: 0.04,
        cohort2PriorVar: 0.04,
        harmonization: {
          cohort1ValidSnps: 500,
          cohort2ValidSnps: 480,
          intersectionSnps: 420,
          alignedSnps: 410,
          flippedSnps: 10,
          strandFlippedSnps: 0,
          excludedPalindromicAmbiguous: 0,
          excludedStrandFlipSuspected: 0,
          excludedIncompatible: 0,
          excludedMultiallelicAmbiguous: 0,
          palindromicNearHalfCount: 0,
        },
        posteriors: { ppH0: 0, ppH1: 0, ppH2: 0, ppH3: 0.01, ppH4: 0.99 },
        priorSensitivity: [
          { p12: 1e-6, ppH0: 0, ppH1: 0, ppH2: 0, ppH3: 0.09, ppH4: 0.91 },
          { p12: 5e-6, ppH0: 0, ppH1: 0, ppH2: 0, ppH3: 0.02, ppH4: 0.98 },
          { p12: 1e-5, ppH0: 0, ppH1: 0, ppH2: 0, ppH3: 0.01, ppH4: 0.99 },
          { p12: 5e-5, ppH0: 0, ppH1: 0, ppH2: 0, ppH3: 0.002, ppH4: 0.998 },
        ],
        priorRobustH4: true,
        cohort1Cs: {
          validSnpCount: 500,
          csSize: 4,
          csMass: 0.96,
          retainedSnpsInIntersection: 4,
          retainedMass: 0.96,
          retainedFraction: 1,
          leadVariantId: "10:112998590:C:T",
          leadPip: 0.55,
          leadMlogp: 120,
          snps: [],
        },
        cohort2Cs: {
          validSnpCount: 480,
          csSize: 3,
          csMass: 0.96,
          retainedSnpsInIntersection: 3,
          retainedMass: 0.96,
          retainedFraction: 1,
          leadVariantId: "10:112998590:C:T",
          leadPip: 0.62,
          leadMlogp: 45,
          snps: [],
        },
        jointCs: [
          {
            variantId: "10:112998590:C:T",
            chrom: "10",
            pos: 112998590,
            ref: "C",
            alt: "T",
            rsid: "rs7903146",
            pip: 0.985,
            cumPip: 0.985,
            beta1: 0.32,
            se1: 0.015,
            pval1: 1e-120,
            mlogp1: 120,
            beta2: 0.22,
            se2: 0.025,
            pval2: 1e-45,
            mlogp2: 45,
          },
        ],
        jointCsSize: 1,
        csNarrowingFactor: { vsMinSingleCs: 3, vsCohort1Cs: 4, vsCohort2Cs: 3 },
        spaDiscordance: {
          flagged: false,
          maxAbsMlogpDiff: 0.1,
          worstRatio: 1.0,
          discordantSnps: [],
          sensitivityPosteriors: null,
          verdictChanged: false,
        },
        multiSignalWarnings: [],
        intersectionSeries: [
          {
            variantId: "10:112998590:C:T",
            chrom: "10",
            pos: 112998590,
            ref: "C",
            alt: "T",
            rsid: "rs7903146",
            beta1: 0.32,
            se1: 0.015,
            pval1: 1e-120,
            mlogp1: 120,
            af1: 0.29,
            r2_1: 1,
            beta2: 0.22,
            se2: 0.025,
            pval2: 1e-45,
            mlogp2: 45,
            af2: 0.035,
            r2_2: 1,
            snpPpH4: 0.985,
            inJointCs: true,
          },
        ],
      },
      message: null,
      sources: [{ sourceId: "ukb-topmed:region", contentDigest: "abc", retrievedAt: "2026-11-29T12:00:00.000Z", identityKind: "content" }],
    };

    const fetchMock = vi.fn(async (url: string) => {
      if (url.startsWith("/api/variants/coloc")) {
        return Response.json(colocMockResponse);
      }
      return ndjsonResponse([
        { type: "start", query: parsed.query, queriedAt: "2026-11-29T12:00:00.000Z", datasets: descs },
        { type: "cohort", result: STREAM_COHORTS[0] },
        { type: "cohort", result: STREAM_COHORTS[1] },
        { type: "cohort", result: finngenCohort },
        { type: "cohort", result: tpmiCohort },
        {
          type: "done",
          completedAt: "2026-11-29T12:00:01.000Z",
          snapshotId: "global-v2-mis",
          localReleaseId: null,
          localReleaseKind: null,
          sources: [],
          bridgedRsid: null,
          liftover: null,
          defaultOrientation: { ref: "C", alt: "T" },
        },
      ]);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(
      <ExportsEnabledProvider enabled={true}>
        <GlobalVariantCompareWorkspace
          datasets={descs}
          initialQuery="rs7903146"
          initialBuild="GRCh38"
          initialTraitFilter=""
          initialError={null}
          initialParsed={parsed.query}
        />
      </ExportsEnabledProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText(/Zero-Overlap Heterogeneity Decomposition/i)).toBeInTheDocument();
    });

    // MIS selected 3 zero-overlap log_odds cohorts (UKB TOPMed, FinnGen R13, TPMI Taiwan) and excluded UKB HRC.
    expect(screen.getByText(/3 zero-overlap cohorts across 2 ancestry groups/i)).toBeInTheDocument();
    expect(screen.getByText(/Excluded from MIS to guarantee zero participant overlap/i)).toBeInTheDocument();

    // Run live 500 kb coloc.abf from the UI panel.
    fireEvent.click(screen.getByRole("button", { name: /Run 500 kb coloc\.abf/i }));
    await waitFor(() => {
      expect(screen.getByText(/Colocalized \(PP_H4 ≥ 0\.80\)/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/1 joint SNP/i)).toBeInTheDocument();
    expect(screen.getByText(/Wallace prior-robust/i)).toBeInTheDocument();

    // Switching Cohort 2 must immediately clear the previous pair's coloc result so stale posteriors never leak.
    const cohort1Select = screen.getByLabelText("Coloc Cohort 1") as HTMLSelectElement;
    const cohort2Select = screen.getByLabelText("Coloc Cohort 2") as HTMLSelectElement;
    const altOption = [...cohort2Select.options].find(
      (o) => o.value !== cohort2Select.value && o.value !== cohort1Select.value,
    );
    expect(altOption).toBeDefined();
    fireEvent.change(cohort2Select, { target: { value: altOption!.value } });
    expect(screen.queryByText(/Colocalized \(PP_H4 ≥ 0\.80\)/i)).not.toBeInTheDocument();

    // Re-running with SPA_DISCORDANCE + MULTI_SIGNAL_WARNING + cross-build liftover + sdY.est renders full diagnostics cleanly.
    const diagColocResponse = {
      ...colocMockResponse,
      cohort2: {
        ...colocMockResponse.cohort2,
        liftover: {
          fromBuild: "GRCh37",
          toBuild: "GRCh38",
          centerLiftedPos: 114758349,
          attemptedSnps: 480,
          liftedSnps: 478,
          unmappedSnps: 2,
          minusStrandComplementedSnps: 1,
        },
      },
      coloc: {
        ...colocMockResponse.coloc,
        flags: ["SPA_DISCORDANCE", "MULTI_SIGNAL_WARNING"],
        cohort1SdY: 1.425,
        spaDiscordance: {
          flagged: true,
          maxAbsMlogpDiff: 4.25,
          worstRatio: 1.35,
          discordantSnps: [
            {
              cohort: 1,
              variantId: "10:112998590:C:T",
              zWald: 12.1,
              zReported: 8.9,
              mlogpWald: 33.1,
              mlogpReported: 28.85,
              absMlogpDiff: 4.25,
              zRatio: 1.35,
            },
          ],
          sensitivityPosteriors: { ppH0: 0, ppH1: 0, ppH2: 0, ppH3: 0.04, ppH4: 0.96 },
          verdictChanged: false,
        },
        multiSignalWarnings: [
          {
            cohort: 2,
            leadVariantId: "10:112998590:C:T",
            secondaryVariantId: "10:113050000:G:A",
            secondaryPos: 113050000,
            secondaryPval: 1e-8,
            secondaryMlogp: 8.0,
            r2ToLead: 0.02,
          },
        ],
      },
    };
    fetchMock.mockImplementationOnce(async () => Response.json(diagColocResponse));
    fireEvent.click(screen.getByRole("button", { name: /Run 500 kb coloc\.abf/i }));
    await waitFor(() => {
      expect(screen.getByRole("region", { name: "Colocalization statistical diagnostics" })).toBeInTheDocument();
    });
    expect(screen.getByText(/Max \|Δ−log₁₀p\| = 4\.25/)).toBeInTheDocument();
    expect(screen.getByText(/10:113050000:G:A/)).toBeInTheDocument();
    expect(screen.getByText(/478\/480 lifted, 2 unmapped/)).toBeInTheDocument();
    expect(screen.getByText(/sdY = 1\.425/)).toBeInTheDocument();

    const a11y = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(a11y.violations).toEqual([]);
  });

  it("renders a full-control phenotype dropdown with a visible chevron indicator that updates cleanly and passes axe checks", async () => {
    const parsed = parseCompareQuery("rs7903146");
    if (!parsed.ok) throw new Error("expected valid query");

    const multiTraitCohort: CohortVariantResult = {
      ...STREAM_COHORTS[2],
      associations: [
        {
          ...STREAM_COHORTS[2].associations[0],
          key: "T2D::study-cohort",
          phenocode: "T2D",
          label: "Type 2 diabetes",
          pval: 1e-40,
          beta: 0.28,
          se: 0.02,
          effectScale: "log_odds",
          phenoHref: "/datasets/bbj/pheno/T2D",
        },
        {
          ...STREAM_COHORTS[2].associations[0],
          key: "HbA1c::study-cohort",
          phenocode: "HbA1c",
          label: "HbA1c",
          pval: 1e-22,
          beta: 0.09,
          se: 0.01,
          effectScale: "quantitative",
        },
      ],
      totalAssociations: 2,
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        ndjsonResponse([
          { type: "start", query: parsed.query, queriedAt: "2026-11-25T14:00:00.000Z", datasets: DESCRIPTORS },
          { type: "cohort", result: multiTraitCohort },
          {
            type: "done",
            completedAt: "2026-11-25T14:00:01.000Z",
            snapshotId: "global-v1-picker",
            localReleaseId: null,
            localReleaseKind: null,
            sources: [],
            liftover: null,
            bridgedRsid: null,
            defaultOrientation: { ref: "C", alt: "T" },
          },
        ]),
      ),
    );

    const { container } = render(
      <ExportsEnabledProvider enabled={true}>
        <GlobalVariantCompareWorkspace
          datasets={DESCRIPTORS}
          initialQuery="rs7903146"
          initialBuild="GRCh38"
          initialTraitFilter=""
          initialError={null}
          initialParsed={parsed.query}
        />
      </ExportsEnabledProvider>,
    );

    const picker = (await screen.findByLabelText("Select phenotype for BioBank Japan")) as HTMLSelectElement;
    const wrapper = picker.parentElement as HTMLElement;
    const visualFace = wrapper.querySelector('[aria-hidden="true"]') as HTMLElement;
    expect(visualFace).not.toBeNull();
    expect(visualFace.querySelector("svg")).not.toBeNull();
    expect(visualFace).toHaveTextContent("Type 2 diabetes (p=1.0e−40)");

    // Clicking the dropdown itself or the cohort link does not hijack row navigation.
    fireEvent.click(picker);
    expect(navigation.push).not.toHaveBeenCalled();

    const row = picker.closest('tr[data-cohort-row="bbj"]') as HTMLElement;
    // Prevent jsdom's unimplemented <a> navigation at the document level AFTER React's row handler runs.
    const preventAnchorNav = (event: Event) => event.preventDefault();
    document.addEventListener("click", preventAnchorNav);
    fireEvent.click(within(row).getByRole("link", { name: "BioBank Japan" }));
    document.removeEventListener("click", preventAnchorNav);
    expect(navigation.push).not.toHaveBeenCalled();

    // Clicking anywhere else on the row navigates to the active phenotype page.
    fireEvent.click(within(row).getByText("+0.2800"));
    expect(navigation.push).toHaveBeenCalledWith("/datasets/bbj/pheno/T2D");

    // Switching the phenotype updates both the display label and the phenocode link.
    fireEvent.change(picker, { target: { value: "HbA1c::study-cohort" } });
    expect(picker.value).toBe("HbA1c::study-cohort");
    expect(visualFace).toHaveTextContent("HbA1c (p=1.0e−22)");
    expect(within(row).getByRole("link", { name: "Open HbA1c in BioBank Japan" })).toHaveAttribute(
      "href",
      "/datasets/bbj/pheno/HbA1c",
    );

    // Cmd/Ctrl-clicking the row opens the phenotype page in a new tab instead of router.push.
    navigation.push.mockReset();
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    fireEvent.click(within(row).getByText("+0.0900"), { metaKey: true });
    expect(openSpy).toHaveBeenCalledWith("/datasets/bbj/pheno/HbA1c", "_blank", "noopener,noreferrer");
    expect(navigation.push).not.toHaveBeenCalled();
    openSpy.mockRestore();

    const a11y = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(a11y.violations).toEqual([]);
  });
});
