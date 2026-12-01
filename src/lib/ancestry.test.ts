import { describe, expect, it } from "vitest";

import {
  buildAncestryRegistry,
  createAncestryLookup,
  EMPTY_ANCESTRY_LOOKUP,
  FALLBACK_ANCESTRY_PALETTE,
  isAncestrySlug,
  joinNames,
  labelFromSlug,
  lambdaCaveat,
  MAX_ANCESTRY_ID_LENGTH,
  numberWord,
  pooledNotIndependentSentence,
  pooledTitle,
  slugifyAncestry,
  UNKNOWN_ANCESTRY_COLOR,
} from "@/lib/ancestry";
import { SAMPLE_ANCESTRIES, SAMPLE_LOOKUP, SECOND_RELEASE_LOOKUP } from "@/lib/ancestry-fixtures";

describe("slugifyAncestry", () => {
  it("keeps the slugs the sample release has always had, so existing ?ancestry= links work", () => {
    expect(["All-mega", "Bangladesh", "Pakistan", "Srilanka"].map(slugifyAncestry)).toEqual([
      "all-mega",
      "bangladesh",
      "pakistan",
      "srilanka",
    ]);
  });

  it("turns anything that is not a letter or a digit into a single hyphen, and trims them", () => {
    expect(slugifyAncestry("  Sri_Lanka ")).toBe("sri-lanka");
    expect(slugifyAncestry("East Asian (EAS)")).toBe("east-asian-eas");
    expect(slugifyAncestry("--Trans--")).toBe("trans");
  });

  it("has no slug for a name with nothing usable in it", () => {
    expect(slugifyAncestry("")).toBeNull();
    expect(slugifyAncestry("   ")).toBeNull();
    expect(slugifyAncestry("***")).toBeNull();
    expect(slugifyAncestry(undefined)).toBeNull();
    expect(slugifyAncestry(42)).toBeNull();
  });

  it("recognises an id by being its own slug", () => {
    expect(isAncestrySlug("srilanka")).toBe(true);
    expect(isAncestrySlug("Srilanka")).toBe(false);
    expect(isAncestrySlug("")).toBe(false);
    expect(isAncestrySlug("a b")).toBe(false);
  });

  it("bounds the slug identity at the request parser's shared maximum", () => {
    const longest = "a".repeat(MAX_ANCESTRY_ID_LENGTH);
    expect(slugifyAncestry(longest)).toBe(longest);
    expect(slugifyAncestry(`${longest}a`)).toBeNull();
    expect(isAncestrySlug(`${longest}a`)).toBe(false);
    expect(buildAncestryRegistry([longest], null).ancestries[0].id).toBe(longest);
    expect(() => buildAncestryRegistry([`${longest}a`], null)).toThrow(/not a usable ancestry name/);
  });
});

