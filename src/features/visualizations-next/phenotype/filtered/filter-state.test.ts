import { describe, expect, it } from "vitest";
import { parsePhenotypeExportRequest } from "@/features/visualizations-next/export/contracts";
import { buildAfFilterPresetHref, readAfFilterState } from "./filter-state";
import {
  afFilterPresetById,
  afFilterPresetForBounds,
  afFilterPresetForClass,
  normalizeAfFilterPreset,
  parseAfFilterPreset,
  variantMatchesAfFilterPreset,
} from "@/lib/association-filters/presets";
import { FULL_AF_RANGE } from "@/lib/association-filters/frequency";

const snv = { ref: "A", alt: "C", af: 0.002 };

describe("custom AF ranges", () => {
  it("combines consequences with exact AF and variant class and carries them through navigation", () => {
    const annotated = { ...snv, consequence: "missense_variant" };
    expect(variantMatchesAfFilterPreset(annotated, "snv:custom:0.002:0.03", "nonsyn")).toBe(true);
    expect(variantMatchesAfFilterPreset(annotated, "snv:custom:0.002:0.03", "lof")).toBe(false);
    expect(variantMatchesAfFilterPreset(annotated, "indel:custom:0.002:0.03", "nonsyn")).toBe(false);
    const current = new URLSearchParams("ancestry=bangladesh&plot=manhattan&csq=nonsyn&focus=1:100:A:C");
    const href = buildAfFilterPresetHref("/pheno/test", current, "snv:custom:0.002:0.03", annotated);
    expect(new URL(href, "http://localhost").searchParams.get("csq")).toBe("nonsyn");
    const excluded = new URL(buildAfFilterPresetHref("/pheno/test", current, "snv:custom:0.002:0.03", annotated, "lof"), "http://localhost");
    expect(excluded.searchParams.get("ancestry")).toBe("bangladesh");
    expect(excluded.searchParams.get("plot")).toBe("manhattan");
    expect(excluded.searchParams.has("focus")).toBe(false);
    const reset = new URL(buildAfFilterPresetHref("/pheno/test", current, "snv:custom:0.002:0.03", annotated, "all"), "http://localhost");
    expect(reset.searchParams.has("csq")).toBe(false);
    expect(reset.searchParams.get("focus")).toBe("1:100:A:C");
  });

  it("validates consequence export requests without changing existing URLs", () => {
    const url = new URL("http://localhost/api/visualizations/phenotype/export?family=filtered-manhattan&format=csv&scope=displayed_subset&release=test&trait=HbA1c&ancestry=bangladesh&afFilterPreset=all:all");
    expect(parsePhenotypeExportRequest(url)).toMatchObject({ ok: true, value: { consequenceCategory: "all" } });
    url.searchParams.set("csq", "lof");
    expect(parsePhenotypeExportRequest(url)).toMatchObject({ ok: true, value: { consequenceCategory: "lof" } });
    url.searchParams.set("csq", "invalid");
    expect(parsePhenotypeExportRequest(url).ok).toBe(false);
    url.searchParams.set("csq", "nonsyn");
    url.searchParams.append("csq", "lof");
    expect(parsePhenotypeExportRequest(url).ok).toBe(false);
  });
  it("restores exact bounds from URLs and canonicalizes numeric spelling", () => {
    expect(normalizeAfFilterPreset("snv:custom:0.00200:3e-2")).toBe("snv:custom:0.002:0.03");
    expect(afFilterPresetById("snv:custom:0.002:0.03")).toMatchObject({
      variantClass: "snv", afBand: "custom", afMin: 0.002, afMax: 0.03,
      includeMax: false, afLabel: "0.002 ≤ AF < 0.03",
    });
    expect(normalizeAfFilterPreset("all:custom:1e-9:0.0002")).toBe("all:custom:1e-9:0.0002");
  });

  it.each([
    "all:custom:-0.01:0.1", "all:custom:0:1.1", "all:custom:0.02:0.01",
    "all:custom:0.01:0.01", "all:custom:NaN:0.5", "all:custom:0:Infinity",
    "all:custom::0.5", "all:custom:0.01:", "all:custom:0x0:0.5",
    "other:custom:0:0.5", "all:custom:0:0.5:extra",
  ])("rejects invalid bounds: %s", (value) => {
    expect(parseAfFilterPreset(value)).toBeNull();
    expect(normalizeAfFilterPreset(value)).toBe("all:all");
  });

  it("reuses a fixed preset when entered bounds match it exactly", () => {
    expect(afFilterPresetForBounds("snv", { min: 0.005, max: 0.01 })).toBe("snv:0.005-0.01");
    expect(afFilterPresetForBounds("all", { min: 0.002, max: 0.03 })).toBe("all:custom:0.002:0.03");
    expect(() => afFilterPresetForBounds("all", { min: 0.1, max: 0.05 })).toThrow();
  });

  it("includes the lower bound and excludes the upper bound except 1", () => {
    const preset = "all:custom:0.002:0.03";
    expect(variantMatchesAfFilterPreset(snv, preset)).toBe(true);
    expect(variantMatchesAfFilterPreset({ ...snv, af: 0.0019999 }, preset)).toBe(false);
    expect(variantMatchesAfFilterPreset({ ...snv, af: 0.0299999 }, preset)).toBe(true);
    expect(variantMatchesAfFilterPreset({ ...snv, af: 0.03 }, preset)).toBe(false);
    expect(variantMatchesAfFilterPreset({ ...snv, af: 1 }, "all:custom:0.002:1")).toBe(true);
    expect(variantMatchesAfFilterPreset({ ...snv, af: Number.NaN }, preset)).toBe(false);
  });

  it("keeps numeric 0-0.5 distinct from All, which includes missing AF", () => {
    const preset = afFilterPresetForBounds("all", { min: 0, max: 0.5 });
    expect(preset).toBe("all:custom:0:0.5");
    expect(variantMatchesAfFilterPreset({ ...snv, af: null }, preset)).toBe(false);
    expect(variantMatchesAfFilterPreset({ ...snv, af: null }, "all:all")).toBe(true);
  });

  it("reads typed bounds as a preset: the full range is All, a fixed band keeps its id, anything else is custom", () => {
    expect(FULL_AF_RANGE).toEqual({ min: 0, max: 1 });
    // The full 0-1 range canonicalizes to All, including missing AF.
    expect(afFilterPresetForBounds("all", FULL_AF_RANGE)).toBe("all:all");
    expect(afFilterPresetForBounds("snv", { min: 0, max: 1 })).toBe("snv:all");
    expect(afFilterPresetForBounds("indel", { min: 0.05, max: 1 })).toBe("indel:0.05-1");
    expect(afFilterPresetForBounds("all", { min: 0.02, max: 0.5 })).toBe("all:custom:0.02:0.5");
    expect(afFilterPresetForBounds("all", { min: 0, max: 0.4 })).toBe("all:custom:0:0.4");
    // A numeric 0-0.5 selection remains narrower than the full range.
    expect(afFilterPresetForBounds("all", { min: 0, max: 0.5 })).toBe("all:custom:0:0.5");
    expect(() => afFilterPresetForBounds("all", { min: 0.3, max: 0.1 })).toThrow();
  });

  it("preserves exact bounds when switching variant class and checks both filters", () => {
    expect(afFilterPresetForClass("all:custom:0.002:0.03", "indel")).toBe("indel:custom:0.002:0.03");
    expect(variantMatchesAfFilterPreset(snv, "snv:custom:0.002:0.03")).toBe(true);
    expect(variantMatchesAfFilterPreset({ ...snv, alt: "AC" }, "snv:custom:0.002:0.03")).toBe(false);
    expect(variantMatchesAfFilterPreset({ ...snv, alt: "AC" }, "indel:custom:0.002:0.03")).toBe(true);
  });

  it("preserves ancestry and plot, and clears only an excluded focused variant", () => {
    const current = new URLSearchParams("ancestry=bangladesh&plot=manhattan&focus=1:100:A:C");
    const href = buildAfFilterPresetHref("/pheno/HbA1c", current, "snv:custom:0.002:0.03", snv);
    const search = new URL(href, "http://localhost").searchParams;
    expect(search.get("ancestry")).toBe("bangladesh");
    expect(search.get("plot")).toBe("manhattan");
    expect(search.get("afFilterPreset")).toBe("snv:custom:0.002:0.03");
    expect(search.get("focus")).toBe("1:100:A:C");
    const excluded = buildAfFilterPresetHref("/pheno/HbA1c", current, "snv:custom:0.01:0.03", snv);
    expect(new URL(excluded, "http://localhost").searchParams.has("focus")).toBe(false);
  });

  it("accepts validated custom bounds for exports and rejects invalid ones", () => {
    const url = new URL("http://localhost/api/visualizations/phenotype/export?family=filtered-manhattan&format=csv&scope=displayed_subset&release=test&trait=HbA1c&ancestry=bangladesh");
    url.searchParams.set("afFilterPreset", "all:custom:0.00200:0.0300");
    expect(parsePhenotypeExportRequest(url)).toMatchObject({ ok: true, value: { filterPreset: "all:custom:0.002:0.03" } });
    url.searchParams.set("afFilterPreset", "all:custom:0.02:0.01");
    expect(parsePhenotypeExportRequest(url).ok).toBe(false);
  });
});

