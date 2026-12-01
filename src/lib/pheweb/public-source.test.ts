import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDataset } from "@/lib/datasets";
import {
  association,
  InvalidPublicData,
  manhattan,
  parsePublicQqSummary,
  parsePublicRegion,
  PUBLIC_COHORT,
  regionalAssociations,
} from "./public-model";
import {
  publicGene,
  publicManhattan,
  publicPhenotypes,
  publicQqSummary,
  publicRegion,
  publicSearch,
  publicSearchRoute,
  publicStrata,
  publicSuggestionHref,
  publicVariant,
} from "./public-source";
import {
  clearPublicSourceCache,
  json,
  MAX_LARGE_RESPONSE_BYTES,
  PUBLIC_CACHE_MAX_ENTRIES,
} from "./public-http";
import { publicDatasetContext, withPublicDataset } from "./dataset-context";
import { publicFilteredManhattan } from "./public-adapter";
import { currentSourceReceipts } from "./provenance";

const topmed = getDataset("ukb-topmed")!;
const hrc = getDataset("ukb-saige")!;
const phenotype = {
  phenocode: "275.1",
  phenostring: "Disorders of iron metabolism",
  pval: 0,
  num_cases: 665,
  num_controls: 405082,
};
const fetcher = vi.fn();
const clearCache = () => {
  clearPublicSourceCache();
};

beforeEach(() => {
  clearCache();
  vi.stubGlobal("fetch", fetcher);
  fetcher
    .mockReset()
    .mockImplementation(async () => Response.json([phenotype]));
});
afterEach(() => {
  clearCache();
  vi.unstubAllGlobals();
});

