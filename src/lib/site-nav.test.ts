import { describe, expect, it } from "vitest";
import { LOCAL_DATASET, getDataset } from "./datasets";
import { ALL_DATASETS_NAV_ITEMS, SITE_NAV_ITEMS, isNavActive, siteNavItems } from "./site-nav";

/** The labels lit for a pathname, so each case reads as one expectation. */
function lit(pathname: string, items = SITE_NAV_ITEMS): string[] {
  return items.filter((item) => isNavActive(pathname, item)).map(
    (item) => item.label,
  );
}

describe("isNavActive", () => {
  it("lights Phenotypes on the list and on every page under a phenotype", () => {
    expect(lit("/phenotypes")).toEqual(["Phenotypes"]);
    expect(lit("/pheno/T2D")).toEqual(["Phenotypes"]);
    expect(lit("/region/T2D/1:100-200")).toEqual(["Phenotypes"]);
    expect(lit("/compare")).toEqual(["Phenotypes"]);
    expect(lit("/compare/miami")).toEqual(["Phenotypes"]);
  });

  it("does not let /pheno match /phenotypes' sibling names, or vice versa", () => {
    // `/pheno` is a prefix of the string `/phenotypes`; only the `/` boundary
    // stops a hypothetical `/phenology` from being claimed by this section.
    expect(lit("/phenology")).toEqual([]);
    expect(lit("/phenotypes-archive")).toEqual([]);
    expect(lit("/comparison")).toEqual([]);
  });

  it("lights exactly one item for the other sections", () => {
    expect(lit("/top-hits")).toEqual(["Top hits"]);
    expect(lit("/about")).toEqual(["About"]);
    const clsaItems = siteNavItems(getDataset("clsa")!);
    expect(lit("/interactions", clsaItems)).toEqual(["Interactions"]);
    expect(lit("/interactions/bmi", clsaItems)).toEqual(["Interactions"]);
  });

  it("lights nothing on the home page or on routes the nav does not list", () => {
    expect(lit("/")).toEqual([]);
    expect(lit("/gene/APOE")).toEqual([]);
    expect(lit("/variant/1:55516888:G:GA")).toEqual([]);
  });

  it("lights Search, Compare variant, or About for the All datasets navigation", () => {
    expect(lit("/search", ALL_DATASETS_NAV_ITEMS)).toEqual(["Search"]);
    expect(lit("/variants/compare", ALL_DATASETS_NAV_ITEMS)).toEqual(["Compare variant"]);
    expect(lit("/about/all", ALL_DATASETS_NAV_ITEMS)).toEqual(["About"]);
    expect(lit("/datasets/ukb-topmed", ALL_DATASETS_NAV_ITEMS)).toEqual([]);
  });
});

describe("siteNavItems", () => {
  it("keeps standard Phenotypes, Top hits, and About tabs for local and pheweb1 studies", () => {
    expect(siteNavItems(LOCAL_DATASET).map((item) => item.href)).toEqual([
      "/phenotypes",
      "/top-hits",
      "/about",
    ]);
    expect(siteNavItems(getDataset("ukb-topmed")!).map((item) => item.href)).toEqual([
      "/phenotypes",
      "/top-hits",
      "/about",
    ]);
  });

  it("includes Interactions only for pheweb2 studies that support interactions", () => {
    expect(siteNavItems(getDataset("clsa")!).map((item) => item.href)).toEqual([
      "/phenotypes",
      "/interactions",
      "/top-hits",
      "/about",
    ]);
    expect(siteNavItems(getDataset("ukb-imaging")!).map((item) => item.href)).toEqual([
      "/phenotypes",
      "/top-hits",
      "/about",
    ]);
  });

  it("omits Top hits for FinnGen studies without a cross-phenotype top-hits endpoint", () => {
    expect(siteNavItems(getDataset("finngen-r13")!).map((item) => item.href)).toEqual([
      "/phenotypes",
      "/about",
    ]);
    expect(siteNavItems(getDataset("finngen-mvp-ukbb")!).map((item) => item.href)).toEqual([
      "/phenotypes",
      "/about",
    ]);
  });
});
