import { describe, expect, it } from "vitest";
import { howToReadNotes } from "@/features/phenotype-page/reading-notes";
import { createAncestryLookup } from "@/lib/ancestry";
import { SAMPLE_LOOKUP, SECOND_RELEASE_LOOKUP } from "@/lib/ancestry-fixtures";

const body = (notes: ReturnType<typeof howToReadNotes>, heading: string) => notes.find((note) => note.heading === heading)!.body;

describe("the reading notes that name a pooled stratum", () => {
  it("describe supplied counts and name the sample release's pooled stratum", () => {
    const notes = howToReadNotes(SAMPLE_LOOKUP);
    expect(body(notes, "Strata differ in size")).toBe(
      "Sample sizes and case/control counts are shown when supplied. A weaker result in a smaller stratum may reflect power rather than biology, and All-mega pools the other three, so it is not an independent group.",
    );
    expect(body(notes, "Inflation (λGC)")).toBe(
      "λ is the median-quantile value over the variants served. The supplied p-values carry only two or three significant figures, so it takes just a few repeated values across the release: read it as near 1 or not near 1. For All-mega it may be ~1 by construction if the upstream analysis already corrected for inflation.",
    );
  });

  it("name another release's pooled stratum", () => {
    const notes = howToReadNotes(SECOND_RELEASE_LOOKUP);
    expect(body(notes, "Strata differ in size")).toContain("and Trans-ethnic pools the other three, so it is not an independent group.");
    expect(body(notes, "Inflation (λGC)")).toContain("For Trans-ethnic it may be ~1 by construction");
  });

  it("say nothing of pooling when the release has no pooled stratum", () => {
    const none = createAncestryLookup(SECOND_RELEASE_LOOKUP.list.map((entry) => ({ ...entry, pooled: false })));
    const notes = howToReadNotes(none);
    expect(body(notes, "Strata differ in size")).toBe("Sample sizes and case/control counts are shown when supplied. A weaker result in a smaller stratum may reflect power rather than biology.");
    expect(body(notes, "Inflation (λGC)")).not.toMatch(/by construction/);
    expect(body(notes, "Inflation (λGC)")).toMatch(/near 1 or not near 1\.$/);
  });

  it("are the same six notes, in the same order, whatever the release", () => {
    expect(howToReadNotes(SAMPLE_LOOKUP).map((note) => note.heading)).toEqual([
      "Genome-wide vs candidate", "One row per locus", "Strata differ in size", "Missing is not null", "Inflation (λGC)", "Interpretation",
    ]);
    expect(howToReadNotes(SECOND_RELEASE_LOOKUP).map((note) => note.heading)).toEqual(howToReadNotes(SAMPLE_LOOKUP).map((note) => note.heading));
  });
});