describe("public dataset adapter", () => {
  it("scopes both requests and cached results to a dataset, preserving zero and missing sample sizes", async () => {
    const first = await publicPhenotypes(topmed);
    expect(first[0]).toMatchObject({
      pval: 0,
      samples: null,
      cases: 665,
      controls: 405082,
    });
    expect(await publicPhenotypes(topmed)).toBe(first);
    await publicPhenotypes(hrc);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      "https://pheweb.org/UKB-TOPMed/api/phenotypes.json",
      "https://pheweb.org/UKB-SAIGE/api/phenotypes.json",
    ]);
    expect(fetcher.mock.calls[0][1]).toMatchObject({
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      headers: {
        Accept: "application/json",
        "User-Agent": expect.stringContaining("PheMesh/1.0"),
      },
    });
    expect(fetcher.mock.calls[0][1].headers).not.toHaveProperty("Cookie");
    expect(fetcher.mock.calls[0][1].headers).not.toHaveProperty(
      "Authorization",
    );
  });

  it("deduplicates concurrent loads and expires successful responses after an hour", async () => {
    let finish!: (response: Response) => void;
    fetcher.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const first = publicPhenotypes(topmed),
      second = publicPhenotypes(topmed);
    expect(fetcher).toHaveBeenCalledTimes(1);
    finish(Response.json([phenotype]));
    expect((await Promise.all([first, second]))[0]).toBe(await first);
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 3_600_001);
    await publicPhenotypes(topmed);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("does not cache malformed source data or transport failures", async () => {
    fetcher.mockResolvedValueOnce(Response.json([{ ...phenotype, pval: -1 }]));
    await expect(publicPhenotypes(topmed)).rejects.toBeInstanceOf(
      InvalidPublicData,
    );
    fetcher.mockRejectedValueOnce(new TypeError("certificate expired"));
    await expect(publicPhenotypes(topmed)).rejects.toMatchObject({
      reason: "unavailable",
    });
    await expect(publicPhenotypes(topmed)).resolves.toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("recovers immediately after an HTTP outage rather than caching the failure", async () => {
    fetcher.mockResolvedValueOnce(Response.json({ error: "offline" }, { status: 503 }));
    await expect(publicPhenotypes(topmed)).rejects.toMatchObject({ reason: "unavailable" });
    await expect(publicPhenotypes(topmed)).resolves.toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("describes timeouts separately from other connection failures", async () => {
    const controller = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(controller.signal);
    controller.abort(new DOMException("Timed out", "TimeoutError"));
    fetcher.mockRejectedValueOnce(controller.signal.reason);
    await expect(publicPhenotypes(topmed)).rejects.toMatchObject({
      reason: "unavailable",
      message: "This dataset's source took too long to respond. Try again shortly.",
    });
    fetcher.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(publicPhenotypes(topmed)).rejects.toMatchObject({
      reason: "unavailable",
      message: "A connection to this dataset's source could not be completed. Try again later.",
    });
  });

  it("bounds high-cardinality cache entries and evicts the least recently used entry", async () => {
    expect(PUBLIC_CACHE_MAX_ENTRIES).toBe(256);
    fetcher.mockImplementation(async () => Response.json([]));
    for (let index = 0; index < PUBLIC_CACHE_MAX_ENTRIES; index++)
      await publicSearch(topmed, `rs${index}`);
    await publicSearch(topmed, "rs0");
    await publicSearch(topmed, `rs${PUBLIC_CACHE_MAX_ENTRIES}`);
    await publicSearch(topmed, "rs0");
    expect(fetcher).toHaveBeenCalledTimes(PUBLIC_CACHE_MAX_ENTRIES + 1);
    await publicSearch(topmed, "rs1");
    expect(fetcher).toHaveBeenCalledTimes(PUBLIC_CACHE_MAX_ENTRIES + 2);
  });

  it("stops oversized payloads on the default cap, supports per-call maxResponseBytes, and accounts retained size", async () => {
    fetcher.mockResolvedValueOnce(
      new Response(" ".repeat(8 * 1024 * 1024 + 1)),
    );
    await expect(publicPhenotypes(topmed)).rejects.toBeInstanceOf(
      InvalidPublicData,
    );
    await expect(publicPhenotypes(topmed)).resolves.toHaveLength(1);

    // Per-call maxResponseBytes allows payloads >8 MiB up to MAX_LARGE_RESPONSE_BYTES
    // and accounts retained size rather than raw size so cache entries are not evicted.
    clearCache();
    fetcher.mockReset();
    const smallPayload = JSON.stringify({ kept: true });
    const paddedLargePayload = JSON.stringify({ kept: "ok", ignored: "x".repeat(9 * 1024 * 1024) });
    expect(Buffer.byteLength(paddedLargePayload, "utf8")).toBeGreaterThan(8 * 1024 * 1024);

    fetcher.mockResolvedValueOnce(new Response(smallPayload));
    await expect(json(topmed, "/anchor", (v) => v)).resolves.toEqual({ kept: true });

    // Even 8 >8 MiB raw responses (>72 MiB raw > 64 MiB PUBLIC_CACHE_MAX_BYTES) do not evict
    // "/anchor" when each parses down to a small normalized object.
    for (let i = 0; i < 8; i += 1) {
      fetcher.mockResolvedValueOnce(new Response(paddedLargePayload));
      await expect(
        json(
          topmed,
          `/large-${i}`,
          (v) => ({ kept: (v as { kept: string }).kept }),
          undefined,
          undefined,
          MAX_LARGE_RESPONSE_BYTES,
        ),
      ).resolves.toEqual({ kept: "ok" });
    }
    expect(fetcher).toHaveBeenCalledTimes(9);
    // "/anchor" must still be cached (zero extra fetch).
    await expect(json(topmed, "/anchor", (v) => v)).resolves.toEqual({ kept: true });
    expect(fetcher).toHaveBeenCalledTimes(9);

    // Explicit per-call smaller maxResponseBytes is enforced strictly.
    fetcher.mockResolvedValueOnce(new Response(" ".repeat(1025)));
    await expect(json(topmed, "/tight-cap", (v) => v, undefined, undefined, 1024)).rejects.toBeInstanceOf(
      InvalidPublicData,
    );
  });

  it.each(["..", ".", "../../private", "a\\b", "a\u0000b"])(
    "rejects unsafe path identity %j before fetching",
    async (id) => {
      await expect(publicManhattan(topmed, id)).rejects.toMatchObject({
        reason: "not_found",
      });
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it("distinguishes a missing variant from a malformed variant", async () => {
    fetcher.mockResolvedValueOnce(Response.json(null));
    await expect(publicVariant(topmed, "rs1")).rejects.toMatchObject({
      reason: "not_found",
    });
    fetcher.mockResolvedValueOnce(
      Response.json({ chrom: "6", pos: 1, phenos: [] }),
    );
    await expect(publicVariant(topmed, "rs1")).rejects.toBeInstanceOf(
      InvalidPublicData,
    );
  });

  it("reads only the gene's JSON assignment and does not execute source scripts", async () => {
    fetcher.mockResolvedValueOnce(
      new Response(
        `<script>globalThis.publicSourceExecuted = true;</script>\n window.significant_phenos = ${JSON.stringify([{ pheno: phenotype, assoc: { pval: 8.4e-17, beta: 1200 } }])};\n`,
      ),
    );
    expect((await publicGene(topmed, "HBB"))[0]).toMatchObject({
      phenocode: "275.1",
      pval: 8.4e-17,
      beta: 1200,
    });
    expect(Reflect.get(globalThis, "publicSourceExecuted")).toBeUndefined();
  });

  it("uses documented cohort labels for UK Biobank datasets and falls back to Study cohort for heterogeneous PheWeb 1 studies", async () => {
    expect((await publicStrata(topmed))[0]?.label).toBe("White British (EUR)");
    expect((await publicStrata(hrc))[0]?.label).toBe("White British (EUR)");
    expect((await publicStrata(getDataset("mgi-biovu")!))[0]?.label).toBe("Study cohort");
    expect((await publicStrata(getDataset("bbj")!))[0]?.label).toBe("Study cohort");
  });
});

describe("PheWeb 1 search routing", () => {
  const autocompleteCalls = () =>
    fetcher.mock.calls.map(([url]) => String(url)).filter((url) => url.includes("/api/autocomplete"));

  // A leading uppercase T, M, X or Y is read upstream as a chromosome: 5-7 s, and for X the wrong rows.
  it.each([
    ["TNF", "tnf"],
    ["Type 2 diabetes", "type 2 diabetes"],
    ["Myocardial", "myocardial"],
    ["XBP1", "xbp1"],
    ["MT-CO1", "mt-co1"],
    ["X-linked", "x-linked"],
    ["YAP1", "yap1"],
    ["  HBB ", "hbb"],
  ])("sends the name or symbol %j lowercased", (typed, sent) => {
    expect(publicSearchRoute(typed)).toEqual({ kind: "source", query: sent });
  });

  it.each([
    ["rs7903146", "rs7903146"],
    ["RS7903146", "rs7903146"],
    // Case is all that separates the gene RS1 from an rsID prefix.
    ["RS1", "RS1"],
    ["rs1", "rs1"],
    ["rs", "rs"],
    ["10:1147", "10:1147"],
    ["x:2781514", "X:2781514"],
    ["chr10:114758349", "10:114758349"],
    ["MT:73", "MT:73"],
  ])("sends the rsID or partial coordinate %j as %j", (typed, sent) => {
    expect(publicSearchRoute(typed)).toEqual({ kind: "source", query: sent });
  });

  it.each(["250.2", "411", "10", "10:", "25-hydroxyvitamin D"])(
    "answers the digit-leading text %j from the catalog",
    (typed) => {
      expect(publicSearchRoute(typed)).toEqual({ kind: "catalog" });
    },
  );

  it.each([
    ["10-114758349-C-T", "10:114758349:C:T"],
    ["chr10:114758349:c:t", "10:114758349:C:T"],
    ["X_2781514_C_A", "X:2781514:C:A"],
  ])("needs no lookup for the full variant id %j", async (typed, id) => {
    expect(publicSearchRoute(typed)).toEqual({ kind: "variant", id });
    expect(await publicSearch(hrc, typed)).toEqual([
      { type: "variant", value: id, label: id, href: `/datasets/ukb-saige/variant/${encodeURIComponent(id)}` },
    ]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("asks the source with the routed text and keeps its rows", async () => {
    fetcher.mockImplementation(async () =>
      Response.json([{ display: "TNF", url: "/UKB-SAIGE/gene/TNF", value: "TNF" }]));
    expect(await publicSearch(hrc, "TNF")).toEqual([
      { type: "gene", value: "TNF", label: "TNF", href: "/datasets/ukb-saige/gene/TNF" },
    ]);
    // The lowercased text is also the cache key, so the two spellings share one request.
    await publicSearch(hrc, "tnf");
    expect(autocompleteCalls()).toEqual(["https://pheweb.org/UKB-SAIGE/api/autocomplete?query=tnf"]);
  });

  it("normalizes PheWeb 1 variant autocomplete labels to match PheWeb 2 formatting and deduplicates by href", async () => {
    fetcher.mockImplementationOnce(async () =>
      Response.json([
        { display: "rs7903146 (10:112998590-C-T)", url: "/UKB-SAIGE/variant/10-112998590-C-T" },
        { display: "10:112998591-C-T", url: "/UKB-SAIGE/variant/10-112998591-C-T" },
        { display: "10:112998592-C-T (rs7903146)", url: "/UKB-SAIGE/variant/10-112998592-C-T" },
      ]));
    expect(await publicSearch(hrc, "rs7903146")).toEqual([
      {
        type: "variant",
        value: "10-112998590-C-T",
        label: "rs7903146 · 10:112998590:C:T",
        href: "/datasets/ukb-saige/variant/10-112998590-C-T",
      },
      {
        type: "variant",
        value: "10-112998591-C-T",
        label: "10:112998591:C:T",
        href: "/datasets/ukb-saige/variant/10-112998591-C-T",
      },
      {
        type: "variant",
        value: "10-112998592-C-T",
        label: "rs7903146 · 10:112998592:C:T",
        href: "/datasets/ukb-saige/variant/10-112998592-C-T",
      },
    ]);

    // Deduplicates duplicate gene aliases (e.g. HLA-DOA) and duplicate phenotype rows keeping first seen.
    fetcher.mockImplementationOnce(async () =>
      Response.json([
        { display: "HLA-DOA (HLA-DZA)", url: "/UKB-SAIGE/gene/HLA-DOA" },
        { display: "HLA-DOA (HLA-DNA)", url: "/UKB-SAIGE/gene/HLA-DOA" },
        { display: "Abortion (Abortion)", url: "/UKB-SAIGE/pheno/Abortion" },
        { display: "Abortion duplicate", url: "/UKB-SAIGE/pheno/Abortion" },
      ]));
    expect(await publicSearch(hrc, "HLA-D")).toEqual([
      {
        type: "gene",
        value: "HLA-DOA",
        label: "HLA-DOA (HLA-DZA)",
        href: "/datasets/ukb-saige/gene/HLA-DOA",
      },
      {
        type: "trait",
        value: "Abortion",
        label: "Abortion (Abortion)",
        href: "/datasets/ukb-saige/pheno/Abortion",
      },
    ]);
  });

  it("answers a phenotype code from the catalog without an autocomplete request", async () => {
    fetcher.mockImplementation(async () =>
      Response.json([
        { phenocode: "1250.2", phenostring: "Unrelated" },
        { phenocode: "250.21", phenostring: "Type 2 diabetes with ketoacidosis" },
        { phenocode: "250.2", phenostring: "Type 2 diabetes" },
        { phenocode: "411", phenostring: "Ischemic heart disease" },
        { phenocode: "250.22" },
        { phenocode: "a/b", phenostring: "250.2 in an unusable code" },
      ]));
    expect(await publicSearch(hrc, "250.2")).toEqual([
      { type: "trait", value: "250.2", label: "Type 2 diabetes (250.2)", href: "/datasets/ukb-saige/pheno/250.2" },
      { type: "trait", value: "250.21", label: "Type 2 diabetes with ketoacidosis (250.21)", href: "/datasets/ukb-saige/pheno/250.21" },
      { type: "trait", value: "250.22", label: "250.22", href: "/datasets/ukb-saige/pheno/250.22" },
      { type: "trait", value: "1250.2", label: "Unrelated (1250.2)", href: "/datasets/ukb-saige/pheno/1250.2" },
    ]);
    expect(autocompleteCalls()).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("returns at most ten catalog rows", async () => {
    fetcher.mockImplementation(async () =>
      Response.json(Array.from({ length: 30 }, (_, index) => ({ phenocode: `25${index}` }))));
    expect(await publicSearch(hrc, "25")).toHaveLength(10);
  });

  it("counts pending requests per source, so one stalled source cannot block another", async () => {
    fetcher.mockImplementation(() => new Promise<Response>(() => {}));
    for (let index = 0; index < 16; index++) void publicSearch(topmed, `gene${index}`);
    expect(fetcher).toHaveBeenCalledTimes(16);
    await expect(publicSearch(topmed, "gene16")).rejects.toMatchObject({
      reason: "unavailable",
      message: "The public data service is busy. Try again shortly.",
    });
    void publicSearch(hrc, "gene0");
    expect(fetcher).toHaveBeenCalledTimes(17);
    expect(String(fetcher.mock.calls[16][0])).toBe("https://pheweb.org/UKB-SAIGE/api/autocomplete?query=gene0");
  });

  it("waits longer for the CLSA gene summary than for any other request", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await publicPhenotypes(topmed);
    expect(timeout).toHaveBeenLastCalledWith(15_000);
    fetcher.mockResolvedValueOnce(Response.json({ gene: "HBB", data: [] }));
    await publicGene(getDataset("clsa")!, "HBB");
    expect(timeout).toHaveBeenLastCalledWith(30_000);
  });
});

describe("public source formats", () => {
  it("rejects conflicting model or estimate duplicates before source candidate peaks are derived", () => {
    const point = { chrom: "1", pos: 100, ref: "A", alt: "G", pval: 1e-10, beta: .2, sebeta: .03, af: .25, test: "ADD", peak: true, num_significant_in_peak: 5 };
    for (const changed of [
      { ...point, test: "ADD-CONDTL" },
      { ...point, beta: -.2 },
      { ...point, sebeta: .04 },
      { ...point, pval: 1e-20 },
      { ...point, af: .3 },
      { ...point, rsids: "rs123" },
      { ...point, nearest_genes: "OTHER" },
      { ...point, num_significant_in_peak: 6 },
    ]) {
      expect(() => manhattan({ unbinned_variants: [point, changed], variant_bins: [] })).toThrow(InvalidPublicData);
    }
    expect(manhattan({ unbinned_variants: [point, { ...point }], variant_bins: [] }).variants).toHaveLength(1);
  });

  it("reconciles PheWeb 1 duplicate rows that agree on estimates and differ only in MAF or peak metadata", () => {
    const base = { chrom: "10", pos: 65118203, ref: "A", alt: "G", rsids: "", nearest_genes: "JMJD1C", pval: 1.4e-11, beta: -0.05, sebeta: 0.0074 };
    const forward = manhattan({
      unbinned_variants: [{ ...base, maf: 0.47 }, { ...base, maf: 0.29 }],
      variant_bins: [],
    }).variants;
    const reversed = manhattan({
      unbinned_variants: [{ ...base, maf: 0.29 }, { ...base, maf: 0.47 }, { ...base, maf: 0.47 }],
      variant_bins: [],
    }).variants;
    expect(forward).toHaveLength(1);
    expect(forward[0]).toMatchObject({ pval: 1.4e-11, beta: -0.05, se: 0.0074, maf: null });
    expect(reversed).toEqual(forward);

    const untagged = { chrom: "22", pos: 31018975, ref: "T", alt: "C", rsids: "rs1131603", nearest_genes: "TCN2", pval: 8.1e-8, beta: 0.16, sebeta: 0.03, maf: 0.046 };
    const tagged = { ...untagged, maf: 0.047, peak: true, num_significant_in_peak: 0 };
    const mergedForward = manhattan({ unbinned_variants: [untagged, tagged], variant_bins: [] }).variants;
    const mergedReversed = manhattan({ unbinned_variants: [tagged, untagged], variant_bins: [] }).variants;
    expect(mergedForward).toHaveLength(1);
    expect(mergedForward[0]).toMatchObject({ peak: true, numSignificantInPeak: 0, maf: null });
    expect(mergedReversed).toEqual(mergedForward);

    const sameMafPeak = manhattan({
      unbinned_variants: [
        { ...untagged, maf: 0.48 },
        { ...untagged, maf: 0.48, peak: true, num_significant_in_peak: 11 },
      ],
      variant_bins: [],
    }).variants;
    expect(sameMafPeak).toHaveLength(1);
    expect(sameMafPeak[0]).toMatchObject({ peak: true, numSignificantInPeak: 11, maf: 0.48 });

    const regional = regionalAssociations({
      data: {
        chr: ["10", "10"],
        position: [65118203, 65118203],
        ref: ["A", "A"],
        alt: ["G", "G"],
        pvalue: [1.4e-11, 1.4e-11],
        beta: [-0.05, -0.05],
        sebeta: [0.0074, 0.0074],
        maf: [0.47, 0.29],
        rsid: ["", ""],
        nearest_genes: ["JMJD1C", "JMJD1C"],
      },
      lastpage: null,
    });
    expect(regional).toHaveLength(1);
    expect(regional[0]).toMatchObject({ chrom: "10", pos: 65118203, pval: 1.4e-11, beta: -0.05, se: 0.0074, maf: null });

    expect(() =>
      regionalAssociations({
        data: {
          chr: ["10", "10"],
          position: [65118203, 65118203],
          ref: ["A", "A"],
          alt: ["G", "G"],
          pvalue: [1.4e-11, 2.0e-11],
          beta: [-0.05, -0.05],
        },
        lastpage: null,
      }),
    ).toThrow(InvalidPublicData);
  });

  it("normalizes modern and legacy PheWeb 1 Manhattan bins without inventing density counts", () => {
    const current = manhattan({
      unbinned_variants: [],
      variant_bins: [
        {
          chrom: "1",
          pos: 1500000,
          qvals: [4.55],
          qval_extents: [[0.05, 3.85]],
        },
      ],
    });
    const legacy = manhattan({
      unbinned_variants: [],
      variant_bins: [
        {
          chrom: "1",
          pos: 1500000,
          neglog10_pvals: [4.55],
          neglog10_pval_extents: [[0.05, 3.85]],
        },
      ],
    });
    expect(current).toEqual(legacy);
    expect(current.bins[0]).not.toHaveProperty("count");
    // Manhattan bins retain extreme -log10(p) > 1000 values (aligned with QQ summary MAX_QQ_OBS_Q = 1e6).
    const extreme = manhattan({
      unbinned_variants: [],
      variant_bins: [{ chrom: "1", pos: 1500000, qvals: [1500.5], qval_extents: [[1000.1, 2500.2]] }],
    });
    expect(extreme.bins[0].values).toEqual([1500.5]);
    expect(extreme.bins[0].extents).toEqual([[1000.1, 2500.2]]);
    expect(() =>
      manhattan({
        unbinned_variants: [],
        variant_bins: [{ chrom: "1", pos: 1500000, qvals: [2e6], qval_extents: [] }],
      }),
    ).toThrow(InvalidPublicData);
  });

  it("normalizes non-integer public sample counts to null and uppercases variant alleles", async () => {
    expect(association({ ref: "a", alt: "aggcgncc", num_samples: 12345.6, num_cases: 100.5, num_controls: 500.0 })).toMatchObject({
      ref: "A",
      alt: "AGGCGNCC",
      samples: null,
      cases: null,
      controls: 500,
    });
    expect(() => association({ num_samples: -1 })).toThrow(InvalidPublicData);

    fetcher.mockResolvedValueOnce(Response.json({ chrom: "X", pos: 100, ref: "a", alt: "g", phenos: [] }));
    const res = await publicVariant(topmed, "23-100-a-g");
    expect(res.identity).toMatchObject({ chrom: "X", pos: 100, ref: "A", alt: "G" });
  });

  it("keeps MAF separate from AF, normalizes zero SE from underflow to null, and validates optional case/control AF", () => {
    expect(association({ maf: 0.29 })).toMatchObject({ maf: 0.29, af: null });
    // SAIGE underflow reports sebeta = 0 alongside pval = 0; accept without throwing,
    // but normalize to null because zero is not a valid standard error.
    expect(association({ pval: 0, sebeta: 0 })).toMatchObject({ pval: 0, se: null });
    expect(association({ sebeta: 0.025 })).toMatchObject({ se: 0.025 });
    expect(() => association({ sebeta: -0.01 })).toThrow(InvalidPublicData);
    expect(() => association({ pval: 1.1 })).toThrow(InvalidPublicData);
    expect(() => association({ af: Infinity })).toThrow(InvalidPublicData);

    const withCaseControl = association({ af: 0.14, case_af: 0.42, control_af: 0.138 });
    expect(withCaseControl).toMatchObject({ af: 0.14, caseAf: 0.42, controlAf: 0.138 });
    expect(association({ case_af: 0, control_af: 0 })).toMatchObject({ caseAf: 0, controlAf: 0 });
    const withoutCaseControl = association({ af: 0.14 });
    expect(withoutCaseControl.caseAf).toBeUndefined();
    expect(withoutCaseControl.controlAf).toBeUndefined();
    expect(() => association({ case_af: -0.01 })).toThrow(InvalidPublicData);
    expect(() => association({ control_af: 1.1 })).toThrow(InvalidPublicData);
    expect(() => association({ case_af: "not-a-number" })).toThrow(InvalidPublicData);

    const point = { chrom: "6", pos: 31321100, ref: "T", alt: "C", pval: 0, sebeta: 0, case_af: 0.42, control_af: 0.14, peak: true };
    expect(manhattan({ unbinned_variants: [point, { ...point }], variant_bins: [] }).variants).toHaveLength(1);
    expect(() =>
      manhattan({ unbinned_variants: [point, { ...point, case_af: 0.45 }], variant_bins: [] }),
    ).toThrow(InvalidPublicData);
  });

  it("requires complete regional columns and rejects truncated pagination", () => {
    const data = {
      chr: ["2"],
      position: [234502121],
      ref: ["T"],
      alt: ["C"],
      pvalue: [0],
    };
    expect(regionalAssociations({ data, lastpage: null })[0]).toMatchObject({
      chrom: "2",
      pos: 234502121,
      pval: 0,
    });
    expect(() => regionalAssociations({ data: { ...data, ref: [] } })).toThrow(
      InvalidPublicData,
    );
    expect(() => regionalAssociations({ data, lastpage: "next" })).toThrow(
      InvalidPublicData,
    );
    expect(parsePublicRegion("2:234500000-234900000")).toEqual({
      chrom: "2",
      start: 234500000,
      end: 234900000,
    });
    expect(parsePublicRegion("2:100-100")).toEqual({
      chrom: "2",
      start: 100,
      end: 100,
    });
    expect(parsePublicRegion("M:1-1000")).toEqual({
      chrom: "MT",
      start: 1,
      end: 1000,
    });
    expect(parsePublicRegion("chrM:1-1000")).toEqual({
      chrom: "MT",
      start: 1,
      end: 1000,
    });
    expect(parsePublicRegion("2:1-500002")).toBeNull();
  });

  it("uppercases ref/alt and normalizes fractional sample counts to null in regionalAssociations", () => {
    const rows = regionalAssociations({
      data: {
        chr: ["1", "1"],
        position: [100, 100],
        ref: ["a", "A"],
        alt: ["aggcgncc", "AGGCGNCC"],
        pvalue: [1e-8, 1e-8],
        num_samples: [12345.6, 12345.6],
        num_cases: [100.5, 100.5],
        num_controls: [500.0, 500.0],
      },
      lastpage: null,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      chrom: "1",
      pos: 100,
      ref: "A",
      alt: "AGGCGNCC",
      samples: null,
      cases: null,
      controls: 500,
    });
    expect(() =>
      regionalAssociations({
        data: { chr: ["1"], position: [100], ref: ["a"], alt: ["g"], pvalue: [0.1], num_samples: [-1] },
        lastpage: null,
      }),
    ).toThrow(InvalidPublicData);

    // Supports alternate PheWeb 1 regional column aliases (`pval`, `se`, `af_alt`, `n_samples`, `n_cases`, `n_controls`).
    const aliased = regionalAssociations({
      data: {
        chr: ["10"],
        position: [112998590],
        ref: ["C"],
        alt: ["T"],
        pval: [1e-12],
        beta: [0.25],
        se: [0.03],
        af_alt: [0.28],
        n_samples: [50000],
        n_cases: [5000],
        n_controls: [45000],
      },
      lastpage: null,
    });
    expect(aliased[0]).toMatchObject({
      pval: 1e-12,
      beta: 0.25,
      se: 0.03,
      af: 0.28,
      samples: 50000,
      cases: 5000,
      controls: 45000,
    });
  });

  it("cancels error bodies, honors caller AbortSignal, and enforces dataset URL and path allowlists", async () => {
    const cancel404 = vi.fn(async () => {});
    const cancel503 = vi.fn(async () => {});
    fetcher.mockResolvedValueOnce({ status: 404, ok: false, body: { cancel: cancel404 } });
    await expect(json(topmed, "/missing", (v) => v)).rejects.toMatchObject({ reason: "not_found" });
    expect(cancel404).toHaveBeenCalledOnce();

    fetcher.mockResolvedValueOnce({ status: 503, ok: false, body: { cancel: cancel503 } });
    await expect(json(topmed, "/down", (v) => v)).rejects.toMatchObject({ reason: "unavailable" });
    expect(cancel503).toHaveBeenCalledOnce();

    const caller = new AbortController();
    fetcher.mockImplementationOnce((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    }));
    const pending = json(topmed, "/slow", (v) => v, 15_000, caller.signal);
    caller.abort();
    await expect(pending).rejects.toMatchObject({ reason: "unavailable" });

    fetcher.mockClear();
    await expect(json({ ...topmed, url: "https://evil.example" }, "/api/phenotypes.json", (v) => v))
      .rejects.toThrow(/registered public dataset/);
    await expect(json(topmed, "//evil.example/api", (v) => v)).rejects.toMatchObject({ reason: "not_found" });
    await expect(json(topmed, "relative/path", (v) => v)).rejects.toMatchObject({ reason: "not_found" });
    await expect(json(topmed, "/../UKB-SAIGE/api/phenotypes.json", (v) => v)).rejects.toMatchObject({ reason: "not_found" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("rewrites only supported suggestions from the selected source", () => {
    expect(publicSuggestionHref(topmed, "/UKB-TOPMed/pheno/250.2")).toBe(
      "/datasets/ukb-topmed/pheno/250.2",
    );
    for (const url of [
      "https://evil.example/gene/HBB",
      "/UKB-SAIGE/gene/HBB",
      "javascript:alert(1)",
      "/UKB-TOPMed/gene/a%2Fb",
      "/UKB-TOPMed/gene/..",
      "/UKB-TOPMed/gene/HBB?redirect=evil",
      "/UKB-TOPMed/download/file",
    ]) {
      expect(publicSuggestionHref(topmed, url)).toBeNull();
    }
  });

  it.each(["bbj", "ckb"])("rewrites root-domain %s suggestions without allowing foreign or unsupported destinations", (id) => {
    const dataset = getDataset(id)!;
    for (const value of ["/gene/ALDH2", "gene/ALDH2", `${dataset.url}/gene/ALDH2`]) {
      expect(publicSuggestionHref(dataset, value)).toBe(`/datasets/${id}/gene/ALDH2`);
    }
    expect(publicSuggestionHref({ ...dataset, url: `${dataset.url}/` }, "gene/ALDH2")).toBe(`/datasets/${id}/gene/ALDH2`);
    expect(publicSuggestionHref(dataset, "/pheno/T2D")).toBe(`/datasets/${id}/pheno/T2D`);
    expect(publicSuggestionHref(dataset, "/variant/12-112241766-G-A")).toBe(`/datasets/${id}/variant/12-112241766-G-A`);
    for (const value of [
      "https://evil.example/gene/ALDH2",
      "//evil.example/gene/ALDH2",
      `${getDataset(id === "bbj" ? "ckb" : "bbj")!.url}/gene/ALDH2`,
      "/gene/ALDH2?redirect=evil",
      "/gene/ALDH2#fragment",
      "/gene/a%2Fb",
      "/gene/a%5Cb",
      "/gene/..",
      "/download/T2D",
      "/UKB-TOPMed/gene/ALDH2",
    ]) {
      expect(publicSuggestionHref(dataset, value)).toBeNull();
    }
  });
});

describe("withPublicDataset QQ status classification", () => {
  const validManhattan = { unbinned_variants: [], variant_bins: [] };
  const validQq = {
    overall: {
      count: 100_000,
      gc_lambda: { "0.5": 1.03 },
      qq: { bins: [[0, 0], [4.5, 5.2]], max_exp_qval: 5.3 },
    },
  };

  function mockPhenoEndpoints(qqResponse: () => Promise<Response>) {
    fetcher.mockImplementation(async (url: string) => {
      if (url.endsWith("/api/phenotypes.json")) return Response.json([phenotype]);
      if (url.includes("/api/manhattan/pheno/")) return Response.json(validManhattan);
      if (url.includes("/api/qq/pheno/")) return qqResponse();
      throw new Error(`Unexpected URL ${url}`);
    });
  }

  it("classifies ready, 404 not_found, 503/network unavailable, and malformed invalid QQ outcomes without breaking Manhattan", async () => {
    mockPhenoEndpoints(async () => Response.json(validQq));
    await withPublicDataset(topmed, ["pheno", "275.1"], async () => {
      const ctx = publicDatasetContext()!;
      expect(ctx.plot).not.toBeNull();
      expect(ctx.qqStatus).toBe("ready");
      expect(ctx.qq?.lambda).toBe(1.03);
    });

    clearCache();
    mockPhenoEndpoints(async () => new Response("Not found", { status: 404 }));
    await withPublicDataset(topmed, ["pheno", "275.1"], async () => {
      const ctx = publicDatasetContext()!;
      expect(ctx.plot).not.toBeNull();
      expect(ctx.qqStatus).toBe("not_found");
      expect(ctx.qq).toBeNull();
    });

    clearCache();
    mockPhenoEndpoints(async () => new Response("Service unavailable", { status: 503 }));
    await withPublicDataset(topmed, ["pheno", "275.1"], async () => {
      const ctx = publicDatasetContext()!;
      expect(ctx.plot).not.toBeNull();
      expect(ctx.qqStatus).toBe("unavailable");
      expect(ctx.qq).toBeNull();
    });

    clearCache();
    mockPhenoEndpoints(async () => {
      throw new TypeError("fetch failed");
    });
    await withPublicDataset(topmed, ["pheno", "275.1"], async () => {
      const ctx = publicDatasetContext()!;
      expect(ctx.plot).not.toBeNull();
      expect(ctx.qqStatus).toBe("unavailable");
      expect(ctx.qq).toBeNull();
    });

    clearCache();
    mockPhenoEndpoints(async () => new Response("{not-json", { status: 200 }));
    await withPublicDataset(topmed, ["pheno", "275.1"], async () => {
      const ctx = publicDatasetContext()!;
      expect(ctx.plot).not.toBeNull();
      expect(ctx.qqStatus).toBe("invalid");
      expect(ctx.qq).toBeNull();
    });
  });

  it("short-TTL negative-caches HTTP 404 responses without caching 5xx failures", async () => {
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    try {
      fetcher.mockResolvedValue(new Response("Not found", { status: 404 }));
      await expect(publicQqSummary(topmed, "275.1")).rejects.toMatchObject({ reason: "not_found" });
      await expect(publicQqSummary(topmed, "275.1")).rejects.toMatchObject({ reason: "not_found" });
      expect(fetcher).toHaveBeenCalledTimes(1);

      // Once the 120s negative TTL expires, upstream is re-queried and can recover.
      nowSpy.mockReturnValue(1_000_000 + 120_001);
      fetcher.mockResolvedValueOnce(Response.json(validQq));
      await expect(publicQqSummary(topmed, "275.1")).resolves.toMatchObject({ lambda: 1.03, count: 100_000 });
      expect(fetcher).toHaveBeenCalledTimes(2);

      // 503 responses are never negative-cached.
      clearCache();
      fetcher.mockReset();
      fetcher.mockResolvedValueOnce(new Response("Down", { status: 503 }));
      fetcher.mockResolvedValueOnce(Response.json(validQq));
      await expect(publicQqSummary(topmed, "275.1")).rejects.toMatchObject({ reason: "unavailable" });
      await expect(publicQqSummary(topmed, "275.1")).resolves.toMatchObject({ lambda: 1.03 });
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("reuses baseCatalogCache with non-mutating single-trait overlays and memoizes publicFilteredManhattan", async () => {
    const secondPhenotype = {
      phenocode: "401.1",
      phenostring: "Essential hypertension",
      pval: 1e-12,
      chrom: "1",
      pos: 500,
      ref: "A",
      alt: "G",
      num_cases: 1000,
      num_controls: 5000,
    };
    const manhattanWithPeak = {
      unbinned_variants: [
        { chrom: "1", pos: 100, ref: "A", alt: "G", pval: 1e-10, peak: true, num_significant_in_peak: 3 },
      ],
      variant_bins: [],
    };
    fetcher.mockImplementation(async (url: string) => {
      if (url.endsWith("/api/phenotypes.json")) return Response.json([phenotype, secondPhenotype]);
      if (url.includes("/api/manhattan/pheno/275.1.json")) return Response.json(manhattanWithPeak);
      if (url.includes("/api/qq/pheno/275.1.json")) return Response.json(validQq);
      throw new Error(`Unexpected URL ${url}`);
    });

    let baseCatalogRef: unknown;
    let baseTraitsRef: unknown;
    await withPublicDataset(topmed, ["phenotypes"], async () => {
      const ctx = publicDatasetContext()!;
      baseCatalogRef = ctx.catalog;
      baseTraitsRef = ctx.catalog.traits;
      expect(ctx.catalog.byTrait.get("275.1")?.[0]).toMatchObject({
        candidateCountSupplied: false,
        secondaryNumPeaks: 0,
        lambdaGC: null,
        numVariantsTested: null,
      });
    });

    let firstDto: unknown;
    let secondDto: unknown;
    await withPublicDataset(topmed, ["pheno", "275.1", PUBLIC_COHORT], async () => {
      const ctx = publicDatasetContext()!;
      expect(ctx.catalog).not.toBe(baseCatalogRef);
      expect(ctx.catalog.traits).toBe(baseTraitsRef);
      expect(ctx.catalog.byTrait.get("275.1")?.[0]).toMatchObject({
        candidateCountSupplied: true,
        secondaryNumPeaks: 1,
        lambdaGC: 1.03,
        numVariantsTested: 100_000,
      });
      expect(ctx.catalog.byTrait.get("401.1")?.[0]).toMatchObject({
        candidateCountSupplied: false,
        secondaryNumPeaks: 0,
        lambdaGC: null,
      });
      expect(ctx.catalog.byPhenocode.get("275.1")?.lambdaGC).toBe(1.03);
      expect(ctx.catalog.series.find((s) => s.trait === "275.1")?.lambdaGC).toBe(1.03);
      firstDto = await publicFilteredManhattan(ctx, "275.1", PUBLIC_COHORT, "all:all", "all");
      secondDto = await publicFilteredManhattan(ctx, "275.1", PUBLIC_COHORT, "all:all", "all");
      expect(secondDto).toBe(firstDto);
    });

    // Cached base catalog remained completely unmutated.
    await withPublicDataset(topmed, ["phenotypes"], async () => {
      const ctx = publicDatasetContext()!;
      expect(ctx.catalog).toBe(baseCatalogRef);
      expect(ctx.catalog.topHits).toHaveLength(0);
      expect(ctx.catalog.byTrait.get("275.1")?.[0]).toMatchObject({
        candidateCountSupplied: false,
        secondaryNumPeaks: 0,
        lambdaGC: null,
        numVariantsTested: null,
      });
    });
  });

  it("launches PheWeb 1 phenotypes, Manhattan, and QQ concurrently when stratum is named, skips QQ for manhattan-only, and ignores speculative 404 for unknown traits", async () => {
    let releasePhenotypes!: (res: Response) => void;
    const requestedUrls: string[] = [];
    fetcher.mockImplementation((url: string) => {
      requestedUrls.push(url);
      if (url.endsWith("/api/phenotypes.json")) {
        return new Promise<Response>((resolve) => {
          releasePhenotypes = resolve;
        });
      }
      if (url.includes("/api/manhattan/pheno/275.1.json")) return Promise.resolve(Response.json(validManhattan));
      if (url.includes("/api/qq/pheno/275.1.json")) return Promise.resolve(Response.json(validQq));
      return Promise.resolve(new Response("Not found", { status: 404 }));
    });

    const pending = withPublicDataset(topmed, ["pheno", "275.1", PUBLIC_COHORT], async () => {
      const ctx = publicDatasetContext()!;
      expect(ctx.plot).not.toBeNull();
      expect(ctx.qqStatus).toBe("ready");
    });
    // All three upstream fetches are already in flight before phenotypes.json resolves.
    await Promise.resolve();
    expect(requestedUrls).toHaveLength(3);
    expect(new Set(requestedUrls)).toEqual(new Set([
      "https://pheweb.org/UKB-TOPMed/api/phenotypes.json",
      "https://pheweb.org/UKB-TOPMed/api/manhattan/pheno/275.1.json",
      "https://pheweb.org/UKB-TOPMed/api/qq/pheno/275.1.json",
    ]));
    releasePhenotypes(Response.json([phenotype]));
    await pending;

    // manhattan-only skips QQ fetch completely.
    clearCache();
    requestedUrls.length = 0;
    fetcher.mockImplementation(async (url: string) => {
      requestedUrls.push(url);
      if (url.endsWith("/api/phenotypes.json")) return Response.json([phenotype]);
      if (url.includes("/api/manhattan/pheno/275.1.json")) return Response.json(validManhattan);
      throw new Error(`Unexpected QQ fetch: ${url}`);
    });
    await withPublicDataset(topmed, ["pheno", "275.1", PUBLIC_COHORT, "manhattan-only"], async () => {
      const ctx = publicDatasetContext()!;
      expect(ctx.plot).not.toBeNull();
      expect(ctx.qq).toBeNull();
    });
    expect(requestedUrls.some((url) => url.includes("/api/qq/"))).toBe(false);

    // Unknown trait with named stratum handles speculative 404 cleanly without throwing.
    clearCache();
    fetcher.mockImplementation(async (url: string) => {
      if (url.endsWith("/api/phenotypes.json")) return Response.json([phenotype]);
      return new Response("Not found", { status: 404 });
    });
    await withPublicDataset(topmed, ["pheno", "unknown-trait", PUBLIC_COHORT], async () => {
      const ctx = publicDatasetContext()!;
      expect(ctx.plot).toBeNull();
      expect(ctx.qq).toBeNull();
      expect(ctx.qqStatus).toBe("not_found");
    });
  });

  it("produces identical QQ bin points on sorted-unique fast path and unsorted/duplicate fallback", () => {
    const sorted = parsePublicQqSummary({
      overall: {
        count: 1000,
        gc_lambda: { "0.5": 1.01 },
        qq: { bins: [[0, 0], [0.5, 0.5], [1, 1.1], [1, 1.5], [2, 2.2]], max_exp_qval: 3 },
      },
      ci: [
        { x: 0, y_min: 0, y_max: 0.2 },
        { x: 1, y_min: 0.8, y_max: 1.3 },
        { x: 2, y_min: 1.7, y_max: 2.5 },
      ],
    });
    const unsortedWithDupes = parsePublicQqSummary({
      overall: {
        count: 1000,
        gc_lambda: { "0.5": 1.01 },
        qq: { bins: [[2, 2.2], [1, 1.5], [0, 0], [1, 1.1], [0.5, 0.5], [1, 1.1], [0, 0]], max_exp_qval: 3 },
      },
      ci: [
        { x: 2, y_min: 1.7, y_max: 2.5 },
        { x: 0, y_min: 0, y_max: 0.2 },
        { x: 1, y_min: 0.8, y_max: 1.3 },
      ],
    });
    expect(sorted).toEqual(unsortedWithDupes);
    expect(sorted.overall?.points).toEqual([[0, 0], [0.5, 0.5], [1, 1.1], [1, 1.5], [2, 2.2]]);
  });

  it("keeps coalesced public HTTP requests alive when one subscriber aborts and aborts upstream only on last subscriber", async () => {
    let finish!: (response: Response) => void;
    let upstreamSignal: AbortSignal | undefined;
    fetcher.mockImplementationOnce((_url: string, init: RequestInit) => {
      upstreamSignal = init.signal ?? undefined;
      return new Promise<Response>((resolve, reject) => {
        finish = resolve;
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
    });

    const callerA = new AbortController();
    const callerB = new AbortController();
    const first = json(topmed, "/shared-abort", (v) => v, 15_000, callerA.signal);
    const second = json(topmed, "/shared-abort", (v) => v, 15_000, callerB.signal);
    expect(fetcher).toHaveBeenCalledTimes(1);

    callerA.abort();
    await expect(first).rejects.toMatchObject({ reason: "unavailable" });
    expect(upstreamSignal?.aborted).toBe(false);

    finish(Response.json({ ok: true }));
    await expect(second).resolves.toEqual({ ok: true });

    // When the sole/last subscriber aborts, upstream fetch IS aborted immediately.
    let soloSignal: AbortSignal | undefined;
    fetcher.mockImplementationOnce((_url: string, init: RequestInit) => {
      soloSignal = init.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
    });
    const solo = new AbortController();
    const soloPending = json(topmed, "/solo-abort", (v) => v, 15_000, solo.signal);
    solo.abort();
    await expect(soloPending).rejects.toMatchObject({ reason: "unavailable" });
    expect(soloSignal?.aborted).toBe(true);
  });

  it("aligns regional pre-warming with pickAncestry and keeps speculative pre-warm receipts out of snapshot provenance until consumed", async () => {
    const clsa = getDataset("clsa")!;
    const warmedUrls: string[] = [];
    fetcher.mockImplementation(async (url: string) => {
      warmedUrls.push(url);
      if (url.endsWith("/variant/stratification_list")) {
        return Response.json(["all.combined", "all.female"]);
      }
      if (url.endsWith("/phenotypes/")) {
        return Response.json([
          {
            phenocode: "LDL",
            phenostring: "LDL",
            stratification: { ancestry: "all", sex: "combined" },
            pval: -1,
          },
          {
            phenocode: "LDL",
            phenostring: "LDL",
            stratification: { ancestry: "all", sex: "female" },
            chrom: "19",
            pos: 44908822,
            ref: "C",
            alt: "T",
            pval: 1e-12,
          },
        ]);
      }
      if (url.includes("/qq")) {
        return Response.json({ overall: { count: 1000, gc_lambda: { "0.5": 1.01 } } });
      }
      if (url.includes("/region/")) {
        return Response.json({
          data: {
            chr: ["19"],
            position: [44908822],
            ref: ["C"],
            alt: ["T"],
            pvalue: [1e-12],
            test: ["ADD"],
            max_log10p: 12,
          },
          lastpage: null,
        });
      }
      throw new Error(`Unexpected CLSA URL: ${url}`);
    });

    // Requesting all-combined (pval: null -> best: null) should warm all-female (aligned with pickAncestry),
    // and must NOT pollute currentSourceReceipts() with a region receipt until the region is actually read.
    await withPublicDataset(clsa, ["region", "LDL", "19:44800000-45000000", "all-combined"], async () => {
      expect(warmedUrls.some((u) => u.includes("/.all.female/region/"))).toBe(true);
      expect(warmedUrls.some((u) => u.includes("/.all.combined/region/"))).toBe(false);
      expect(currentSourceReceipts().some((r) => r.sourceId.includes("/region/"))).toBe(false);

      // Actually consuming the cached region records its receipt via deliver(cached) without a second fetch.
      const fetchCountBefore = fetcher.mock.calls.length;
      const rows = await publicRegion(clsa, "LDL", { chrom: "19", start: 44800000, end: 45000000 }, "all.female");
      expect(rows).toHaveLength(1);
      expect(fetcher.mock.calls.length).toBe(fetchCountBefore);
      expect(currentSourceReceipts().some((r) => r.sourceId.includes("/.all.female/region/"))).toBe(true);
    });

    // manhattan-only view with a missing/unmatched stratum does not fall back to another stratum's Manhattan receipt.
    clearCache();
    warmedUrls.length = 0;
    await withPublicDataset(clsa, ["pheno", "LDL", "european-male", "manhattan-only"], async () => {
      expect(publicDatasetContext()?.plot).toBeNull();
      expect(currentSourceReceipts().some((r) => r.sourceId.includes("/manhattan"))).toBe(false);
    });
    expect(warmedUrls.some((u) => u.includes("/manhattan") || u.includes("/qq"))).toBe(false);
  });

  it("also skips QQ fetch when view[3] is 'manhattan' and rejects pre-aborted signals without fetching", async () => {
    const requestedUrls: string[] = [];
    fetcher.mockImplementation(async (url: string) => {
      requestedUrls.push(url);
      if (url.endsWith("/api/phenotypes.json")) return Response.json([phenotype]);
      if (url.includes("/api/manhattan/pheno/275.1.json")) return Response.json(validManhattan);
      throw new Error(`Unexpected URL: ${url}`);
    });
    await withPublicDataset(topmed, ["pheno", "275.1", PUBLIC_COHORT, "manhattan"], async () => {
      const ctx = publicDatasetContext()!;
      expect(ctx.plot).not.toBeNull();
      expect(ctx.qq).toBeNull();
    });
    expect(requestedUrls.some((url) => url.includes("/api/qq/"))).toBe(false);

    clearCache();
    fetcher.mockClear();
    const preAborted = new AbortController();
    preAborted.abort();
    await expect(json(topmed, "/pre-aborted", (v) => v, 15_000, preAborted.signal)).rejects.toMatchObject({
      reason: "unavailable",
    });
    expect(fetcher).not.toHaveBeenCalled();

    // publicStrata forwards caller AbortSignal for PheWeb 2 datasets.
    const clsa = getDataset("clsa")!;
    await expect(publicStrata(clsa, preAborted.signal)).rejects.toMatchObject({
      reason: "unavailable",
    });
    expect(fetcher).not.toHaveBeenCalled();

    // Cache byte accounting stays exact when an in-flight request overwrites an existing cache key.
    clearCache();
    fetcher.mockReset();
    let resolveFirst!: (res: Response) => void;
    fetcher.mockImplementationOnce(
      () => new Promise<Response>((resolve) => { resolveFirst = resolve; }),
    );
    const firstCancel = new AbortController();
    const firstPromise = json(topmed, "/overwrite-bytes", (v) => v, 15_000, firstCancel.signal);
    const firstPayload = JSON.stringify({ payload: "a".repeat(2048) });
    // Populate key cleanly via second request after cancelling first subscriber.
    firstCancel.abort();
    await expect(firstPromise).rejects.toMatchObject({ reason: "unavailable" });
    fetcher.mockResolvedValueOnce(new Response(firstPayload));
    await expect(json(topmed, "/overwrite-bytes", (v) => v)).resolves.toEqual({ payload: "a".repeat(2048) });
    // Even if an earlier resolved promise writes back or key is replaced by a 404 after expiry, bytes match entries sum.
    resolveFirst(new Response(firstPayload));
    const cache = (globalThis as Record<symbol, { entries: Map<string, { bytes: number }>; bytes: number }>)[
      Symbol.for("pheweb.public-source.v1")
    ];
    const sumBytes = () => [...cache.entries.values()].reduce((acc, entry) => acc + entry.bytes, 0);
    expect(cache.bytes).toBe(sumBytes());
    const now = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(now + 3_600_001);
    try {
      fetcher.mockResolvedValueOnce(new Response("not found", { status: 404 }));
      await expect(json(topmed, "/overwrite-bytes", (v) => v)).rejects.toMatchObject({ reason: "not_found" });
      expect(cache.bytes).toBe(sumBytes());
    } finally {
      nowSpy.mockRestore();
    }
  });
});