describe("consequence filter URL state", () => {
  const annotated = { ...snv, consequence: "stop_gained" };
  const current = new URLSearchParams("ancestry=bangladesh&plot=manhattan&csq=lof&focus=1:100:A:C");

  it("preserves consequence when changing AF or variant class", () => {
    const href = buildAfFilterPresetHref("/pheno/HbA1c", current, "snv:custom:0.001:0.03", annotated);
    const search = new URL(href, "http://localhost").searchParams;
    expect(search.get("csq")).toBe("lof");
    expect(search.get("ancestry")).toBe("bangladesh");
    expect(search.get("plot")).toBe("manhattan");
    expect(search.get("focus")).toBe("1:100:A:C");
  });

  it("clears a focused variant excluded by the consequence category", () => {
    const missense = { ...snv, consequence: "missense_variant" };
    const included = buildAfFilterPresetHref("/pheno/HbA1c", current, "all:all", missense, "nonsyn");
    expect(new URL(included, "http://localhost").searchParams.get("focus")).toBe("1:100:A:C");
    const excluded = buildAfFilterPresetHref("/pheno/HbA1c", current, "all:all", missense, "lof");
    expect(new URL(excluded, "http://localhost").searchParams.has("focus")).toBe(false);
  });

  it("omits All and normalizes invalid page categories", () => {
    for (const csq of ["all", "invalid"]) {
      const parameters = new URLSearchParams(current);
      parameters.set("csq", csq);
      const href = buildAfFilterPresetHref("/pheno/HbA1c", parameters, "all:all", annotated);
      expect(new URL(href, "http://localhost").searchParams.has("csq")).toBe(false);
    }
  });

  it.each(["", "invalid", "LOF", "missense_variant"])("rejects invalid export category %s", (csq) => {
    const url = new URL("http://localhost/api/visualizations/phenotype/export?family=filtered-manhattan&format=json&scope=displayed_subset&release=test&trait=HbA1c&ancestry=bangladesh&afFilterPreset=all:all");
    url.searchParams.set("csq", csq);
    expect(parsePhenotypeExportRequest(url).ok).toBe(false);
    url.searchParams.set("csq", "lof");
    expect(parsePhenotypeExportRequest(url)).toMatchObject({ ok: true, value: { consequenceCategory: "lof" } });
    url.searchParams.append("csq", "nonsyn");
    expect(parsePhenotypeExportRequest(url).ok).toBe(false);
  });
});

