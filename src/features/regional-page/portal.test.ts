import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LD_PANEL,
  clearPortalCache,
  ldNextLink,
  parseCatalog,
  parseGenes,
  parseRecomb,
  portalCatalog,
  portalConfig,
  portalGenes,
  portalLd,
  portalRecomb,
  snapLdWindow,
  type PortalConfig,
} from "@/features/regional-page/portal";

const config: PortalConfig = { enabled: true, api: "https://portal.test/api/v1/", ld: "https://ld.test/ld/" };
const window = { chrom: "11", start: 5_026_943, end: 5_426_943 };

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });

function fakeFetch(handler: (url: string) => Response | Promise<Response>) {
  return vi.fn(async (input: RequestInfo | URL) => handler(String(input))) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

/* A portal that cannot be had is logged for the operator; the tests that make it fail do not need the noise. */
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  clearPortalCache();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => clearPortalCache());

describe("portalConfig", () => {
  it("is on unless turned off, like the old page", () => {
    expect(portalConfig({}).enabled).toBe(true);
    expect(portalConfig({ REGION_ANNOTATIONS_ENABLED: "true" }).enabled).toBe(true);
    expect(portalConfig({ REGION_ANNOTATIONS_ENABLED: "off" }).enabled).toBe(false);
    expect(portalConfig({ REGION_ANNOTATIONS_ENABLED: "0" }).enabled).toBe(false);
  });

  it("treats an unrecognised value as off, with a warning, because it is an egress control", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(portalConfig({ REGION_ANNOTATIONS_ENABLED: "flase" }).enabled).toBe(false);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith('[region] REGION_ANNOTATIONS_ENABLED="flase" is not true or false; portal annotations are OFF.');
  });

  it("accepts a replacement host and refuses anything that is not http(s)", () => {
    expect(portalConfig({ LOCUSZOOM_API_URL: "https://mirror.example/lz" }).api).toBe("https://mirror.example/lz/");
    expect(portalConfig({ LOCUSZOOM_API_URL: "file:///etc/passwd" }).api).toBe("https://portaldev.sph.umich.edu/api/v1/");
    expect(portalConfig({ LOCUSZOOM_LD_URL: "not a url" }).ld).toBe("https://portaldev.sph.umich.edu/ld/");
  });
});

