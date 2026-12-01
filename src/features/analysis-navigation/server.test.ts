import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDataset, LOCAL_DATASET } from "@/lib/datasets";
const mocks = vi.hoisted(() => ({ interactions: vi.fn(), series: vi.fn(), context: vi.fn(async (_dataset: unknown, _view: unknown, run: () => Promise<unknown>) => run()) }));
vi.mock("@/lib/pheweb/pheweb2-source", () => ({ interactionAnalyses: mocks.interactions }));
vi.mock("@/lib/pheweb/queries", () => ({ getTraitSeries: mocks.series }));
vi.mock("@/lib/pheweb/dataset-context", () => ({ withDatasetData: mocks.context }));
import { resolveAdditiveModeGroup, resolveInteractionModeSelection } from "./server";

const dataset = getDataset("clsa")!;
beforeEach(() => { mocks.interactions.mockReset(); mocks.series.mockReset(); mocks.context.mockClear(); });
describe("declared group preservation between analysis modes", () => {
  it("preserves a matching source-declared interaction group and term", async () => {
    mocks.interactions.mockResolvedValue([{ stratum: "all-combined", interaction: "sex" }, { stratum: "european-female", interaction: "age" }]);
    expect(await resolveInteractionModeSelection(dataset, "t", "european-female")).toEqual({ group: "european-female", term: "age" });
    expect(mocks.interactions).toHaveBeenCalledWith(dataset, "t");
  });

  it("does not send an additive group that lacks an interaction analysis to the interaction loader", async () => {
    mocks.interactions.mockResolvedValue([{ stratum: "all-combined", interaction: "sex" }]);
    expect(await resolveInteractionModeSelection(dataset, "t", "all-female")).toBeNull();
  });

  it("retains the group on the additive return only when that phenotype declares it", async () => {
    mocks.series.mockReturnValue([{ ancestry: "all-combined" }, { ancestry: "european-combined" }]);
    expect(await resolveAdditiveModeGroup(dataset, "t", "european-combined")).toBe("european-combined");
    expect(await resolveAdditiveModeGroup(dataset, "t", "all-female")).toBeNull();
    expect(mocks.context).toHaveBeenCalledWith(dataset, ["phenotypes"], expect.any(Function));
  });

  it("keeps navigation available when optional counterpart discovery fails", async () => {
    mocks.interactions.mockRejectedValue(new Error("source offline"));
    mocks.series.mockImplementation(() => { throw new Error("catalog unavailable"); });
    expect(await resolveInteractionModeSelection(dataset, "t", "all-combined")).toBeNull();
    expect(await resolveAdditiveModeGroup(dataset, "t", "all-combined")).toBeNull();
  });

  it.each([LOCAL_DATASET, getDataset("ukb-topmed")!])("does not add source reads for unsupported source $id", async (source) => {
    expect(await resolveInteractionModeSelection(source, "t", "g")).toBeNull();
    expect(await resolveAdditiveModeGroup(source, "t", "g")).toBeNull();
    expect(mocks.interactions).not.toHaveBeenCalled();
    expect(mocks.context).not.toHaveBeenCalled();
  });
});
