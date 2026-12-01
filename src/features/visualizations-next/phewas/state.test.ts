import { describe, expect, it } from "vitest";
import { variantHref } from "@/features/phenotype-page/links";
import { buildGeneVariantHref } from "@/features/visualizations-next/gene-locus/state";
import {
  buildCanonicalPhewasVariantHref,
  buildPhewasFocusHref,
  parsePhewasRequestedState,
} from "@/features/visualizations-next/phewas/state";

const VARIANT = "16:53767042:T:C";
const PATH = `/variant/${encodeURIComponent(VARIANT)}`;
const keys = (href: string) => [...new URL(href, "http://x").searchParams.keys()];

describe("what a variant URL can say", () => {
  it("is which phenotype to open on, and nothing else", () => {
    expect(parsePhewasRequestedState(new URLSearchParams("focus=hdl"))).toEqual({ focus: "hdl" });
    expect(parsePhewasRequestedState({ focus: "hdl" })).toEqual({ focus: "hdl" });
    expect(parsePhewasRequestedState({})).toEqual({});
  });

  it("does not read the ancestry or the mode of a link from the earlier page", () => {
    expect(parsePhewasRequestedState(new URLSearchParams("ancestry=pakistan&mode=compare&focus=hdl"))).toEqual({ focus: "hdl" });
    expect(parsePhewasRequestedState(new URLSearchParams("ancestry=pakistan&mode=single"))).toEqual({});
  });

  it("takes the first of a repeated focus, trims it, and treats a blank one as none", () => {
    expect(parsePhewasRequestedState(new URLSearchParams("focus=a&focus=b"))).toEqual({ focus: "a" });
    expect(parsePhewasRequestedState({ focus: ["x", "y"] })).toEqual({ focus: "x" });
    expect(parsePhewasRequestedState(new URLSearchParams("focus=%20%20hdl%20"))).toEqual({ focus: "hdl" });
    expect(parsePhewasRequestedState(new URLSearchParams("focus=%20%20"))).toEqual({});
  });
});

describe("the URL written for a selection", () => {
  it("carries the focus, encoded, and no other parameter", () => {
    expect(buildPhewasFocusHref(PATH, "hdl")).toBe(`${PATH}?focus=hdl`);
    expect(buildPhewasFocusHref(PATH, "Type 2/diabetes")).toBe(`${PATH}?focus=Type+2%2Fdiabetes`);
  });

  it("is the bare path when nothing is selected", () => {
    expect(buildPhewasFocusHref(PATH, null)).toBe(PATH);
    expect(buildPhewasFocusHref(PATH, "   ")).toBe(PATH);
  });

  it("refuses a path that is not a same-origin path", () => {
    expect(() => buildPhewasFocusHref("//evil.example/x", "a")).toThrow(TypeError);
    expect(() => buildPhewasFocusHref("/variant/x?y=1", "a")).toThrow(TypeError);
  });
});

describe("the canonical address of a variant", () => {
  it("keeps the focus and drops everything the page does not read", () => {
    expect(buildCanonicalPhewasVariantHref(VARIANT, new URLSearchParams("ancestry=pakistan&mode=compare&focus=hdl&utm=1"))).toBe(`${PATH}?focus=hdl`);
    expect(buildCanonicalPhewasVariantHref(VARIANT, { ancestry: "pakistan", mode: "single" })).toBe(PATH);
  });
});

describe("every link into the variant page", () => {
  const row = { trait: "fan31_bmi", trait_label: null, ancestry: "bangladesh", best_pval: 1e-9, best_variant_id: VARIANT, beta: 0.1, se: 0.01, af: 0.2, consequence: null } as const;

  it("opens it on a phenotype and says nothing about an ancestry or a mode: the page shows every ancestry", () => {
    const hrefs = [
      variantHref(VARIANT, "fan31_bmi"),
      buildGeneVariantHref(row)!,
    ];
    for (const href of hrefs) {
      expect(new URL(href, "http://x").pathname).toBe(PATH);
      expect(keys(href)).toEqual(["focus"]);
      expect(new URL(href, "http://x").searchParams.get("focus")).toBe("fan31_bmi");
    }
  });

  it("is the same address from each builder, so a link and a redirect cannot disagree", () => {
    const expected = `${PATH}?focus=fan31_bmi`;
    expect(variantHref(VARIANT, "fan31_bmi")).toBe(expected);
    expect(buildGeneVariantHref(row)).toBe(expected);
  });

  it("is absent for a gene row that names no lead variant, rather than a link to a page that cannot exist", () => {
    expect(buildGeneVariantHref({ ...row, best_variant_id: null })).toBeNull();
  });
});
