import { beforeEach, describe, expect, it, vi } from "vitest";
import { LOCAL_DATASET } from "@/lib/datasets";

const navigation = vi.hoisted(() => ({
  redirect: vi.fn((url: string): never => {
    throw Object.assign(new Error(`NEXT_REDIRECT:${url}`), { digest: `NEXT_REDIRECT;replace;${url};307;` });
  }),
  notFound: vi.fn((): never => {
    throw Object.assign(new Error("NEXT_NOT_FOUND"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
  }),
}));

const localDataset = vi.hoisted(() => ({
  getLocalDataset: vi.fn(() => LOCAL_DATASET),
}));

vi.mock("next/navigation", () => navigation);
vi.mock("@/lib/pheweb/local-dataset", () => localDataset);

import LegacyGeneRegionPage from "./page";

beforeEach(() => {
  navigation.redirect.mockClear();
  navigation.notFound.mockClear();
  localDataset.getLocalDataset.mockReset().mockReturnValue(LOCAL_DATASET);
});

describe("LegacyGeneRegionPage", () => {
  it("redirects with single-encoded gene name and ?trait=", async () => {
    await expect(
      LegacyGeneRegionPage({
        params: Promise.resolve({ trait: "dlab27_hba1c_percent", name: "HLA-A%2FB" }),
        searchParams: Promise.resolve({ foo: "1" }),
      }),
    ).rejects.toThrow("NEXT_REDIRECT:/gene/HLA-A%2FB?trait=dlab27_hba1c_percent");

    expect(navigation.redirect).toHaveBeenCalledWith("/gene/HLA-A%2FB?trait=dlab27_hba1c_percent");
  });

  it.each([
    ["malformed percent encoding in name", { trait: "hba1c", name: "%E0%A4%A" }],
    ["malformed percent encoding in trait", { trait: "%ZZ", name: "HBB" }],
    ["dot segment", { trait: "hba1c", name: "." }],
    ["parent dot segment", { trait: "hba1c", name: ".." }],
    ["encoded parent dot segment", { trait: "hba1c", name: "%2E%2E" }],
    ["blank gene name", { trait: "hba1c", name: "%20%20" }],
    ["blank trait", { trait: "%20", name: "HBB" }],
    ["control char in gene name", { trait: "hba1c", name: "HBB%0A" }],
  ])("calls notFound() for %s", async (_label, params) => {
    await expect(
      LegacyGeneRegionPage({ params: Promise.resolve(params) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(navigation.notFound).toHaveBeenCalledOnce();
    expect(navigation.redirect).not.toHaveBeenCalled();
  });
});
