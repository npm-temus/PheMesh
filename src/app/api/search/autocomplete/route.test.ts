import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/search/autocomplete/route";
import { getDataset, LOCAL_DATASET } from "@/lib/datasets";
import { NoValidReleaseError } from "@/lib/pheweb/paths";
import { PublicSourceError } from "@/lib/pheweb/public-http";
import { association, InvalidPublicData } from "@/lib/pheweb/public-model";
import { SUGGESTION_KINDS } from "@/lib/search-kinds";
import { handleAutocompleteRequest } from "@/server/handlers/search-autocomplete";

// The route reads its list of kinds from `@/lib/search-kinds`, NOT from this module,
// so mocking the data layer away does not take the allowlist with it.
const autocomplete = vi.hoisted(() => ({ searchAutocomplete: vi.fn() }));
vi.mock("@/lib/pheweb/autocomplete", () => autocomplete);

const publicSource = vi.hoisted(() => ({ publicSearch: vi.fn(), publicPhenotypes: vi.fn() }));
vi.mock("@/lib/pheweb/public-source", () => publicSource);

const call = (query: string) => GET(new NextRequest(`http://localhost/api/search/autocomplete${query}`));

beforeEach(() => {
  vi.clearAllMocks();
  autocomplete.searchAutocomplete.mockReturnValue([]);
  publicSource.publicSearch.mockResolvedValue([]);
  publicSource.publicPhenotypes.mockResolvedValue([]);
});

