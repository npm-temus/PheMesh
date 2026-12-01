import { describe, expect, it } from "vitest";
import { locus } from "@/features/phenotype-page/test-fixtures";
import { buildStrata, pickAncestry, unhonouredNotice } from "@/features/phenotype-page/strata";
import { type Ancestry } from "@/lib/constants";
import { SAMPLE_ANCESTRY_IDS as ANCESTRIES, SAMPLE_LOOKUP, SECOND_RELEASE_LOOKUP } from "@/lib/ancestry-fixtures";
import type { PhewebSeries } from "@/lib/pheweb/catalog";

/** One stratum of a phenotype; `analysed` with no association is what the release calls a `null` result. */
function row(ancestry: Ancestry, hasAssociation = true): PhewebSeries {
  return {
    phenocode: `B_${ancestry}`,
    trait: "fan31_bmi",
    ancestry,
    traitLabel: "BMI",
    category: "Anthropometry",
    numPeaks: hasAssociation ? 2 : 0,
    secondaryNumPeaks: hasAssociation ? 3 : 0,
    gcLambdaAtHundredth: null,
    lambdaGC: 1,
    numVariantsTested: 1_000_000,
    best: hasAssociation
      ? { variantId: "1:100:A:C", chrom: "1", pos: 100, ref: "A", alt: "C", rsids: [], nearestGenes: [], pval: 1e-8 }
      : null,
    bestEffect: null,
  };
}

describe("pickAncestry", () => {
  it("shows the requested stratum when it has an association, wherever it sits in the data", () => {
    const series = [row("all-mega"), row("bangladesh"), row("pakistan")];
    expect(pickAncestry(series, "pakistan")).toEqual({ selected: "pakistan", unhonoured: null });
  });

  it("opens on the first analysed stratum when nothing was requested", () => {
    expect(pickAncestry([row("bangladesh"), row("pakistan")], null)).toEqual({ selected: "bangladesh", unhonoured: null });
  });

  it("opens on the first stratum that has an association when the first one came back empty (no request, so nothing to report)", () => {
    const series = [row("all-mega", false), row("bangladesh"), row("pakistan")];
    expect(pickAncestry(series, null)).toEqual({ selected: "bangladesh", unhonoured: null });
  });

  it("falls back, and says 'missing', when the requested stratum was never analysed", () => {
    const series = [row("all-mega"), row("bangladesh")];
    expect(pickAncestry(series, "srilanka")).toEqual({
      selected: "all-mega",
      unhonoured: { requested: "srilanka", reason: "missing" },
    });
  });

  it("falls back, and says 'no_association', when the requested stratum was analysed but returned nothing", () => {
    const series = [row("all-mega"), row("bangladesh", false), row("pakistan")];
    expect(pickAncestry(series, "bangladesh")).toEqual({
      selected: "all-mega",
      unhonoured: { requested: "bangladesh", reason: "no_association" },
    });
  });

  it("falls back to the first stratum WITH an association, skipping empty ones before it", () => {
    const series = [row("all-mega", false), row("bangladesh", false), row("pakistan")];
    expect(pickAncestry(series, "bangladesh")).toEqual({
      selected: "pakistan",
      unhonoured: { requested: "bangladesh", reason: "no_association" },
    });
  });

  it("falls back in the data's own order, not the order of the ANCESTRIES list", () => {
    const series = [row("pakistan"), row("bangladesh")];
    expect(ANCESTRIES.indexOf("bangladesh")).toBeLessThan(ANCESTRIES.indexOf("pakistan"));
    expect(pickAncestry(series, "srilanka").selected).toBe("pakistan");
  });

  it("uses the first analysed stratum when none has an association", () => {
    const series = [row("all-mega", false), row("bangladesh", false)];
    expect(pickAncestry(series, "srilanka")).toEqual({
      selected: "all-mega",
      unhonoured: { requested: "srilanka", reason: "missing" },
    });
    expect(pickAncestry(series, null)).toEqual({ selected: "all-mega", unhonoured: null });
  });

  it("never reports a request as unhonoured when the requested stratum is the one shown", () => {
    // Every analysed stratum is empty and the requested one is the first of them: it IS what is shown.
    const series = [row("bangladesh", false), row("pakistan", false)];
    expect(pickAncestry(series, "bangladesh")).toEqual({ selected: "bangladesh", unhonoured: null });
    // Never "Bangladesh ... Showing Bangladesh instead", whatever the data.
    for (const requested of ANCESTRIES) {
      for (const hasAssociation of [true, false]) {
        const { selected, unhonoured } = pickAncestry([row("bangladesh", hasAssociation), row("pakistan", false)], requested);
        if (unhonoured) expect(unhonoured.requested).not.toBe(selected);
      }
    }
  });

  it("works for a phenotype analysed in one stratum only", () => {
    expect(pickAncestry([row("srilanka")], "srilanka")).toEqual({ selected: "srilanka", unhonoured: null });
    expect(pickAncestry([row("srilanka")], "all-mega")).toEqual({
      selected: "srilanka",
      unhonoured: { requested: "all-mega", reason: "missing" },
    });
  });

  it("refuses an empty series rather than inventing a stratum", () => {
    expect(() => pickAncestry([], null)).toThrow(RangeError);
  });
});

