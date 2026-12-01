import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDataset } from "@/lib/datasets";
import { association } from "@/lib/pheweb/public-model";
import type { InteractionDefinition } from "@/lib/pheweb/pheweb2-source";

const mocks = vi.hoisted(() => ({
  interactionAnalyses: vi.fn(),
  interactionManhattanPlot: vi.fn(),
}));

vi.mock("@/lib/pheweb/pheweb2-source", () => ({
  interactionAnalyses: mocks.interactionAnalyses,
  interactionManhattanPlot: mocks.interactionManhattanPlot,
}));

import { loadInteractionPage } from "./server";

const dataset = getDataset("clsa")!;
const definition = (interaction: string, stratification: string): InteractionDefinition => ({
  ...association({ phenocode: "smoking", phenostring: "Smoking", category: "Lifestyle", pval: 1e-8, num_samples: 1000 }),
  phenocode: "smoking",
  effectKind: "interaction",
  interaction,
  stratification,
  stratum: stratification.replace(".", "-"),
  groupLabel: stratification,
});

beforeEach(() => {
  mocks.interactionAnalyses.mockReset();
  mocks.interactionManhattanPlot.mockReset().mockResolvedValue({
    effectKind: "interaction",
    sourceTest: "CUSTOM_GxSex",
    plot: { variants: [], bins: [] },
  });
});

describe("loadInteractionPage", () => {
  it("copies definitions before sorting so cached interactionAnalyses arrays are never mutated in place", async () => {
    const cached = Object.freeze([
      definition("sex", "european.female"),
      definition("age", "all.combined"),
    ]) as unknown as InteractionDefinition[];
    mocks.interactionAnalyses.mockResolvedValue(cached);

    const result = await loadInteractionPage(dataset, "smoking", {});
    expect(result.status).toBe("ready");
    if (result.status === "ready") {
      expect(result.data.definitions.map((entry) => entry.term)).toEqual(["age", "sex"]);
    }
    expect(cached.map((entry) => entry.interaction)).toEqual(["sex", "age"]);
  });
});
