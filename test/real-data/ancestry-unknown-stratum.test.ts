import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { GET as phenotypeExport } from "@/app/api/visualizations/phenotype/export/route";
import { GET as regionExport } from "@/app/api/visualizations/region/export/route";
import { getReleaseId } from "@/lib/pheweb/queries";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import { filteredManhattanSource } from "@/lib/pheweb/plots";
import { filteredResultSnapshot } from "@/lib/pheweb/result-snapshots";
import { loadRegionRows } from "@/features/regional-page/server";

/**
 * A NAME THAT IS WELL-FORMED BUT NO STRATUM OF THE RELEASE.
 *
 * Which strata exist is the release's to say, so the places that parse a request
 * (`?ancestry=`) check only that the name could be one, and leave "is it one of these?" to
 * the loaders. That is only safe if every loader answers an unknown stratum with a clean
 * 4xx. These drive the real export handlers against the real release, because a null
 * phenocode that reached a path join would be a 500 and nothing else would show it.
 */
const release = getReleaseId();
const TRAIT = "dlab27_hba1c_percent";

const ask = (handler: (request: NextRequest) => Promise<Response>, path: string, params: Record<string, string>) =>
  handler(new NextRequest(`http://localhost${path}?${new URLSearchParams({ release, trait: TRAIT, ...params })}`));

const regional = async (ancestry: string) => {
  const loaded = await loadRegionRows(TRAIT, ancestry, { chrom: "11", start: 5026943, end: 5426943 });
  return ask(regionExport, "/api/visualizations/region/export", {
    format: "csv", scope: "exact_eligible_rows", ancestry, region: "11:5026943-5426943",
    snapshot: loaded.status === "failed" ? "snapshot-unavailable" : loaded.response.snapshotId!,
  });
};

/** The filtered Manhattan is the one family that also names a preset, and its default is "all:all". */
const phenotype = async (family: string, ancestry: string) => {
  const source = family !== "qq" ? await filteredManhattanSource(TRAIT, ancestry, "all:all") : null;
  return ask(phenotypeExport, "/api/visualizations/phenotype/export", {
    family, format: "csv", scope: "displayed_subset", ancestry,
    ...(family === "filtered-manhattan" ? { afFilterPreset: "all:all" } : {}),
    ...(family !== "qq" ? { snapshot: source ? filteredResultSnapshot(getLocalDataset(), source).snapshotId : "snapshot-unavailable" } : {}),
  });
};

describe("the export handlers, given a stratum the release does not have", () => {
  it("answer the regional export with a client error, not a failure of the server", async () => {
    expect((await regional("bangladesh")).status).toBe(200);
    const response = await regional("martian");
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
  });

  // The known-stratum control can cold-scan millions of rows while the other
  // integration suites are scanning too.
  it.each(["manhattan", "filtered-manhattan", "qq"])("answer the %s export with a client error, not a failure of the server", async (family) => {
    const known = await phenotype(family, "bangladesh");
    expect(known.status, `${family} on a real stratum`).toBe(200);
    const response = await phenotype(family, "martian");
    expect(response.status, family).toBeGreaterThanOrEqual(400);
    expect(response.status, family).toBeLessThan(500);
  }, 30_000);

  it("still refuse a name that could not be a stratum at all, before any loader is asked", async () => {
    expect((await regional("Mars%21")).status).toBe(400);
    expect((await phenotype("manhattan", "")).status).toBe(400);
    expect((await phenotype("manhattan", "a b")).status).toBe(400);
  });
});
