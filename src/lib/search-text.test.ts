import { describe, expect, it, vi } from "vitest";

import { queryTokens, traitHaystack, wordMatcher } from "./search-text";

/** The matcher over plain strings, which is all most cases need. */
const matches = (haystack: string, words: string) => wordMatcher(words, (text: string) => text)(haystack);

describe("wordMatcher", () => {
  const haystack = "Body Height fan8_height_value Anthropometry";

  it("needs every word, wherever it sits and in whatever order", () => {
    expect(matches(haystack, "anthropometry height")).toBe(true);
    expect(matches(haystack, "height anthropometry")).toBe(true);
    expect(matches(haystack, "anthropometry weight")).toBe(false);
  });

  it("ignores case on both sides", () => {
    expect(matches(haystack, "ANTHROPOMETRY")).toBe(true);
    expect(matches("HbA1c dlab27_hba1c_percent", "hba1C")).toBe(true);
  });

  it("is a superset of the old single-substring rule", () => {
    // Whatever the whole query matched as one run, its words match too.
    for (const query of ["body hei", "height_value", "fan8_height", "Body Height fan8_height_value"]) {
      expect(haystack.toLowerCase().includes(query.toLowerCase())).toBe(true);
      expect(matches(haystack, query)).toBe(true);
    }
  });

  it("treats no words as no constraint", () => {
    expect(matches(haystack, "")).toBe(true);
    expect(matches(haystack, "   \t ")).toBe(true);
  });

  it("never reads an item's text when there are no words", () => {
    const textOf = vi.fn((text: string) => text);
    expect(wordMatcher("  ", textOf)("anything")).toBe(true);
    expect(textOf).not.toHaveBeenCalled();
  });

  it("is not thrown by repeated or surrounding whitespace", () => {
    expect(matches(haystack, "  body    height  ")).toBe(true);
  });

  it("matches inside a word, not only at its start", () => {
    // The phenotype list has always matched `q` anywhere (`fan31` finds `B_fan31_bmi`).
    expect(matches("B_fan31_bmi", "an31")).toBe(true);
  });

  it("reads the text of whatever it is given", () => {
    const test = wordMatcher("height", (row: { name: string }) => row.name);
    expect(test({ name: "Body Height" })).toBe(true);
    expect(test({ name: "Body Weight" })).toBe(false);
  });
});

describe("queryTokens", () => {
  it("splits a query into lower-case words", () => {
    expect(queryTokens("  Body  MASS ")).toEqual(["body", "mass"]);
    expect(queryTokens("   ")).toEqual([]);
  });
});

describe("traitHaystack", () => {
  const height = { traitLabel: "Body Height", trait: "fan8_height_value", category: "Anthropometry" };

  it("is what a phenotype is matched on: its name, its id and its domain", () => {
    for (const words of ["body height", "fan8_height", "anthropometry", "anthropometry height fan8"]) {
      expect(wordMatcher(words, traitHaystack)(height), words).toBe(true);
    }
    expect(wordMatcher("weight", traitHaystack)(height)).toBe(false);
  });

  it("has nothing to match for a phenotype with no domain", () => {
    expect(wordMatcher("null", traitHaystack)({ ...height, category: null })).toBe(false);
    expect(wordMatcher("height", traitHaystack)({ ...height, category: null })).toBe(true);
  });
});