describe("buildAncestryRegistry", () => {
  it("with nothing declared, takes the strata from the data: the data's spelling as the label, a palette colour, never pooled", () => {
    const { ancestries, undeclared, unused } = buildAncestryRegistry(["Malay", "Chinese", "Malay", "Indian"], null);
    expect(ancestries).toEqual([
      { id: "chinese", label: "Chinese", color: FALLBACK_ANCESTRY_PALETTE[0], pooled: false },
      { id: "indian", label: "Indian", color: FALLBACK_ANCESTRY_PALETTE[1], pooled: false },
      { id: "malay", label: "Malay", color: FALLBACK_ANCESTRY_PALETTE[2], pooled: false },
    ]);
    // Without a file there is nothing to be undeclared against.
    expect(undeclared).toEqual([]);
    expect(unused).toEqual([]);
  });

  it("orders the undeclared by id, so the file order of the data cannot change a tie-break", () => {
    const one = buildAncestryRegistry(["Pakistan", "Bangladesh", "Srilanka"], null).ancestries.map((a) => a.id);
    const other = buildAncestryRegistry(["Srilanka", "Pakistan", "Bangladesh"], null).ancestries.map((a) => a.id);
    expect(one).toEqual(["bangladesh", "pakistan", "srilanka"]);
    expect(other).toEqual(one);
  });

  it("follows the declared order, label, colour and pooled flag", () => {
    const { ancestries } = buildAncestryRegistry(["Bangladesh", "Srilanka", "Pakistan", "All-mega"], [
      { id: "All-mega", pooled: true, color: "#9467bd" },
      { id: "Bangladesh", color: "#2D5DA1" },
      { id: "Pakistan", color: "#e07b39" },
      { id: "Srilanka", label: "Sri Lanka", color: "#2ca02c" },
    ]);
    expect(ancestries).toEqual([...SAMPLE_ANCESTRIES]);
  });

  it("matches a declaration by slug, whatever spelling it uses", () => {
    const { ancestries } = buildAncestryRegistry(["Srilanka"], [{ id: "sri_lanka_is_not_it" }, { id: "SRILANKA", label: "Sri Lanka" }]);
    expect(ancestries).toEqual([{ id: "srilanka", label: "Sri Lanka", color: FALLBACK_ANCESTRY_PALETTE[0], pooled: false }]);
  });

  it("lists the declared strata first and the undeclared after them, and reports both kinds of mismatch", () => {
    const { ancestries, undeclared, unused } = buildAncestryRegistry(["Zeta", "Alpha", "Beta"], [
      { id: "Beta", label: "B" },
      { id: "Gone", label: "Not in the data" },
    ]);
    expect(ancestries.map((a) => a.id)).toEqual(["beta", "alpha", "zeta"]);
    expect(undeclared).toEqual(["alpha", "zeta"]);
    expect(unused).toEqual(["gone"]);
  });

  it("never offers a stratum the data lacks, however the declarations read", () => {
    const { ancestries } = buildAncestryRegistry(["Chinese"], [{ id: "Malay" }, { id: "Chinese" }]);
    expect(ancestries.map((a) => a.id)).toEqual(["chinese"]);
  });

  it("does not hand out as a fallback a colour somebody chose", () => {
    const { ancestries } = buildAncestryRegistry(["A", "B"], [{ id: "A", color: FALLBACK_ANCESTRY_PALETTE[0].toUpperCase() }]);
    expect(ancestries.map((a) => a.color)).toEqual([FALLBACK_ANCESTRY_PALETTE[0], FALLBACK_ANCESTRY_PALETTE[1]]);
  });

  it("repeats the palette rather than failing when there are more strata than colours", () => {
    const names = Array.from({ length: FALLBACK_ANCESTRY_PALETTE.length + 2 }, (_, i) => `s${String(i).padStart(2, "0")}`);
    const { ancestries } = buildAncestryRegistry(names, null);
    expect(ancestries).toHaveLength(names.length);
    expect(ancestries[FALLBACK_ANCESTRY_PALETTE.length].color).toBe(ancestries[0].color);
  });

  it("has a palette of distinct colours that are all valid #rrggbb", () => {
    expect(new Set(FALLBACK_ANCESTRY_PALETTE).size).toBe(FALLBACK_ANCESTRY_PALETTE.length);
    for (const color of FALLBACK_ANCESTRY_PALETTE) expect(color).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("refuses a name with nothing usable in it, and an id declared twice", () => {
    expect(() => buildAncestryRegistry(["***"], null)).toThrow(/not a usable ancestry name/);
    expect(() => buildAncestryRegistry(["A"], [{ id: "!!" }])).toThrow(/not a usable ancestry name/);
    expect(() => buildAncestryRegistry(["Srilanka"], [{ id: "Srilanka" }, { id: "sri-lanka-no", label: "x" }, { id: "SRILANKA" }]))
      .toThrow(/declared twice/);
  });

  it("is empty for an empty release", () => {
    expect(buildAncestryRegistry([], null).ancestries).toEqual([]);
  });
});

describe("createAncestryLookup", () => {
  it("answers by id and by position", () => {
    expect(SAMPLE_LOOKUP.ids).toEqual(["all-mega", "bangladesh", "pakistan", "srilanka"]);
    expect(SAMPLE_LOOKUP.label("srilanka")).toBe("Sri Lanka");
    expect(SAMPLE_LOOKUP.color("pakistan")).toBe("#e07b39");
    expect(SAMPLE_LOOKUP.isPooled("all-mega")).toBe(true);
    expect(SAMPLE_LOOKUP.isPooled("pakistan")).toBe(false);
    expect(SAMPLE_LOOKUP.indexOf("pakistan")).toBe(2);
    expect(SAMPLE_LOOKUP.indexOf("nope")).toBe(-1);
    expect(SAMPLE_LOOKUP.has("bangladesh")).toBe(true);
    expect(SAMPLE_LOOKUP.has("Bangladesh")).toBe(false);
    expect(SAMPLE_LOOKUP.cohorts.map((a) => a.id)).toEqual(["bangladesh", "pakistan", "srilanka"]);
    expect(SAMPLE_LOOKUP.pooled.map((a) => a.id)).toEqual(["all-mega"]);
  });

  it("gives an id it does not know a readable placeholder rather than undefined", () => {
    expect(SAMPLE_LOOKUP.info("nepal")).toEqual({ id: "nepal", label: "Nepal", color: UNKNOWN_ANCESTRY_COLOR, pooled: false });
    expect(EMPTY_ANCESTRY_LOOKUP.label("all-mega")).toBe("All-mega");
    expect(EMPTY_ANCESTRY_LOOKUP.list).toEqual([]);
  });

  it("is built once per list", () => {
    expect(createAncestryLookup(SAMPLE_ANCESTRIES)).toBe(createAncestryLookup(SAMPLE_ANCESTRIES));
  });
});

describe("labelFromSlug", () => {
  it("capitalises the first letter only", () => {
    expect(labelFromSlug("all-mega")).toBe("All-mega");
    expect(labelFromSlug("")).toBe("");
  });
});

describe("the sentences that used to count the sample's strata", () => {
  // These are the exact strings the code carried when the list was hard-coded.
  it("read the same for the sample release", () => {
    expect(lambdaCaveat(SAMPLE_LOOKUP, "all-mega")).toBe(
      "All-mega pools the three populations. If the upstream analysis already corrected for " +
        "genomic inflation, this value is ~1 by construction rather than by evidence.",
    );
    expect(pooledTitle(SAMPLE_LOOKUP)).toBe("Pools Bangladesh, Pakistan and Sri Lanka");
    expect(pooledNotIndependentSentence(SAMPLE_LOOKUP)).toBe(
      "All-mega pools the other three, so it is not an independent replication.",
    );
  });

  it("follow a different release instead of the sample", () => {
    expect(lambdaCaveat(SECOND_RELEASE_LOOKUP, "trans")).toMatch(/^Trans-ethnic pools the three populations\./);
    expect(pooledTitle(SECOND_RELEASE_LOOKUP)).toBe("Pools Chinese, Malay and Indian");
    expect(pooledNotIndependentSentence(SECOND_RELEASE_LOOKUP)).toBe(
      "Trans-ethnic pools the other three, so it is not an independent replication.",
    );
  });

  it("count the strata they are given", () => {
    const two = createAncestryLookup(buildAncestryRegistry(["A", "B", "Both"], [
      { id: "Both", pooled: true },
    ]).ancestries);
    expect(pooledNotIndependentSentence(two)).toBe("Both pools the other two, so it is not an independent replication.");
  });

  it("say nothing about pooling when there is no pooled stratum", () => {
    const none = createAncestryLookup(buildAncestryRegistry(["A", "B"], null).ancestries);
    expect(pooledNotIndependentSentence(none)).toBe("");
  });

  it("keep their grammar for one population, and for several pooled strata", () => {
    const single = createAncestryLookup(buildAncestryRegistry(["Only", "All"], [{ id: "All", pooled: true }]).ancestries);
    expect(lambdaCaveat(single, "all")).toMatch(/^All pools the one population\./);
    const several = createAncestryLookup(buildAncestryRegistry(["A", "P", "Q"], [
      { id: "P", pooled: true },
      { id: "Q", pooled: true },
    ]).ancestries);
    expect(pooledNotIndependentSentence(several)).toBe("P and Q each pool the other populations, so none of them is an independent replication.");
  });
});

describe("the word helpers", () => {
  it("spell small numbers and fall back to digits", () => {
    expect([0, 1, 3, 10, 11].map(numberWord)).toEqual(["zero", "one", "three", "ten", "11"]);
  });

  it("returns a clean pooledTitle, lambdaCaveat and empty pooledNotIndependentSentence when there are zero independent cohorts", () => {
    expect(pooledTitle(EMPTY_ANCESTRY_LOOKUP)).toBe("Pooled stratum");
    const pooledOnly = createAncestryLookup(buildAncestryRegistry(["All"], [{ id: "All", pooled: true }]).ancestries);
    expect(pooledTitle(pooledOnly)).toBe("Pooled stratum");
    expect(lambdaCaveat(pooledOnly, "all")).toMatch(/^All pools overlapping strata\./);
    expect(pooledNotIndependentSentence(pooledOnly)).toBe("");
  });

  it("join names the way the page reads them", () => {
    expect(joinNames([])).toBe("");
    expect(joinNames(["A"])).toBe("A");
    expect(joinNames(["A", "B"])).toBe("A and B");
    expect(joinNames(["A", "B", "C"])).toBe("A, B and C");
  });
});