describe("unhonouredNotice", () => {
  it("keeps the wording for a stratum that was never analysed", () => {
    expect(unhonouredNotice({ requested: "pakistan", reason: "missing" }, "all-mega", SAMPLE_LOOKUP)).toBe(
      "No Pakistan result exists for this phenotype in this release. Showing All-mega instead.",
    );
  });

  it("says the stratum was analysed when it returned no association, and does not claim it does not exist", () => {
    const notice = unhonouredNotice({ requested: "bangladesh", reason: "no_association" }, "pakistan", SAMPLE_LOOKUP);
    expect(notice).toBe("Bangladesh was analyzed for this phenotype but returned no association. Showing Pakistan instead.");
    expect(notice).not.toMatch(/exists/);
  });

  it("uses the display names, not the URL slugs", () => {
    expect(unhonouredNotice({ requested: "srilanka", reason: "missing" }, "all-mega", SAMPLE_LOOKUP)).toContain("No Sri Lanka result");
    expect(unhonouredNotice({ requested: "bangladesh", reason: "no_association" }, "srilanka", SAMPLE_LOOKUP)).toContain("Showing Sri Lanka instead");
  });
});

describe("buildStrata", () => {
  it("makes one cell per ancestry in the data's own order, whichever strata were analysed", () => {
    const strata = buildStrata([row("pakistan")], () => null, SAMPLE_LOOKUP);
    expect(strata.map((stratum) => stratum.ancestry)).toEqual([...ANCESTRIES]);
    expect(strata.map((stratum) => stratum.status)).toEqual(["missing", "missing", "ok", "missing"]);
  });

  it("tells a stratum with no association from one that was never run", () => {
    const strata = buildStrata([row("all-mega"), row("bangladesh", false)], () => null, SAMPLE_LOOKUP);
    expect(strata.find((stratum) => stratum.ancestry === "bangladesh")?.status).toBe("null");
    expect(strata.find((stratum) => stratum.ancestry === "pakistan")?.status).toBe("missing");
  });

  it("takes each lead from the supplied list, and falls back to the summary's best only when that list is empty", () => {
    const head = locus({ id: "2:200:G:T", p: 1e-9 });
    const strata = buildStrata([row("all-mega"), row("bangladesh")], (ancestry) => (ancestry === "all-mega" ? head : null), SAMPLE_LOOKUP);
    expect(strata[0].lead).toBe(head);
    expect(strata[1].lead?.id).toBe("1:100:A:C");
  });

  it("preserves participant counts separately from tested variants, including zero", () => {
    const strata = buildStrata([{ ...row("bangladesh"), numSamples: 4321, numCases: 0, numControls: 4321 }], () => null, SAMPLE_LOOKUP);
    expect(strata[1]).toMatchObject({ tested: 1_000_000, numSamples: 4321, numCases: 0, numControls: 4321 });
  });
});

describe("buildStrata for another release", () => {
  it("follows that release's strata, order, labels, colours and pooled flag, and none of the sample's", () => {
    const strata = buildStrata([row("malay")], () => null, SECOND_RELEASE_LOOKUP);
    expect(strata.map((stratum) => stratum.ancestry)).toEqual(["chinese", "malay", "indian", "trans"]);
    expect(strata.map((stratum) => stratum.label)).toEqual(["Chinese", "Malay", "Indian", "Trans-ethnic"]);
    expect(strata.map((stratum) => stratum.color)).toEqual(SECOND_RELEASE_LOOKUP.list.map((entry) => entry.color));
    expect(strata.map((stratum) => stratum.pooled)).toEqual([false, false, false, true]);
    expect(strata.map((stratum) => stratum.status)).toEqual(["missing", "ok", "missing", "missing"]);
  });

  it("names a stratum it was not asked for by that release's label", () => {
    expect(unhonouredNotice({ requested: "trans", reason: "missing" }, "malay", SECOND_RELEASE_LOOKUP)).toBe(
      "No Trans-ethnic result exists for this phenotype in this release. Showing Malay instead.",
    );
  });
});
