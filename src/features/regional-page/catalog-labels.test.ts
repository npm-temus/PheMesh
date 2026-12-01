import { describe, expect, it } from "vitest";
import type { CatalogEntry, RegionRow } from "@/features/regional-page/contracts";
import { catalogLabelTargets, shortTrait } from "@/features/regional-page/catalog-labels";

const row = (pos: number, p: number, ref = "A", alt = "G"): RegionRow => [pos, ref, alt, p, null, null, null, null, null];
const hit = (pos: number, trait: string, logP = 9): CatalogEntry => ({ pos, rsid: `rs${pos}`, trait, logP, count: 1 });

const rows = [row(100, 1e-3), row(200, 1e-9), row(300, 1e-5), row(400, 1e-7)];
const ld = new Map([["100:A:G", 0.9], ["200:A:G", 0.41], ["300:A:G", 0.4], ["400:A:G", 0.1]]);

describe("catalogLabelTargets", () => {
  it("labels a catalogued variant that is in LD with the reference, r² strictly above 0.4", () => {
    const targets = catalogLabelTargets(rows, ld, null, [hit(100, "Hemoglobin"), hit(200, "MCV"), hit(300, "Exactly 0.4"), hit(400, "Weak LD")]);
    expect(targets.map((target) => target.text)).toEqual(["MCV", "Hemoglobin"]);
  });

  it("counts the reference as r² 1 to itself", () => {
    const targets = catalogLabelTargets(rows, new Map(), "400:A:G", [hit(400, "The lead")]);
    expect(targets.map((target) => target.text)).toEqual(["The lead"]);
  });

  it("labels nothing without LD: there is no r² to test", () => {
    expect(catalogLabelTargets(rows, null, "100:A:G", [hit(100, "Hemoglobin")])).toEqual([]);
  });

  it("skips a catalog hit at a position this series did not test, and a variant the panel lacks", () => {
    expect(catalogLabelTargets(rows, ld, null, [hit(999, "Untested")])).toEqual([]);
    expect(catalogLabelTargets([row(500, 1e-5)], ld, null, [hit(500, "Not in the panel")])).toEqual([]);
  });

  it("labels the strongest allele where a position has more than one", () => {
    const two = [row(100, 1e-3, "A", "T"), row(100, 1e-9, "A", "G")];
    const targets = catalogLabelTargets(two, new Map([["100:A:G", 0.9], ["100:A:T", 0.9]]), null, [hit(100, "Hemoglobin")]);
    expect(targets).toHaveLength(1);
    expect(targets[0].index).toBe(1);
    expect(targets[0].q).toBeCloseTo(9, 10);
  });

  it("lists the strongest first, which is the order the placement gives out room in", () => {
    const targets = catalogLabelTargets(rows, new Map([["100:A:G", 0.9], ["200:A:G", 0.9], ["300:A:G", 0.9]]), null, [hit(100, "a"), hit(300, "c"), hit(200, "b")]);
    expect(targets.map((target) => target.pos)).toEqual([200, 300, 100]);
  });

  it("gives a p of exactly zero the floor, rather than dropping it", () => {
    const targets = catalogLabelTargets([row(100, 0)], new Map([["100:A:G", 1]]), null, [hit(100, "Lead")]);
    expect(targets[0].q).toBe(323);
  });
});

describe("shortTrait", () => {
  it("leaves a short trait alone and cuts a long one with an ellipsis", () => {
    expect(shortTrait("Hemoglobin")).toBe("Hemoglobin");
    const long = shortTrait("Estimated glomerular filtration rate in non-diabetics");
    expect(long.length).toBeLessThanOrEqual(30);
    expect(long.endsWith("…")).toBe(true);
  });
});
