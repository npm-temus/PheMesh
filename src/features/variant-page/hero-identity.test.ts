import { describe, expect, it } from "vitest";
import { heroIdentity, heroIdentityFromRouteId } from "@/features/variant-page/hero-identity";
import { gnomadUrl, ucscUrl } from "@/lib/variants";

const parsed = { chrom: "11", pos: 5226943, ref: "C", alt: "T" } as const;

describe("heroIdentity", () => {
  it("carries exactly what the URL can say, and marks the rest as unknown rather than empty", () => {
    expect(heroIdentity(parsed, "GRCh38")).toEqual({
      chrom: "11", pos: 5226943, ref: "C", alt: "T",
      rsids: null, geneName: null, consequence: null,
      gnomadHref: gnomadUrl(parsed), ucscHref: ucscUrl(parsed),
    });
  });

  it("builds a GRCh37 gnomAD v2.1 link and UCSC hg19 link with ±100 bp flank, mapping MT to chrM", () => {
    expect(heroIdentity(parsed, "GRCh37").gnomadHref).toBe(
      "https://gnomad.broadinstitute.org/variant/11-5226943-C-T?dataset=gnomad_r2_1",
    );
    expect(heroIdentity(parsed, "GRCh38").gnomadHref).toBe(
      "https://gnomad.broadinstitute.org/variant/11-5226943-C-T?dataset=gnomad_r4",
    );
    expect(heroIdentity(parsed, "GRCh37").ucscHref).toBe(
      `https://genome.ucsc.edu/cgi-bin/hgTracks?db=hg19&position=${encodeURIComponent("chr11:5226843-5227043")}`,
    );
    expect(heroIdentity({ chrom: "MT", pos: 50, ref: "A", alt: "G" }, "GRCh37").ucscHref).toBe(
      `https://genome.ucsc.edu/cgi-bin/hgTracks?db=hg19&position=${encodeURIComponent("chrM:1-150")}`,
    );
  });
});

describe("heroIdentityFromRouteId", () => {
  const expected = heroIdentity(parsed, "GRCh38");

  it("reads a percent-encoded route param (the server's `params`)", () => {
    expect(heroIdentityFromRouteId("11%3A5226943%3AC%3AT", "GRCh38")).toEqual(expected);
  });

  it("reads an already-decoded one, since a variant id never contains a literal %", () => {
    expect(heroIdentityFromRouteId("11:5226943:C:T", "GRCh38")).toEqual(expected);
  });

  it("canonicalises any accepted spelling", () => {
    expect(heroIdentityFromRouteId("chr11-5226943-c-t", "GRCh38")).toEqual(expected);
  });

  it("returns null for what is not a variant, or is missing, so a caller can fall back", () => {
    for (const bad of ["nonsense", "", undefined, null, "11%3A5226943%3AC%"]) {
      expect(heroIdentityFromRouteId(bad as string | undefined, "GRCh38")).toBeNull();
    }
  });
});
