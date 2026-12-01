import { describe, expect, it } from "vitest";
import { parsePhewasExportRequest } from "@/features/visualizations-next/export/contracts";
import { buildPhewasExportHref, phewasDataExportDefinitions } from "@/features/visualizations-next/export/toolbar-actions";

const base = { releaseId: "rel-1", variantId: "16:53767042:T:C" } as const;
const parse = (href: string) => parsePhewasExportRequest(new URL(href, "http://localhost"));

describe("the PheWAS export link", () => {
  it("names the release, the variant, the format and the scope, and nothing else", () => {
    const params = new URL(buildPhewasExportHref({ ...base, format: "csv" }), "http://localhost").searchParams;
    expect([...params.keys()].sort()).toEqual(["format", "release", "scope", "variant"]);
    expect(params.get("variant")).toBe("16:53767042:T:C");
    expect(params.get("release")).toBe("rel-1");
    expect(params.get("scope")).toBe("exact_eligible_rows");
  });

  it("round-trips through the route's parser", () => {
    for (const format of ["csv", "tsv", "json"] as const) {
      expect(parse(buildPhewasExportHref({ ...base, format }))).toMatchObject({
        ok: true,
        value: { family: "phewas", format, scope: "exact_eligible_rows", releaseId: "rel-1", variant: { variantId: "16:53767042:T:C" } },
      });
    }
  });

  it("names the file for the whole variant, in each format", () => {
    const definitions = phewasDataExportDefinitions(base);
    expect(definitions.map((definition) => definition.filename)).toEqual([
      "16-53767042-T-C-phewas-all.csv",
      "16-53767042-T-C-phewas-all.tsv",
      "16-53767042-T-C-phewas-all.json",
    ]);
    expect(definitions.map((definition) => definition.href)).toEqual(
      (["csv", "tsv", "json"] as const).map((format) => buildPhewasExportHref({ ...base, format })),
    );
  });
});

describe("the route's parser", () => {
  const ok = "/api/visualizations/phewas/export?format=csv&scope=exact_eligible_rows&release=r&variant=16%3A53767042%3AT%3AC";
  const refused = { ok: false, code: "invalid_request" };

  it("takes the four parameters", () => {
    expect(parse(ok)).toMatchObject({ ok: true, value: { format: "csv", releaseId: "r" } });
  });

  it("refuses what the earlier page asked for: an ancestry, a mode or a focus", () => {
    // A link that named an ancestry meant a file of that ancestry. Answering it with the whole variant would be the wrong file.
    expect(parse(`${ok}&ancestry=bangladesh`)).toEqual(refused);
    expect(parse(`${ok}&mode=all`)).toEqual(refused);
    expect(parse(`${ok}&mode=single&ancestry=bangladesh`)).toEqual(refused);
    expect(parse(`${ok}&mode=compare&ancestry=all-mega&focus=bmi`)).toEqual(refused);
    expect(parse(`${ok}&focus=bmi`)).toEqual(refused);
  });

  it("refuses a missing parameter, a repeated one and an unknown one", () => {
    for (const key of ["format", "scope", "release", "variant"]) {
      const url = new URL(ok, "http://localhost");
      url.searchParams.delete(key);
      expect(parsePhewasExportRequest(url)).toEqual(refused);
    }
    expect(parse(`${ok}&format=tsv`)).toEqual(refused);
    expect(parse(`${ok}&sort=p`)).toEqual(refused);
  });

  it("refuses a format or a scope it does not offer, and a variant that is not one", () => {
    expect(parse(ok.replace("format=csv", "format=png"))).toEqual(refused);
    expect(parse(ok.replace("exact_eligible_rows", "displayed_subset"))).toEqual(refused);
    expect(parse(ok.replace("16%3A53767042%3AT%3AC", "not-a-variant"))).toEqual(refused);
  });

  it("canonicalises the variant it was given", () => {
    const parsed = parse("/api/visualizations/phewas/export?format=json&scope=exact_eligible_rows&release=r&variant=chr16-53767042-t-c");
    expect(parsed).toMatchObject({ ok: true, value: { variant: { variantId: "16:53767042:T:C" } } });
  });
});