describe("parseGenes", () => {
  const transcript = (id: string, exons: Array<[number, number]>) => ({
    transcript_id: id,
    exons: exons.map(([start, end]) => ({ start, end })),
  });
  const hbb = {
    gene_id: "ENSG00000244734.3",
    gene_name: "HBB",
    gene_type: "protein_coding",
    start: 5225464,
    end: 5229395,
    strand: "-",
    exons: [{ start: 5225464, end: 5225726 }, { start: 5226576, end: 5226925 }, { start: 5227002, end: 5227071 }, { start: 5226800, end: 5226999 }],
    transcripts: [
      transcript("ENST-short", [[5225464, 5225726], [5226576, 5226925]]),
      transcript("ENST-canonical", [[5225464, 5225726], [5226576, 5226925], [5227002, 5227071]]),
    ],
  };

  it("draws one transcript per gene: the first the portal lists, as LocusZoom does", () => {
    const [gene] = parseGenes({ data: [hbb] })!;
    expect(gene).toMatchObject({ name: "HBB", id: "ENSG00000244734.3", type: "protein_coding", strand: "-", transcriptId: "ENST-short" });
    expect(gene.exons).toEqual([[5225464, 5225726], [5226576, 5226925]]);
  });

  it("takes the first whatever the exon counts: the order is the portal's, not ours", () => {
    const [gene] = parseGenes({ data: [{ ...hbb, transcripts: [...hbb.transcripts].reverse() }] })!;
    expect(gene.transcriptId).toBe("ENST-canonical");
    expect(gene.exons).toEqual([[5225464, 5225726], [5226576, 5226925], [5227002, 5227071]]);
  });

  it("skips entries that are not transcript records and takes the first record", () => {
    const [gene] = parseGenes({ data: [{ ...hbb, transcripts: [null, "x", 7, ...hbb.transcripts] }] })!;
    expect(gene.transcriptId).toBe("ENST-short");
  });

  it("draws the gene's span alone for a first transcript with no exons, not the union of the others", () => {
    const [gene] = parseGenes({ data: [{ ...hbb, transcripts: [{ transcript_id: "ENST-bare" }, ...hbb.transcripts] }] })!;
    expect(gene.transcriptId).toBe("ENST-bare");
    expect(gene.exons).toEqual([]);
  });

  it("uses a first transcript's exons even when its id is not a string, and names none", () => {
    const [gene] = parseGenes({ data: [{ ...hbb, transcripts: [{ transcript_id: 7, exons: [{ start: 5225464, end: 5225726 }] }] }] })!;
    expect(gene.transcriptId).toBeNull();
    expect(gene.exons).toEqual([[5225464, 5225726]]);
  });

  it("falls back to the gene-level exons when it lists no transcript, or none that is a record", () => {
    for (const transcripts of [[], [null, "x"], undefined, "none"]) {
      const [gene] = parseGenes({ data: [{ ...hbb, transcripts }] })!;
      expect(gene.exons).toHaveLength(4);
      expect(gene.transcriptId).toBeNull();
    }
  });

  it("drops a gene it cannot trust and keeps the rest", () => {
    const genes = parseGenes({ data: [{ ...hbb, gene_name: "" }, { ...hbb, start: "x" }, { ...hbb, end: 1 }, null, hbb, { ...hbb, gene_name: "X", strand: "?" }] })!;
    expect(genes.map((gene) => gene.name)).toEqual(["HBB", "X"]);
    expect(genes[1].strand).toBeNull();
  });

  it("refuses a payload of the wrong shape", () => {
    expect(parseGenes(null)).toBeNull();
    expect(parseGenes({ data: "nope" })).toBeNull();
    expect(parseGenes([])).toBeNull();
  });
});

describe("parseRecomb", () => {
  it("reads the portal's columns and sorts them by position", () => {
    expect(parseRecomb({ data: { position: [30, 10, 20], recomb_rate: [3, 1, 2], chromosome: ["11", "11", "11"] } })).toEqual({ pos: [10, 20, 30], rate: [1, 2, 3] });
  });

  it("reads a list of records too, and skips what is not a rate", () => {
    expect(parseRecomb({ data: [{ position: 5, recomb_rate: 0.5 }, { position: 6, recomb_rate: -1 }, { position: 7, recomb_rate: "x" }] })).toEqual({ pos: [5], rate: [0.5] });
  });

  it("refuses a payload of the wrong shape", () => {
    expect(parseRecomb({ data: 7 })).toBeNull();
    expect(parseRecomb("x")).toBeNull();
  });
});

describe("parseCatalog", () => {
  const hit = (pos: number, trait: string, log_pvalue: number, rsid = `rs${pos}`) => ({ pos, trait, log_pvalue, rsid });

  it("keeps the best claim at each position and counts them all", () => {
    const entries = parseCatalog({ data: [hit(100, "Weak", 8), hit(100, "Strong", 12), hit(100, "Other", 9), hit(200, "Solo", 30)] })!;
    expect(entries).toEqual([
      { pos: 100, rsid: "rs100", trait: "Strong", logP: 12, count: 3 },
      { pos: 200, rsid: "rs200", trait: "Solo", logP: 30, count: 1 },
    ]);
  });

  it("keeps only genome-wide significant claims including exact p = 5e-8, as LocusZoom's track does", () => {
    expect(
      parseCatalog({ data: [hit(100, "Suggestive", 6.5), hit(150, "Exact threshold", -Math.log10(5e-8)), hit(200, "Just over", 7.31)] })!.map((entry) => entry.pos),
    ).toEqual([150, 200]);
  });

  it("does not trust an rsid that is not one", () => {
    expect(parseCatalog({ data: [hit(100, "T", 9, "<script>")] })![0].rsid).toBeNull();
  });

  it("refuses a payload of the wrong shape", () => {
    expect(parseCatalog({})).toBeNull();
  });
});

