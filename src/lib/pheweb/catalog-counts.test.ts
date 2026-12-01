import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PhewebCatalog } from "./catalog";

const mocks = vi.hoisted(() => ({
  getCatalog: vi.fn(),
  publicDatasetContext: vi.fn(),
}));

vi.mock("./catalog", () => ({ getCatalog: mocks.getCatalog }));
vi.mock("./dataset-context", () => ({ publicDatasetContext: mocks.publicDatasetContext }));

import { getCatalogCounts } from "./queries";

describe("getCatalogCounts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.publicDatasetContext.mockReturnValue(undefined);
  });

  it("computes local trait, ancestry, and series counts from the catalog without opening SQLite", () => {
    mocks.getCatalog.mockReturnValue({
      traits: [{ trait: "bmi" }, { trait: "height" }],
      series: [
        { ancestry: "all-mega" },
        { ancestry: "bangladesh" },
        { ancestry: "all-mega" },
      ],
    } as unknown as PhewebCatalog);

    expect(getCatalogCounts()).toEqual({
      traits: 2,
      ancestries: 2,
      series: 3,
    });
    expect(mocks.getCatalog).toHaveBeenCalledTimes(1);
  });

  it("uses the public dataset context without touching the local catalog or SQLite", () => {
    mocks.publicDatasetContext.mockReturnValue({
      catalog: {
        traits: [{ trait: "t1" }],
        ancestries: [{ id: "cohort" }],
        series: [{ ancestry: "cohort" }],
      },
    });

    expect(getCatalogCounts()).toEqual({
      traits: 1,
      ancestries: 1,
      series: 1,
    });
    expect(mocks.getCatalog).not.toHaveBeenCalled();
  });
});