describe("/api/search/autocomplete", () => {

  it("is private and no-store: it varies with the session and may not be stored in caches", async () => {
    const response = await call("?q=bmi");
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Vary")).toBe("Cookie");
  });

  it("renames kind and extra for the wire, and carries an href only where the server decided one", async () => {
    autocomplete.searchAutocomplete.mockReturnValue([
      { kind: "gene", value: "HBB", label: "HBB", extra: "chr11" },
      { kind: "domain", value: "Anthropometry", label: "Anthropometry", extra: "9 phenotypes", href: "/phenotypes?cat=Anthropometry" },
      { kind: "locus", value: "fan31_bmi|15:1-2", label: "BMI", extra: null, href: "/region/fan31_bmi/15%3A1-2?ancestry=all-mega" },
    ]);
    const body = await (await call("?q=an")).json();
    expect(body.suggestions).toEqual([
      { type: "gene", value: "HBB", label: "HBB", sublabel: "chr11" },
      { type: "domain", value: "Anthropometry", label: "Anthropometry", sublabel: "9 phenotypes", href: "/phenotypes?cat=Anthropometry" },
      { type: "locus", value: "fan31_bmi|15:1-2", label: "BMI", sublabel: null, href: "/region/fan31_bmi/15%3A1-2?ancestry=all-mega" },
    ]);
    // A gene row has no `href` key at all, not `href: undefined`: the payload it always had.
    expect("href" in body.suggestions[0]).toBe(false);
  });

  it("hands the query, limit and scope to the search", async () => {
    await call("?q=chr15%3A48.0-48.3Mb&limit=3&scope=locus");
    expect(autocomplete.searchAutocomplete).toHaveBeenCalledWith("chr15:48.0-48.3Mb", 3, "locus", "GRCh38");
  });

  it.each(SUGGESTION_KINDS)("accepts %s as a scope", async (scope) => {
    expect((await call(`?q=bmi&scope=${scope}`)).status).toBe(200);
    expect(autocomplete.searchAutocomplete).toHaveBeenCalledWith("bmi", 10, scope, "GRCh38");
  });

  it("treats an empty scope as every kind", async () => {
    expect((await call("?q=bmi&scope=")).status).toBe(200);
    expect(autocomplete.searchAutocomplete).toHaveBeenCalledWith("bmi", 10, undefined, "GRCh38");
  });

  it("refuses a scope it does not know, rather than quietly widening it", async () => {
    const response = await call("?q=bmi&scope=bogus");
    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Vary")).toBe("Cookie");
    expect((await response.json()).error).toContain("trait, gene, variant, domain, locus");
    expect(autocomplete.searchAutocomplete).not.toHaveBeenCalled();
  });

  it("refuses a query longer than it will search", async () => {
    const response = await call(`?q=${"a".repeat(129)}`);
    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Vary")).toBe("Cookie");
    expect(autocomplete.searchAutocomplete).not.toHaveBeenCalled();
  });

  it("answers 500, private and uncached, when the search throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    autocomplete.searchAutocomplete.mockImplementation(() => { throw new Error("no data"); });
    const response = await call("?q=bmi");
    expect(response.status).toBe(500);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Vary")).toBe("Cookie");
  });

  it("trims q before length validation and before forwarding to local and public searches", async () => {
    const ukb = getDataset("ukb-saige")!;
    expect((await call(`?q=${encodeURIComponent(`  ${"a".repeat(128)}  `)}`)).status).toBe(200);
    expect(autocomplete.searchAutocomplete).toHaveBeenCalledWith("a".repeat(128), 10, undefined, "GRCh38");

    const response = await handleAutocompleteRequest(
      new NextRequest("http://localhost/api/datasets/ukb-saige/search/autocomplete?q=%20%20TCF7L2%20%20"),
      ukb,
    );
    expect(response.status).toBe(200);
    expect(publicSource.publicSearch).toHaveBeenCalledWith(ukb, "TCF7L2");
  });

  it("searches cached publicPhenotypes directly for public trait scope instead of post-filtering upstream's mixed cap", async () => {
    const clsa = getDataset("clsa")!;
    publicSource.publicPhenotypes.mockResolvedValue([
      association({ phenocode: "T2D", phenostring: "Type 2 diabetes", category: "Endocrine" }, true),
      association({ phenocode: "T2D", phenostring: "Type 2 diabetes", category: "Endocrine" }, true),
      association({ phenocode: "DIAB_GEST", phenostring: "Gestational diabetes mellitus", category: "Pregnancy" }, true),
      association({ phenocode: "BMI", phenostring: "Body mass index", category: "Anthropometry" }, true),
    ]);

    const response = await handleAutocompleteRequest(
      new NextRequest("http://localhost/api/datasets/clsa/search/autocomplete?q=%20diabetes%20endocrine%20&scope=trait&limit=5"),
      clsa,
    );
    expect(response.status).toBe(200);
    expect(publicSource.publicSearch).not.toHaveBeenCalled();
    expect(publicSource.publicPhenotypes).toHaveBeenCalledExactlyOnceWith(clsa);
    expect(await response.json()).toEqual({
      suggestions: [
        {
          type: "trait",
          value: "T2D",
          label: "Type 2 diabetes",
          sublabel: "Endocrine",
          href: "/datasets/clsa/pheno/T2D",
        },
      ],
    });

    // Short trimmed queries do not touch publicPhenotypes.
    publicSource.publicPhenotypes.mockClear();
    const shortRes = await handleAutocompleteRequest(
      new NextRequest("http://localhost/api/datasets/clsa/search/autocomplete?q=%20a%20&scope=trait"),
      clsa,
    );
    expect(shortRes.status).toBe(200);
    expect(await shortRes.json()).toEqual({ suggestions: [] });
    expect(publicSource.publicPhenotypes).not.toHaveBeenCalled();
  });

  it("maps public source failures to 404/422/503 with PRIVATE_NO_STORE instead of 500", async () => {
    const ukb = getDataset("ukb-saige")!;

    publicSource.publicSearch.mockRejectedValueOnce(new PublicSourceError("not_found", "missing"));
    const notFound = await handleAutocompleteRequest(
      new NextRequest("http://localhost/api/datasets/ukb-saige/search/autocomplete?q=missing"),
      ukb,
    );
    expect(notFound.status).toBe(404);
    expect(notFound.headers.get("Cache-Control")).toBe("private, no-store");
    expect(notFound.headers.get("Vary")).toBe("Cookie");
    expect(await notFound.json()).toEqual({ error: "result_not_found" });

    publicSource.publicSearch.mockRejectedValueOnce(new InvalidPublicData());
    const invalid = await handleAutocompleteRequest(
      new NextRequest("http://localhost/api/datasets/ukb-saige/search/autocomplete?q=bad"),
      ukb,
    );
    expect(invalid.status).toBe(422);
    expect(invalid.headers.get("Cache-Control")).toBe("private, no-store");
    expect(invalid.headers.get("Vary")).toBe("Cookie");
    expect(await invalid.json()).toEqual({ error: "source_invalid" });

    publicSource.publicPhenotypes.mockRejectedValueOnce(new PublicSourceError("unavailable", "down"));
    const unavailable = await handleAutocompleteRequest(
      new NextRequest("http://localhost/api/datasets/ukb-saige/search/autocomplete?q=diabetes&scope=trait"),
      ukb,
    );
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get("Cache-Control")).toBe("private, no-store");
    expect(unavailable.headers.get("Vary")).toBe("Cookie");
    expect(await unavailable.json()).toEqual({ error: "source_unavailable" });
  });

  it("returns 503 source_unavailable with PRIVATE_NO_STORE for unmounted local releases or unsupported local genome builds", async () => {
    const unsupportedBuild = await handleAutocompleteRequest(
      new NextRequest("http://localhost/api/search/autocomplete?q=bmi"),
      { ...LOCAL_DATASET, genomeBuild: null },
    );
    expect(unsupportedBuild.status).toBe(503);
    expect(unsupportedBuild.headers.get("Cache-Control")).toBe("private, no-store");
    expect(unsupportedBuild.headers.get("Vary")).toBe("Cookie");
    expect(await unsupportedBuild.json()).toEqual({ error: "source_unavailable" });
    expect(autocomplete.searchAutocomplete).not.toHaveBeenCalled();

    autocomplete.searchAutocomplete.mockImplementationOnce(() => {
      throw new NoValidReleaseError("No valid PheWeb release mounted");
    });
    const unmounted = await call("?q=bmi");
    expect(unmounted.status).toBe(503);
    expect(unmounted.headers.get("Cache-Control")).toBe("private, no-store");
    expect(unmounted.headers.get("Vary")).toBe("Cookie");
    expect(await unmounted.json()).toEqual({ error: "source_unavailable" });
  });
});