describe("portalGenes, portalRecomb, portalCatalog", () => {
  it("ask the portal for the build, chromosome and window, as LocusZoom's adapters do", async () => {
    const fetchMock = fakeFetch(() => json({ data: [] }));
    await portalGenes(window, { config, fetch: fetchMock });
    await portalRecomb(window, { config, fetch: fetchMock });
    await portalCatalog(window, { config, fetch: fetchMock });
    const urls = fetchMock.mock.calls.map((call: unknown[]) => decodeURIComponent(String(call[0])));
    expect(urls[0]).toBe("https://portal.test/api/v1/annotation/genes/?filter=chrom eq '11' and start le 5426943 and end ge 5026943&build=GRCh38");
    expect(urls[1]).toBe("https://portal.test/api/v1/annotation/recomb/results/?filter=chromosome eq '11' and position le 5426943 and position ge 5026943&build=GRCh38");
    expect(urls[2]).toBe("https://portal.test/api/v1/annotation/gwascatalog/results/?format=objects&sort=pos&filter=chrom eq '11' and pos ge 5026943 and pos le 5426943&build=GRCh38");
  });

  it("answer from memory the second time, and share a request in flight", async () => {
    const fetchMock = fakeFetch(() => json({ data: [] }));
    const [a, b] = await Promise.all([portalGenes(window, { config, fetch: fetchMock }), portalGenes(window, { config, fetch: fetchMock })]);
    await portalGenes(window, { config, fetch: fetchMock });
    expect(a.status).toBe("ok");
    expect(b).toBe(a);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("remember an outage for half a minute, then ask again", async () => {
    let now = 1_000;
    const fetchMock = fakeFetch(() => new Response("down", { status: 503 }));
    const deps = { config, fetch: fetchMock, now: () => now };
    expect(await portalRecomb(window, deps)).toEqual({ status: "unavailable", reason: "http" });
    await portalRecomb(window, deps);
    expect(fetchMock).toHaveBeenCalledOnce();
    now += 31_000;
    await portalRecomb(window, deps);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("name what went wrong", async () => {
    const timeout = fakeFetch(() => { throw Object.assign(new Error("slow"), { name: "TimeoutError" }); });
    expect(await portalGenes(window, { config, fetch: timeout })).toEqual({ status: "unavailable", reason: "timeout" });
    clearPortalCache();
    const network = fakeFetch(() => { throw new TypeError("fetch failed"); });
    expect(await portalGenes(window, { config, fetch: network })).toEqual({ status: "unavailable", reason: "network" });
    clearPortalCache();
    const garbage = fakeFetch(() => new Response("<html>", { status: 200 }));
    expect(await portalGenes(window, { config, fetch: garbage })).toEqual({ status: "unavailable", reason: "invalid" });
    clearPortalCache();
    const wrongShape = fakeFetch(() => json({ data: "x" }));
    expect(await portalGenes(window, { config, fetch: wrongShape })).toEqual({ status: "unavailable", reason: "invalid" });
  });

  it("refuse a response that declares itself enormous", async () => {
    const huge = fakeFetch(() => json({ data: [] }, { headers: { "content-length": String(50 * 1024 * 1024) } }));
    expect(await portalGenes(window, { config, fetch: huge })).toEqual({ status: "unavailable", reason: "invalid" });
  });

  it("make no request at all when the operator has turned the portal off", async () => {
    const fetchMock = fakeFetch(() => json({ data: [] }));
    const off = { ...config, enabled: false };
    expect(await portalGenes(window, { config: off, fetch: fetchMock })).toEqual({ status: "unavailable", reason: "disabled" });
    expect(await portalCatalog(window, { config: off, fetch: fetchMock })).toEqual({ status: "unavailable", reason: "disabled" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never put a malformed window into a URL", async () => {
    const fetchMock = fakeFetch(() => json({ data: [] }));
    for (const bad of [{ chrom: "11'; drop", start: 1, end: 10 }, { chrom: "11", start: 0, end: 10 }, { chrom: "11", start: 10, end: 5 }, { chrom: "11", start: 1.5, end: 10 }]) {
      expect(await portalGenes(bad, { config, fetch: fetchMock })).toEqual({ status: "unavailable", reason: "invalid" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("portalLd", () => {
  const page = (variant2: string[], position2: number[], correlation: Array<number | null>, next: string | null = null) =>
    json({ data: { variant2, position2, correlation, variant1: [], chromosome1: [], position1: [], chromosome2: [] }, error: null, next });
  const input = { window, pop: "SAS" as const, panelVariants: ["11:5226943_C/T", "11:5226943_T/C"] as const };

  it("asks the 1000G-FRZ09 panel for signed correlation=r, deriving r² = r * r while preserving signedR and variant1", async () => {
    const fetchMock = fakeFetch(() =>
      json({
        data: {
          variant1: ["11:5226943_C/T"],
          variant2: ["11:5226900_A/G"],
          position2: [5226900],
          correlation: [-0.6],
          chromosome1: ["11"],
          position1: [5226943],
          chromosome2: ["11"],
        },
        error: null,
        next: null,
      }),
    );
    const result = await portalLd(input, { config, fetch: fetchMock });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.value.panel).toBe(LD_PANEL);
      expect(result.value.columns.variant1).toBe("11:5226943_C/T");
      expect(result.value.columns.metric).toBe("r");
      expect(result.value.columns.variant2).toEqual(["11:5226900_A/G"]);
      expect(result.value.columns.position2).toEqual([5226900]);
      expect(result.value.columns.signedR).toEqual([-0.6]);
      expect(result.value.columns.correlation[0]).toBeCloseTo(0.36, 12);
    }
    expect(decodeURIComponent(String(fetchMock.mock.calls[0][0]))).toBe(
      // The view is 5,026,943-5,426,943; the LD server is asked for the 100 kb grid around it.
      "https://ld.test/ld/genome_builds/GRCh38/references/1000G-FRZ09/populations/SAS/variants?correlation=r&variant=11:5226943_C/T&chrom=11&start=5000000&stop=5500000",
    );
  });

  it("retries with the alleles swapped when the server answers an empty 200 and records the matched swapped variant1", async () => {
    const fetchMock = fakeFetch((url) => (url.includes(encodeURIComponent("_T/C")) ? page(["11:1_A/G"], [1], [-0.5]) : page([], [], [])));
    const result = await portalLd(input, { config, fetch: fetchMock });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.value.columns.variant1).toBe("11:5226943_T/C");
      expect(result.value.columns.signedR).toEqual([-0.5]);
      expect(result.value.columns.correlation).toEqual([0.25]);
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("falls back cleanly to correlation=rsquare when upstream rejects correlation=r with HTTP 400 or returns an rsquare column", async () => {
    const fallbackHttp = fakeFetch((url) =>
      url.includes("correlation=r&")
        ? new Response("unsupported correlation=r", { status: 400 })
        : page(["11:5226900_A/G"], [5226900], [0.42]),
    );
    const httpRes = await portalLd(input, { config, fetch: fallbackHttp });
    expect(httpRes).toEqual({
      status: "ok",
      value: {
        columns: {
          variant2: ["11:5226900_A/G"],
          position2: [5226900],
          correlation: [0.42],
          variant1: "11:5226943_C/T",
          metric: "rsquare",
        },
        panel: LD_PANEL,
      },
    });
    expect(fallbackHttp).toHaveBeenCalledTimes(2);
    expect(String(fallbackHttp.mock.calls[1][0])).toContain("correlation=rsquare&");

    clearPortalCache();
    const rsquareColumnMock = fakeFetch(() =>
      json({
        data: { variant2: ["11:5226900_A/G"], position2: [5226900], rsquare: [0.31] },
        error: null,
        next: null,
      }),
    );
    const colRes = await portalLd(input, { config, fetch: rsquareColumnMock });
    expect(colRes).toEqual({
      status: "ok",
      value: {
        columns: {
          variant2: ["11:5226900_A/G"],
          position2: [5226900],
          correlation: [0.31],
          variant1: "11:5226943_C/T",
          metric: "rsquare",
        },
        panel: LD_PANEL,
      },
    });
  });

  it("says the reference is not in the panel when neither orientation finds it, and remembers that", async () => {
    const fetchMock = fakeFetch(() => page([], [], []));
    expect(await portalLd(input, { config, fetch: fetchMock })).toEqual({ status: "empty" });
    await portalLd(input, { config, fetch: fetchMock });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("follows the server's paging, including the absolute http:// links the real server writes, and stays on the configured origin", async () => {
    const calls: string[] = [];
    const fetchMock = fakeFetch((url) => {
      calls.push(url);
      return calls.length === 1 ? page(["11:1_A/G"], [1], [0.1], "http://ld.test/ld/next-page?token=abc") : page(["11:2_A/G"], [2], [0.2]);
    });
    const result = await portalLd(input, { config, fetch: fetchMock });
    expect(result).toMatchObject({ status: "ok", value: { columns: { position2: [1, 2] } } });
    // The link said http://; the request went to the configured https:// origin, not down a scheme.
    expect(calls[1]).toBe("https://ld.test/ld/next-page?token=abc");
  });

  it("is unavailable, not a part of the panel passed off as the panel, when a next page may not be followed", async () => {
    for (const next of ["https://evil.test/steal", "https://ld.test/elsewhere/page", "https://ld.test:8443/ld/page", "http://["]) {
      clearPortalCache();
      const fetchMock = fakeFetch(() => page(["11:1_A/G"], [1], [0.1], next));
      expect(await portalLd(input, { config, fetch: fetchMock })).toEqual({ status: "unavailable", reason: "invalid" });
      expect(fetchMock).toHaveBeenCalledOnce();
    }
  });

  it("is unavailable when the answer runs past the pages a window can need", async () => {
    const fetchMock = fakeFetch(() => page(["11:1_A/G"], [1], [0.1], "https://ld.test/ld/more"));
    expect(await portalLd(input, { config, fetch: fetchMock })).toEqual({ status: "unavailable", reason: "invalid" });
    expect(fetchMock).toHaveBeenCalledTimes(8);
  });

  it("asks for an indel reference without trying its twin", async () => {
    const fetchMock = fakeFetch(() => page([], [], []));
    expect(await portalLd({ ...input, panelVariants: ["11:5226943_TCGTCCC/T"] }, { config, fetch: fetchMock })).toEqual({ status: "empty" });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("keeps a null r as null in both signedR and derived r², for the join to skip", async () => {
    const fetchMock = fakeFetch(() => page(["11:1_A/G", "11:2_A/G"], [1, 2], [null, -0.5]));
    const result = await portalLd(input, { config, fetch: fetchMock });
    expect(result).toMatchObject({ status: "ok", value: { columns: { signedR: [null, -0.5], correlation: [null, 0.25] } } });
  });

  it("is unavailable, not empty, when the server is down or answers nonsense", async () => {
    expect(await portalLd(input, { config, fetch: fakeFetch(() => new Response("", { status: 500 })) })).toEqual({ status: "unavailable", reason: "http" });
    clearPortalCache();
    expect(await portalLd(input, { config, fetch: fakeFetch(() => json({ data: { variant2: ["x"], position2: [], correlation: [] } })) })).toEqual({ status: "unavailable", reason: "invalid" });
  });

  it("makes no request when the portal is off", async () => {
    const fetchMock = fakeFetch(() => page([], [], []));
    expect(await portalLd(input, { config: { ...config, enabled: false }, fetch: fetchMock })).toEqual({ status: "unavailable", reason: "disabled" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("snapLdWindow and ldNextLink", () => {
  it("widens a window outward to the 100 kb grid, within the chromosome", () => {
    expect(snapLdWindow({ chrom: "11", start: 5_026_943, end: 5_426_943 })).toEqual({ chrom: "11", start: 5_000_000, end: 5_500_000 });
    expect(snapLdWindow({ chrom: "11", start: 1, end: 50 })).toEqual({ chrom: "11", start: 1, end: 100_000 });
    expect(snapLdWindow({ chrom: "11", start: 134_000_001, end: 135_086_000 }).end).toBe(135_086_622);
    // Two views of one cell are one window.
    expect(snapLdWindow({ chrom: "11", start: 5_000_001, end: 5_099_999 })).toEqual(snapLdWindow({ chrom: "11", start: 5_040_000, end: 5_060_000 }));
  });

  const base = new URL("https://portaldev.test/ld/");
  it("rebuilds a next link the server may follow on the configured origin, whatever scheme it was written in", () => {
    expect(ldNextLink("http://portaldev.test/ld/genome_builds/x?page=2", base)).toBe("https://portaldev.test/ld/genome_builds/x?page=2");
    expect(ldNextLink("/ld/genome_builds/x?page=2", base)).toBe("https://portaldev.test/ld/genome_builds/x?page=2");
  });

  it("refuses another host, another port, a path outside the LD service, and anything unreadable", () => {
    expect(ldNextLink("https://evil.test/ld/x", base)).toBeNull();
    expect(ldNextLink("https://portaldev.test:8443/ld/x", base)).toBeNull();
    expect(ldNextLink("https://portaldev.test/admin", base)).toBeNull();
    expect(ldNextLink("http://[", base)).toBeNull();
  });
});

describe("what the portal client asks of the network", () => {
  const ok = () => json({ data: [] });

  it("never follows a redirect, never uses a cache, and gives every request a timeout", async () => {
    const fetchMock = fakeFetch(ok);
    await portalGenes(window, { config, fetch: fetchMock });
    expect(fetchMock).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ redirect: "error", cache: "no-store", signal: expect.any(AbortSignal) }));
  });

  it("gives the timeout it names: 8 seconds, and 20 for the LD server", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await portalGenes(window, { config, fetch: fakeFetch(ok) });
    expect(timeout).toHaveBeenLastCalledWith(8_000);
    await portalLd({ window, pop: "SAS", panelVariants: ["11:1_A/G"] }, { config, fetch: fakeFetch(() => json({ data: { variant2: [], position2: [], correlation: [] } })) });
    expect(timeout).toHaveBeenLastCalledWith(20_000);
  });

  it("calls a request that outlives its timeout a timeout", async () => {
    const controller = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    const hangs = vi.fn((_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
    })) as unknown as typeof fetch;
    const answer = portalGenes(window, { config, fetch: hangs });
    controller.abort(Object.assign(new Error("The operation timed out."), { name: "TimeoutError" }));
    expect(await answer).toEqual({ status: "unavailable", reason: "timeout" });
  });

  it("classifies a body-stream AbortError or TimeoutError as timeout rather than invalid", async () => {
    for (const errName of ["AbortError", "TimeoutError"] as const) {
      clearPortalCache();
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.error(Object.assign(new Error("stream timed out"), { name: errName }));
        },
      });
      const response = new Response(stream, { status: 200, headers: { "content-type": "application/json" } });
      expect(await portalGenes(window, { config, fetch: fakeFetch(() => response) })).toEqual({ status: "unavailable", reason: "timeout" });
    }
  });

  it("fails closed without fetching when build is explicitly null", async () => {
    const fetchMock = fakeFetch(ok);
    expect(await portalGenes(window, { config, fetch: fetchMock, build: null })).toEqual({ status: "unavailable", reason: "disabled" });
    expect(await portalLd({ window, pop: "SAS", panelVariants: ["11:5226943_C/T"], build: null }, { config, fetch: fetchMock })).toEqual({ status: "unavailable", reason: "disabled" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("logs a failure once, with what failed and not the window it was for", async () => {
    await portalGenes(window, { config, fetch: fakeFetch(() => new Response("down", { status: 503 })) });
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith("[region] portal http: https://portal.test/api/v1/annotation/genes/");
  });

  it("stops reading a body that is longer than the cap instead of buffering all of it first", async () => {
    let pulled = 0;
    const endless = new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(1024 * 1024));
      },
    }), { status: 200 });
    expect(await portalGenes(window, { config, fetch: fakeFetch(() => endless) })).toEqual({ status: "unavailable", reason: "invalid" });
    // 12 MiB is the cap: a few chunks past it, not an unbounded read.
    expect(pulled).toBeLessThanOrEqual(15);
  });

  it("reads a body that has no stream, and counts its size in bytes, not in characters", async () => {
    const wide = { data: [], note: "é".repeat(7 * 1024 * 1024) };
    expect(await portalGenes(window, { config, fetch: fakeFetch(() => json(wide)) })).toEqual({ status: "unavailable", reason: "invalid" });
  });

  it("never asks for a window that starts past the end of its chromosome", async () => {
    const fetchMock = fakeFetch(ok);
    expect(await portalGenes({ chrom: "11", start: 200_000_000, end: 200_100_000 }, { config, fetch: fetchMock })).toEqual({ status: "unavailable", reason: "invalid" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("the portal cache", () => {
  const empty = () => json({ data: { variant2: [], position2: [], correlation: [] } });
  const ldInput = (over: Partial<{ start: number; end: number; pop: "SAS" | "EUR"; variant: string }> = {}) => ({
    window: { chrom: "11", start: over.start ?? 5_026_943, end: over.end ?? 5_426_943 },
    pop: over.pop ?? ("SAS" as const),
    panelVariants: [over.variant ?? "11:5226943_C/T"],
  });

  it("answers an LD request once for views inside the same grid cell, and once more for each population, reference or cell", async () => {
    const fetchMock = fakeFetch(empty);
    const deps = { config, fetch: fetchMock };
    await portalLd(ldInput(), deps);
    await portalLd(ldInput({ start: 5_040_000, end: 5_460_000 }), deps);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await portalLd(ldInput({ pop: "EUR" }), deps);
    await portalLd(ldInput({ variant: "11:5226944_C/T" }), deps);
    await portalLd(ldInput({ end: 5_560_000 }), deps);
    await portalLd(ldInput({ start: 4_900_000 }), deps);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("shares a single LD cache entry regardless of panelVariants allele order", async () => {
    const fetchMock = fakeFetch(() =>
      json({
        data: {
          variant1: ["11:5226943_C/T"],
          variant2: ["11:5226900_A/G"],
          position2: [5226900],
          correlation: [0.6],
        },
        error: null,
        next: null,
      }),
    );
    const deps = { config, fetch: fetchMock };
    const first = await portalLd(
      { window, pop: "EUR", panelVariants: ["11:5226943_C/T", "11:5226943_T/C"] },
      deps,
    );
    const second = await portalLd(
      { window, pop: "EUR", panelVariants: ["11:5226943_T/C", "11:5226943_C/T"] },
      deps,
    );
    expect(first.status).toBe("ok");
    expect(second).toBe(first);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("keeps LD under a budget of its own, and the small layers under theirs, so neither evicts the other", async () => {
    const fetchMock = fakeFetch(empty);
    const deps = { config, fetch: fetchMock };
    await portalRecomb(window, { config, fetch: fakeFetch(() => json({ data: { position: [1], recomb_rate: [1] } })) });
    await portalLd(ldInput({ start: 1_000_001, end: 1_050_000 }), deps);
    // 32 more LD windows push the first out of its budget...
    for (let i = 1; i <= 32; i += 1) await portalLd(ldInput({ start: 1_000_001 + i * 100_000, end: 1_050_000 + i * 100_000 }), deps);
    const before = fetchMock.mock.calls.length;
    await portalLd(ldInput({ start: 1_000_001, end: 1_050_000 }), deps);
    expect(fetchMock.mock.calls.length).toBe(before + 1);
    // ...and left the recombination answer where it was.
    const again = fakeFetch(() => json({ data: { position: [1], recomb_rate: [1] } }));
    await portalRecomb(window, { config, fetch: again });
    expect(again).not.toHaveBeenCalled();
  });

  it("holds the small layers to their own 400, and a flood of LD windows cannot evict them", async () => {
    const recomb = fakeFetch(() => json({ data: { position: [1], recomb_rate: [1] } }));
    await portalRecomb(window, { config, fetch: recomb });
    for (let i = 0; i < 40; i += 1) await portalLd(ldInput({ start: 100_001 + i * 100_000, end: 150_000 + i * 100_000 }), { config, fetch: fakeFetch(empty) });
    await portalRecomb(window, { config, fetch: recomb });
    expect(recomb).toHaveBeenCalledOnce();
  });

  it("puts a key it asks for again after it expired at the back of the queue, not in its old place at the front", async () => {
    let now = 1_000;
    const calls: string[] = [];
    const fetchMock = fakeFetch((url) => {
      calls.push(url);
      // The first window fails, so it is remembered for half a minute; the rest succeed and are kept for hours.
      return url.includes("start=1000000&") ? new Response("down", { status: 503 }) : empty();
    });
    const deps = { config, fetch: fetchMock, now: () => now };
    const cell = (i: number) => ldInput({ start: 1_000_000 + i * 100_000, end: 1_050_000 + i * 100_000 });
    for (let i = 0; i < 32; i += 1) await portalLd(cell(i), deps);
    now += 31_000;
    await portalLd(cell(0), deps); // expired: asked again, and now the newest, not the oldest
    await portalLd(cell(32), deps); // one more than fits: the OLDEST goes, which is the second window and not the first
    const asked = (cellIndex: number) => {
      calls.length = 0;
      return portalLd(cell(cellIndex), deps).then(() => calls.length);
    };
    expect(await asked(0)).toBe(0); // still there (it is a remembered failure, good for half a minute)
    expect(await asked(2)).toBe(0);
    expect(await asked(1)).toBe(1); // the one that was evicted
  });

  it("does not let a load that is still in flight expire and be asked for twice", async () => {
    let now = 1_000;
    let release: (response: Response) => void = () => {};
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => { release = resolve; })) as unknown as typeof fetch;
    const deps = { config, fetch: fetchMock, now: () => now };
    const first = portalRecomb(window, deps);
    now += 120_000;
    const second = portalRecomb(window, deps);
    release(json({ data: { position: [1], recomb_rate: [1] } }));
    await Promise.all([first, second]);
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});


describe("assembly and provider isolation", () => {
  it.each([portalGenes, portalRecomb, portalCatalog])("keeps annotation queries and cache entries in their requested assembly", async (load) => {
    const request = fakeFetch(() => json({ data: [] }));
    await load(window, { config, fetch: request, build: "GRCh37" });
    await load(window, { config, fetch: request, build: "GRCh38" });
    await load(window, { config, fetch: request, build: "GRCh37" });
    expect(request).toHaveBeenCalledTimes(2);
    expect(String(request.mock.calls[0][0])).toContain("build=GRCh37");
    expect(String(request.mock.calls[1][0])).toContain("build=GRCh38");
  });

  it("uses the correct LD panel and keeps mirror/build results separate", async () => {
    const request = fakeFetch(() => json({ data: { variant2: ["11:5226943_C/T"], position2: [5226943], correlation: [1] } }));
    const input = { window, pop: "EUR" as const, panelVariants: ["11:5226943_C/T"] };
    const older = await portalLd({ ...input, build: "GRCh37" }, { config, fetch: request });
    const newer = await portalLd({ ...input, build: "GRCh38" }, { config, fetch: request });
    await portalLd({ ...input, build: "GRCh38" }, { config: { ...config, ld: "https://mirror.test/ld/" }, fetch: request });
    expect(older).toMatchObject({ status: "ok", value: { panel: "1000G" } });
    expect(newer).toMatchObject({ status: "ok", value: { panel: "1000G-FRZ09" } });
    expect(request).toHaveBeenCalledTimes(3);
    expect(String(request.mock.calls[0][0])).toContain("/GRCh37/references/1000G/");
    expect(String(request.mock.calls[1][0])).toContain("/GRCh38/references/1000G-FRZ09/");
    expect(String(request.mock.calls[2][0])).toContain("https://mirror.test/");
  });

  it("clamps LD grid windows against the selected assembly", () => {
    const edge = { chrom: "1", start: 248_900_000, end: 249_000_000 };
    expect(snapLdWindow(edge, "GRCh38").end).toBe(248_956_422);
    expect(snapLdWindow(edge, "GRCh37").end).toBe(249_000_000);
  });
});
