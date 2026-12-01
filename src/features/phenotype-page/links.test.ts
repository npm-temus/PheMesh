import { describe, expect, it } from "vitest";
import { ancestryHref, phenotypePath, plotModeHref, variantHref } from "@/features/phenotype-page/links";

describe("ancestryHref", () => {
  it("keeps the source-AF preset and consequence filter across a stratum switch", () => {
    const href = ancestryHref("fan31_bmi", "bangladesh", new URLSearchParams("afFilterPreset=snv:custom:0.8:1&csq=lof&ancestry=all-mega"));
    const url = new URL(href, "http://x");
    expect(url.pathname).toBe("/pheno/fan31_bmi");
    expect(url.searchParams.get("ancestry")).toBe("bangladesh");
    expect(url.searchParams.get("afFilterPreset")).toBe("snv:custom:0.8:1");
    expect(url.searchParams.get("csq")).toBe("lof");
  });

  it("does not carry the retired folded-frequency parameter into a new stratum", () => {
    const href = ancestryHref("fan31_bmi", "bangladesh", new URLSearchParams("filterPreset=snv:0.01-0.05&csq=lof"));
    expect(new URL(href, "http://x").searchParams.has("filterPreset")).toBe(false);
  });

  it("drops the focus, which names a variant of the stratum being left", () => {
    expect(ancestryHref("fan31_bmi", "pakistan", new URLSearchParams("focus=1:100:A:C&plot=manhattan"))).toBe("/pheno/fan31_bmi?ancestry=pakistan");
  });

  it("preserves plot=qq across a stratum switch while dropping stratum-specific qqRank and focus", () => {
    expect(
      ancestryHref("fan31_bmi", "pakistan", new URLSearchParams("plot=qq&qqRank=all-maf:1&focus=1:100:A:C")),
    ).toBe("/pheno/fan31_bmi?ancestry=pakistan&plot=qq");
  });

  it("switches between Manhattan and QQ views cleanly while keeping filters, focus, and table settings", () => {
    expect(
      plotModeHref(
        "fan31_bmi",
        "pakistan",
        "qq",
        new URLSearchParams("afFilterPreset=snv:all&csq=lof&focus=1:100:A:C&q=POC5&sort=gene&page=2&pageSize=25"),
      ),
    ).toBe(
      "/pheno/fan31_bmi?ancestry=pakistan&afFilterPreset=snv%3Aall&csq=lof&focus=1%3A100%3AA%3AC&plot=qq&q=POC5&sort=gene&page=2&pageSize=25",
    );
    expect(
      plotModeHref(
        "fan31_bmi",
        "pakistan",
        "manhattan",
        new URLSearchParams("afFilterPreset=snv:all&focus=1:100:A:C&plot=qq&qqRank=all-maf:1&view=1&q=POC5&sort=gene&page=2&pageSize=25&snapshot=snap-1"),
      ),
    ).toBe(
      "/pheno/fan31_bmi?ancestry=pakistan&afFilterPreset=snv%3Aall&focus=1%3A100%3AA%3AC&view=1&q=POC5&sort=gene&page=2&pageSize=25&snapshot=snap-1",
    );
  });

  it("encodes a trait id that is not URL-safe", () => {
    expect(phenotypePath("Type 2/diabetes")).toBe("/pheno/Type%202%2Fdiabetes");
  });
});

describe("variantHref", () => {
  it("opens the variant page on this phenotype, and says nothing else: that page shows every ancestry", () => {
    const url = new URL(variantHref("5:154176115:A:T", "fan31_bmi"), "http://x");
    expect(url.pathname).toBe("/variant/5%3A154176115%3AA%3AT");
    expect(url.searchParams.get("focus")).toBe("fan31_bmi");
    expect([...url.searchParams.keys()]).toEqual(["focus"]);
  });

  it("encodes a phenotype code that is not URL-safe", () => {
    expect(variantHref("5:154176115:A:T", "Type 2/diabetes")).toBe("/variant/5%3A154176115%3AA%3AT?focus=Type+2%2Fdiabetes");
  });
});

it("migrates a legacy frequency range on ancestry navigation while preserving its variant class", () => {
  const href = ancestryHref("trait", "cohort", new URLSearchParams("filterPreset=snv:custom:0.01:0.05&csq=lof"));
  const url = new URL(href, "http://localhost");
  expect(url.searchParams.get("afFilterPreset")).toBe("snv:all");
  expect(url.searchParams.has("filterPreset")).toBe(false);
  expect(url.searchParams.get("csq")).toBe("lof");
});
