import { expect, it, vi } from "vitest";
import { filteredExportActions } from "./export-actions";
import { filteredMetadata } from "../server";
import { buildManhattanModel } from "../manhattan/manhattan-model";
import { manhattanFixtureSource } from "../manhattan/manhattan-fixture";
import { getDataset, LOCAL_DATASET } from "@/lib/datasets";
import type { FilteredManhattanSourceDto } from "@/lib/plots/source-contracts";
const capture = vi.hoisted(() => vi.fn());
vi.mock("@/features/visualizations-next/export/toolbar-actions", async original => ({
  ...await original<typeof import("@/features/visualizations-next/export/toolbar-actions")>(),
  canvasPngExportAction: (input: unknown) => { capture(input); return { label: "PNG", onSelect: vi.fn() }; },
}));
it("exports source-AF and consequence provenance consistently in PNG and data URLs", () => {
  const source: FilteredManhattanSourceDto = {
    manhattan: manhattanFixtureSource(), algorithmVersion: "source-af-presets-v1",
    filter: {
      frequencyBasis: "source_af", preset: "all:custom:0.8:1", variantClass: "all",
      consequenceCategory: "lof", consequenceAvailable: true,
      afBand: { id: "custom", min: .8, max: 1, includeMax: true }, nullAfPolicy: "excluded",
      counts: { sourceVariants: 100, eligibleVariants: 100, excludedVariants: 0, eligibleDistinctLoci: 1, snvVariants: 100, indelVariants: 0, otherVariants: 0, sourceNullAfVariants: 0, eligibleNullAfVariants: 0 },
    },
  };
  const model = buildManhattanModel(source.manhattan, { focus: null });
  const result = { status: "ready" as const, metadata: filteredMetadata(source, model.points.length, false, LOCAL_DATASET), data: { model, filter: source.filter, selectedEvidence: null, focusStatus: { status: "not_requested" as const } } };
  const actions = filteredExportActions({ result, ancestryLabel: "Cohort", exportRootId: "plot", selectedId: null, visibleWindow: "whole genome" });
  expect(capture).toHaveBeenCalledWith(expect.objectContaining({
    filename: expect.stringContaining("-lof-2x.png"),
    metadata: expect.objectContaining({
      normalizedState: expect.objectContaining({ afFilterPreset: "all:custom:0.8:1", csq: "lof" }),
      scientificParameters: expect.objectContaining({
        frequencyBasis: "source_af",
        afBand: source.filter.afBand,
        consequenceCategory: "lof",
        legendRows: [
          expect.objectContaining({ symbol: "●", text: expect.stringMatching(/Circle/i) }),
          expect.objectContaining({ symbol: "■", text: expect.stringMatching(/tiles/i) }),
        ],
      }),
    }),
  }));
  expect(actions.length).toBeGreaterThan(1);
});

it("sanitizes ancestry, uses the public-summary PNG stem, and supplies public range legend rows", () => {
  const publicDataset = getDataset("ukb-saige")!;
  const source: FilteredManhattanSourceDto = {
    manhattan: { ...manhattanFixtureSource(), ancestry: "study-cohort" },
    algorithmVersion: "public-summary-v1",
    filter: {
      frequencyBasis: "source_af", preset: "all:all", variantClass: "all",
      consequenceCategory: "all", consequenceAvailable: false,
      afBand: { id: "all", min: null, max: null, includeMax: null }, nullAfPolicy: "included",
      publicSummary: true,
      counts: { sourceVariants: 100, eligibleVariants: 100, excludedVariants: 0, eligibleDistinctLoci: 1, snvVariants: 100, indelVariants: 0, otherVariants: 0, sourceNullAfVariants: 0, eligibleNullAfVariants: 0 },
    },
  };
  const model = { ...buildManhattanModel(source.manhattan, { focus: null }), ancestry: "..study..cohort.." };
  const result = {
    status: "ready" as const,
    metadata: filteredMetadata(source, model.points.length, false, publicDataset),
    data: { model, filter: source.filter, selectedEvidence: null, focusStatus: { status: "not_requested" as const } },
  };
  filteredExportActions({ dataset: publicDataset, result, ancestryLabel: "Study cohort", exportRootId: "plot", selectedId: null, visibleWindow: "whole genome" });
  expect(capture).toHaveBeenLastCalledWith(expect.objectContaining({
    filename: expect.stringMatching(/^[^.].*-study-cohort-public-summary-2x\.png$/),
    metadata: expect.objectContaining({
      scientificParameters: expect.objectContaining({
        legendRows: [
          expect.objectContaining({ symbol: "●", text: expect.stringMatching(/Circle/i) }),
          expect.objectContaining({ symbol: "│", text: expect.stringMatching(/summary bins|ranges/i) }),
        ],
      }),
    }),
  }));
});
