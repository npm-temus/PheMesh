import { describe, expect, it } from "vitest";
import {
  parsePhenotypeExportRequest,
  parsePhewasExportRequest,
  parseRegionExportRequest,
  phewasExportLimit,
} from "@/features/visualizations-next/export/contracts";
import { buildAncestryRegistry, MAX_ANCESTRY_ID_LENGTH } from "@/lib/ancestry";

function phenotypeExport(ancestry: string): URL {
  const url = new URL("https://pheweb.test/api/visualizations/phenotype/export");
  url.search = new URLSearchParams({
    family: "filtered-manhattan", format: "json", scope: "displayed_subset",
    release: "test-release", trait: "bmi", ancestry, afFilterPreset: "all:all", csq: "all",
  }).toString();
  return url;
}

describe("phenotype export ancestry identities", () => {
  it("accepts the release's ancestry slug when it is longer than the former 32-character cap", () => {
    const { ancestries } = buildAncestryRegistry(["Population subgroup with an ancestry name longer than thirty two characters"], null);
    const ancestry = ancestries[0].id;
    expect(ancestry.length).toBeGreaterThan(32);
    expect(parsePhenotypeExportRequest(phenotypeExport(ancestry))).toMatchObject({
      ok: true, value: { ancestry },
    });
  });

  it("uses the same 512-character request identity bound as the trait", () => {
    expect(parsePhenotypeExportRequest(phenotypeExport("a".repeat(MAX_ANCESTRY_ID_LENGTH)))).toMatchObject({ ok: true });
    expect(parsePhenotypeExportRequest(phenotypeExport("a".repeat(MAX_ANCESTRY_ID_LENGTH + 1)))).toEqual({ ok: false, code: "invalid_request" });
  });

  it.each(["", "East Asian", "east_asian", "east/asian", "east\u0000asian"])("refuses a malformed ancestry %j", (ancestry) => {
    expect(parsePhenotypeExportRequest(phenotypeExport(ancestry))).toEqual({ ok: false, code: "invalid_request" });
  });

  it("leaves membership in the active release to the source lookup", () => {
    expect(parsePhenotypeExportRequest(phenotypeExport("not-in-this-release"))).toMatchObject({
      ok: true, value: { ancestry: "not-in-this-release" },
    });
  });
});

describe("the PheWAS export limit", () => {
  it("is what it always was for the sample's four ancestries: 40,000 rows and 64 MiB", () => {
    expect(phewasExportLimit(4)).toEqual({ rows: 40_000, bytes: 64 * 1024 * 1024 });
  });

  it("grows with the release's ancestries, so a fifth does not make a valid export too big to offer", () => {
    expect(phewasExportLimit(5).rows).toBe(50_000);
    expect(phewasExportLimit(3).rows).toBe(30_000);
    expect(phewasExportLimit(6).bytes).toBe(96 * 1024 * 1024);
  });

  it("never falls below one ancestry's worth", () => {
    expect(phewasExportLimit(0).rows).toBe(10_000);
  });
});

describe("long release indel variant and focus bounds", () => {
  const longIndel = `1:123456789:${"A".repeat(870)}:G`;

  it("accepts an 884-char indel in PheWAS variant and regional focus requests", () => {
    expect(longIndel.length).toBe(884);
    const phewasUrl = new URL("https://pheweb.test/api/visualizations/phewas/export");
    phewasUrl.search = new URLSearchParams({
      format: "csv",
      scope: "exact_eligible_rows",
      release: "test-release",
      variant: longIndel,
    }).toString();
    expect(parsePhewasExportRequest(phewasUrl)).toMatchObject({
      ok: true,
      value: { variant: { variantId: longIndel } },
    });

    const regionUrl = new URL("https://pheweb.test/api/visualizations/region/export");
    regionUrl.search = new URLSearchParams({
      format: "csv",
      scope: "exact_eligible_rows",
      release: "test-release",
      trait: "bmi",
      ancestry: "bangladesh",
      region: "1:123456000-123457000",
      focus: longIndel,
    }).toString();
    expect(parseRegionExportRequest(regionUrl)).toMatchObject({
      ok: true,
      value: { focus: longIndel },
    });
  });

  it("allows variant and focus up to 2048 chars and rejects values past 2048 or with control chars", () => {
    const prefix = "1:100:";
    const suffix = ":G";
    const atLimit = `${prefix}${"A".repeat(2048 - prefix.length - suffix.length)}${suffix}`;
    const overLimit = `${prefix}${"A".repeat(2049 - prefix.length - suffix.length)}${suffix}`;

    const okUrl = new URL("https://pheweb.test/api/visualizations/phewas/export");
    okUrl.search = new URLSearchParams({
      format: "json",
      scope: "exact_eligible_rows",
      release: "test-release",
      variant: atLimit,
    }).toString();
    expect(parsePhewasExportRequest(okUrl)).toMatchObject({ ok: true, value: { variant: { variantId: atLimit } } });

    okUrl.searchParams.set("variant", overLimit);
    expect(parsePhewasExportRequest(okUrl)).toEqual({ ok: false, code: "invalid_request" });

    okUrl.searchParams.set("variant", "1:100:A:G\u0007");
    expect(parsePhewasExportRequest(okUrl)).toEqual({ ok: false, code: "invalid_request" });

    const regionUrl = new URL("https://pheweb.test/api/visualizations/region/export");
    regionUrl.search = new URLSearchParams({
      format: "json",
      scope: "exact_eligible_rows",
      release: "test-release",
      trait: "t".repeat(513),
      ancestry: "bangladesh",
      region: "1:1-1000",
      focus: atLimit,
    }).toString();
    // Trait still respects the default 512-char request text bound.
    expect(parseRegionExportRequest(regionUrl)).toEqual({ ok: false, code: "invalid_request" });

    regionUrl.searchParams.set("trait", "bmi");
    expect(parseRegionExportRequest(regionUrl)).toMatchObject({ ok: true, value: { focus: atLimit } });

    regionUrl.searchParams.set("focus", overLimit);
    expect(parseRegionExportRequest(regionUrl)).toEqual({ ok: false, code: "invalid_request" });
  });
});
