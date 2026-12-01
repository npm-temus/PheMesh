import { beforeEach, describe, expect, it, vi } from "vitest";
import { notFound, redirect } from "next/navigation";
import { DynamicServerError } from "next/dist/client/components/hooks-server-context";
import { PublicSourceError } from "@/lib/pheweb/public-http";
import { InvalidPublicData } from "@/lib/pheweb/public-model";
import { loadAssociationPageData } from "../src/lib/associations/page-data";

beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });

describe("association model boundary preserves framework control flow", () => {
  it("rethrows redirects and native not-found without logging them as data failures", async () => {
    await expect(loadAssociationPageData("gene", async () => redirect("/phenotypes")))
      .rejects.toMatchObject({ digest: expect.stringContaining("NEXT_REDIRECT") });
    await expect(loadAssociationPageData("gene", async () => notFound()))
      .rejects.toMatchObject({ digest: expect.stringContaining("404") });
    expect(console.error).not.toHaveBeenCalled();
  });

  it("rethrows request-time dynamic signals", async () => {
    const signal = new DynamicServerError("Fixture request data");
    await expect(loadAssociationPageData("phenotype", async () => { throw signal; })).rejects.toBe(signal);
    expect(console.error).not.toHaveBeenCalled();
  });

  it("rethrows PublicSourceError and InvalidPublicData for renderPageRoute to handle", async () => {
    const unavailable = new PublicSourceError("unavailable", "Upstream offline");
    const missing = new PublicSourceError("not_found", "Missing upstream");
    const invalid = new InvalidPublicData();
    await expect(loadAssociationPageData("variant", async () => { throw unavailable; })).rejects.toBe(unavailable);
    await expect(loadAssociationPageData("variant", async () => { throw missing; })).rejects.toBe(missing);
    await expect(loadAssociationPageData("variant", async () => { throw invalid; })).rejects.toBe(invalid);
    expect(console.error).not.toHaveBeenCalled();
  });

  it("retains the existing unavailable result for an operational read failure", async () => {
    const error = new Error("Fixture read failed");
    await expect(loadAssociationPageData("variant", async () => { throw error; }))
      .resolves.toEqual({ state: "unavailable", code: "association_data_unavailable", surface: "variant" });
    expect(console.error).toHaveBeenCalledWith("[page-data:variant]", error);
  });
});
