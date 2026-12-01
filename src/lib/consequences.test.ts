import { describe, expect, it } from "vitest";
import { consequenceAnnotation, consequenceMatchesCategory, normalizeConsequenceCategory } from "./consequences";

describe("VEP consequence categories", () => {
  it.each([
    "transcript_ablation", "frameshift_variant", "stop_gained", "stop_lost",
    "start_lost", "splice_acceptor_variant", "splice_donor_variant", "transcript_amplification",
  ])("includes %s in both LOF and Non-synonymous", (term) => {
    expect(consequenceMatchesCategory(term, "lof")).toBe(true);
    expect(consequenceMatchesCategory(term, "nonsyn")).toBe(true);
  });

  it.each(["missense_variant", "inframe_insertion", "inframe_deletion", "protein_altering_variant"])(
    "includes %s only in Non-synonymous", (term) => {
      expect(consequenceMatchesCategory(term, "lof")).toBe(false);
      expect(consequenceMatchesCategory(term, "nonsyn")).toBe(true);
    },
  );

  it.each([null, undefined, "", " ", ".", "NA", "synonymous_variant", "intron_variant", "unknown_term"])(
    "retains %s only under All", (term) => {
      expect(consequenceMatchesCategory(term, "all")).toBe(true);
      expect(consequenceMatchesCategory(term, "lof")).toBe(false);
      expect(consequenceMatchesCategory(term, "nonsyn")).toBe(false);
    },
  );

  it("normalizes missing annotations and invalid page selections", () => {
    expect(consequenceAnnotation("  stop_gained  ")).toBe("stop_gained");
    expect(consequenceAnnotation(" NA ")).toBeNull();
    expect(consequenceAnnotation("na")).toBeNull();
    expect(consequenceAnnotation("Na")).toBeNull();
    expect(normalizeConsequenceCategory("missense")).toBe("all");
    expect(normalizeConsequenceCategory(undefined)).toBe("all");
  });

  it("matches &-joined compound VEP consequence terms", () => {
    expect(consequenceMatchesCategory("missense_variant&splice_region_variant", "nonsyn")).toBe(true);
    expect(consequenceMatchesCategory("missense_variant&splice_region_variant", "lof")).toBe(false);
    expect(consequenceMatchesCategory("frameshift_variant&NMD_transcript_variant", "lof")).toBe(true);
    expect(consequenceMatchesCategory("frameshift_variant&NMD_transcript_variant", "nonsyn")).toBe(true);
    expect(consequenceMatchesCategory("intron_variant&non_coding_transcript_variant", "nonsyn")).toBe(false);
    expect(consequenceMatchesCategory("intron_variant&non_coding_transcript_variant", "all")).toBe(true);
  });
});