describe("readAfFilterState legacy and duplicate handling", () => {
  it.each([
    ["all:0-0.005", "all:all"],
    ["snv:0.005-0.01", "snv:all"],
    ["indel:0.01-0.05", "indel:all"],
    ["snv:0.05-0.5", "snv:all"],
    ["snv:custom:0.01:0.2", "snv:all"],
    ["indel:custom:0:0.5", "indel:all"],
  ])("reports legacy_reset for valid retired MAF filterPreset %s", (legacy, expectedPreset) => {
    expect(readAfFilterState({ filterPreset: legacy })).toEqual({
      preset: expectedPreset,
      frequencyNotice: "legacy_reset",
    });
  });

  it("accepts retired variant-class-only filterPreset without a reset notice", () => {
    expect(readAfFilterState({ filterPreset: "snv:all" })).toEqual({
      preset: "snv:all",
      frequencyNotice: null,
    });
  });

  it.each([
    "garbage",
    "other:all",
    "snv:0.05-1",
    "snv:unknown-band",
    "snv:custom:0.4:0.6",
    "snv:custom:0.2:0.1",
    "",
  ])("reports invalid_reset for malformed legacy filterPreset %j", (legacy) => {
    expect(readAfFilterState({ filterPreset: legacy })).toEqual({
      preset: "all:all",
      frequencyNotice: "invalid_reset",
    });
  });

  it("reports invalid_reset for duplicate afFilterPreset or filterPreset parameters", () => {
    expect(readAfFilterState(new URLSearchParams("afFilterPreset=snv:all&afFilterPreset=indel:all"))).toEqual({
      preset: "all:all",
      frequencyNotice: "invalid_reset",
    });
    expect(readAfFilterState(new URLSearchParams("afFilterPreset=snv:all&afFilterPreset=snv:all"))).toEqual({
      preset: "all:all",
      frequencyNotice: "invalid_reset",
    });
    expect(readAfFilterState(new URLSearchParams("filterPreset=snv:all&filterPreset=indel:all"))).toEqual({
      preset: "all:all",
      frequencyNotice: "invalid_reset",
    });
  });
});
