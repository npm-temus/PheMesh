import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { PHEMESH_USER_AGENT } from "@/lib/pheweb/public-http";
import {
  clearLookupCache,
  clinvarCount,
  loadVariantLinks,
  lookupConfig,
  openTargetsPage,
  parseEsearchCount,
  parseOpenTargetsVariant,
  pubmedCount,
} from "@/features/variant-page/lookups";
import { NO_LINKS } from "@/features/variant-page/lookup-contracts";

const on = { enabled: true } as const;
/** The gate hands NCBI turns 0.45 s apart; the tests do not wait for them. */
const instant = async () => {};
const hbs = { chrom: "11", pos: 5227002, ref: "T", alt: "A" };

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });

type Call = { url: string; method: string; body: string | null; userAgent: string | null };

/** A fake that answers by database / endpoint, and records what it was asked. */
function fakeServices(answers: {
  clinvar?: () => Response;
  pubmed?: (rsid: string) => Response;
  openTargets?: (id: string) => Response;
}) {
  const calls: Call[] = [];
  const fake = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : null, userAgent: new Headers(init?.headers).get("user-agent") });
    if (url.includes("db=clinvar")) return (answers.clinvar ?? (() => json({ esearchresult: { count: "0" } })))();
    if (url.includes("db=pubmed")) return (answers.pubmed ?? (() => json({ esearchresult: { count: "0" } })))(new URL(url).searchParams.get("term")!);
    if (url.startsWith("https://api.platform.opentargets.org/")) {
      const id = JSON.parse(String(init?.body)).variables.id as string;
      return (answers.openTargets ?? (() => json({ data: { variant: null } })))(id);
    }
    throw new Error(`unexpected request: ${url}`);
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
  return { fake, calls };
}

let warn: MockInstance<typeof console.warn>;
beforeEach(() => {
  clearLookupCache();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => clearLookupCache());

describe("lookupConfig", () => {
  it("is on unless turned off, like the regional plot's portal", () => {
    expect(lookupConfig({}).enabled).toBe(true);
    expect(lookupConfig({ VARIANT_LOOKUPS_ENABLED: "true" }).enabled).toBe(true);
    expect(lookupConfig({ VARIANT_LOOKUPS_ENABLED: "off" }).enabled).toBe(false);
    expect(lookupConfig({ VARIANT_LOOKUPS_ENABLED: "0" }).enabled).toBe(false);
  });

  it("treats an unrecognised value as off, with a warning, because it is an egress control", () => {
    expect(lookupConfig({ VARIANT_LOOKUPS_ENABLED: "flase" }).enabled).toBe(false);
    expect(warn).toHaveBeenCalledWith('[variant] VARIANT_LOOKUPS_ENABLED="flase" is not true or false; variant lookups are OFF.');
  });
});

describe("parseEsearchCount", () => {
  it("reads NCBI's count, which is a string of digits", () => {
    expect(parseEsearchCount({ esearchresult: { count: "15" } })).toBe(15);
    expect(parseEsearchCount({ esearchresult: { count: "0" } })).toBe(0);
  });

  it.each([
    ["a number", { esearchresult: { count: 15 } }],
    ["a negative", { esearchresult: { count: "-1" } }],
    ["words", { esearchresult: { count: "many" } }],
    ["NCBI's error answer", { esearchresult: { ERROR: "Invalid db name" } }],
    ["no esearchresult", { header: {} }],
    ["an array", []],
    ["null", null],
  ])("refuses %s", (_label, body) => {
    expect(parseEsearchCount(body)).toBeNull();
  });
});

describe("parseOpenTargetsVariant", () => {
  it("is true for a variant the platform names back, false for null", () => {
    expect(parseOpenTargetsVariant({ data: { variant: { id: "11_5227002_T_A" } } }, "11_5227002_T_A")).toBe(true);
    expect(parseOpenTargetsVariant({ data: { variant: null } }, "11_5227002_T_A")).toBe(false);
  });

  it.each([
    ["another variant's id", { data: { variant: { id: "11_1_A_C" } } }],
    ["a GraphQL error", { errors: [{ message: "boom" }], data: null }],
    ["no variant field", { data: {} }],
    ["not an object", "ok"],
  ])("refuses %s", (_label, body) => {
    expect(parseOpenTargetsVariant(body, "11_5227002_T_A")).toBeNull();
  });
});

describe("clinvarCount and pubmedCount", () => {
  it("asks NCBI for the records at the position, in this site's build, with a one-record page", async () => {
    const { fake, calls } = fakeServices({ clinvar: () => json({ esearchresult: { count: "15" } }) });
    const outcome = await clinvarCount(hbs, { sleep: instant, fetch: fake, now: () => 0 });
    expect(outcome).toEqual({ status: "ok", value: 15 });
    const url = new URL(calls[0].url);
    expect(url.origin + url.pathname).toBe("https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      db: "clinvar",
      retmax: "1",
      retmode: "json",
      tool: "phemesh",
      term: "11[Chromosome] AND 5227002[Base Position for Assembly GRCh38]",
    });
  });

  it("asks PubMed about the rsID", async () => {
    const { fake, calls } = fakeServices({ pubmed: () => json({ esearchresult: { count: "22" } }) });
    expect(await pubmedCount("rs334", { sleep: instant, fetch: fake, now: () => 0 })).toEqual({ status: "ok", value: 22 });
    expect(new URL(calls[0].url).searchParams.get("term")).toBe("rs334");
    expect(new URL(calls[0].url).searchParams.get("db")).toBe("pubmed");
  });

  it("never builds a request from something that is not a chromosome and position, or an rsID", async () => {
    const { fake } = fakeServices({});
    const deps = { sleep: instant, fetch: fake, now: () => 0 };
    expect(await clinvarCount({ chrom: "chr11", pos: 5 }, deps)).toEqual({ status: "unavailable", reason: "invalid" });
    expect(await clinvarCount({ chrom: "11 OR 1", pos: 5 }, deps)).toEqual({ status: "unavailable", reason: "invalid" });
    expect(await clinvarCount({ chrom: "11", pos: 0 }, deps)).toEqual({ status: "unavailable", reason: "invalid" });
    expect(await pubmedCount("rs334 OR 1", deps)).toEqual({ status: "unavailable", reason: "invalid" });
    expect(await pubmedCount("334", deps)).toEqual({ status: "unavailable", reason: "invalid" });
    expect(fake).not.toHaveBeenCalled();
  });
});

describe("openTargetsPage", () => {
  it("asks the platform's GraphQL API for the variant by its GRCh38 id", async () => {
    const { fake, calls } = fakeServices({ openTargets: (id) => json({ data: { variant: { id } } }) });
    expect(await openTargetsPage(hbs, { sleep: instant, fetch: fake, now: () => 0 })).toEqual({ status: "ok", value: "11_5227002_T_A" });
    expect(calls[0].method).toBe("POST");
    expect(JSON.parse(calls[0].body!)).toEqual({ query: "query($id:String!){variant(variantId:$id){id}}", variables: { id: "11_5227002_T_A" } });
  });

  it("answers null for a variant the platform does not have", async () => {
    const { fake } = fakeServices({});
    expect(await openTargetsPage(hbs, { sleep: instant, fetch: fake, now: () => 0 })).toEqual({ status: "ok", value: null });
  });

  it("does not ask about a variant the platform could not hold", async () => {
    const { fake } = fakeServices({});
    const deps = { sleep: instant, fetch: fake, now: () => 0 };
    for (const variant of [
      { chrom: "MT", pos: 100, ref: "A", alt: "G" },
      { chrom: "11", pos: 100, ref: "", alt: "G" },
      { chrom: "11", pos: 100, ref: "A", alt: "<DEL>" },
      { chrom: "11", pos: 100, ref: "A".repeat(150), alt: "G".repeat(150) },
    ]) {
      expect(await openTargetsPage(variant, deps)).toEqual({ status: "ok", value: null });
    }
    expect(fake).not.toHaveBeenCalled();
  });

  it("is unavailable, not 'no page', when the answer is a GraphQL error", async () => {
    const { fake } = fakeServices({ openTargets: () => json({ errors: [{ message: "boom" }], data: null }) });
    expect(await openTargetsPage(hbs, { sleep: instant, fetch: fake, now: () => 0 })).toEqual({ status: "unavailable", reason: "invalid" });
  });
});

describe("loadVariantLinks", () => {
  const input = { variant: hbs, rsids: ["rs334"] };

  it("collects what each service knows", async () => {
    const { fake } = fakeServices({
      clinvar: () => json({ esearchresult: { count: "15" } }),
      pubmed: () => json({ esearchresult: { count: "22" } }),
      openTargets: (id) => json({ data: { variant: { id } } }),
    });
    expect(await loadVariantLinks(input, { sleep: instant, fetch: fake, config: on })).toEqual({
      clinvar: { count: 15 },
      pubmed: [{ rsid: "rs334", count: 22 }],
      openTargets: { id: "11_5227002_T_A" },
    });
  });

  it("leaves out a lookup that found nothing, as the old page did", async () => {
    const { fake } = fakeServices({});
    expect(await loadVariantLinks(input, { sleep: instant, fetch: fake, config: on })).toEqual(NO_LINKS);
  });

  it("leaves out a lookup that failed and still reports the others", async () => {
    const { fake } = fakeServices({
      clinvar: () => new Response("rate limited", { status: 429 }),
      pubmed: () => json({ esearchresult: { count: "3" } }),
    });
    const links = await loadVariantLinks(input, { sleep: instant, fetch: fake, config: on });
    expect(links.clinvar).toBeNull();
    expect(links.pubmed).toEqual([{ rsid: "rs334", count: 3 }]);
  });

  it("asks nothing at all when the switch is off", async () => {
    const { fake } = fakeServices({});
    expect(await loadVariantLinks(input, { sleep: instant, fetch: fake, config: { enabled: false } })).toEqual(NO_LINKS);
    expect(fake).not.toHaveBeenCalled();
  });

  it("asks about each rsID once, three at most, and never about something that is not one", async () => {
    const { fake, calls } = fakeServices({ pubmed: () => json({ esearchresult: { count: "1" } }) });
    const links = await loadVariantLinks(
      { variant: hbs, rsids: ["rs1", "rs1", "rs2", "rs3", "rs4", "not-an-rsid", "rs5 OR 1"] },
      { sleep: instant, fetch: fake, config: on },
    );
    expect(links.pubmed.map((entry) => entry.rsid)).toEqual(["rs1", "rs2", "rs3"]);
    expect(calls.filter((call) => call.url.includes("db=pubmed"))).toHaveLength(3);
  });

  it("remembers an answer, so a second reader of the same variant costs no request", async () => {
    const { fake } = fakeServices({ clinvar: () => json({ esearchresult: { count: "2" } }) });
    await loadVariantLinks(input, { sleep: instant, fetch: fake, config: on });
    const asked = fake.mock.calls.length;
    await loadVariantLinks(input, { sleep: instant, fetch: fake, config: on });
    expect(fake.mock.calls.length).toBe(asked);
  });

  it("shares one request between readers who ask while it is still in flight", async () => {
    let release!: (response: Response) => void;
    const held = new Promise<Response>((resolve) => (release = resolve));
    const { fake } = fakeServices({});
    const slow = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => (String(input).includes("db=clinvar") ? held : fake(input, init))) as unknown as typeof fetch;
    const first = loadVariantLinks(input, { sleep: instant, fetch: slow, config: on });
    const second = loadVariantLinks(input, { sleep: instant, fetch: slow, config: on });
    release(json({ esearchresult: { count: "4" } }));
    expect((await first).clinvar).toEqual({ count: 4 });
    expect((await second).clinvar).toEqual({ count: 4 });
    expect((slow as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(([url]) => String(url).includes("db=clinvar"))).toHaveLength(1);
  });

  it("remembers a failure for half a minute, then asks again", async () => {
    let clock = 0;
    let answer: () => Response = () => new Response("down", { status: 503 });
    const { fake } = fakeServices({ clinvar: () => answer() });
    const deps = { sleep: instant, fetch: fake, config: on, now: () => clock };
    expect((await loadVariantLinks(input, deps)).clinvar).toBeNull();
    const asked = () => (fake as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(([url]) => String(url).includes("db=clinvar")).length;
    expect(asked()).toBe(1);
    clock = 29_000;
    await loadVariantLinks(input, deps);
    expect(asked()).toBe(1);
    answer = () => json({ esearchresult: { count: "9" } });
    clock = 31_000;
    expect((await loadVariantLinks(input, deps)).clinvar).toEqual({ count: 9 });
    expect(asked()).toBe(2);
  });

  it("logs a failure without the query, which names the variant", async () => {
    const { fake } = fakeServices({ clinvar: () => new Response("down", { status: 503 }) });
    await loadVariantLinks(input, { sleep: instant, fetch: fake, config: on });
    const lines = warn.mock.calls.map((call) => String(call[0]));
    expect(lines).toContain("[variant] lookup http 503: https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi");
    expect(lines.join("\n")).not.toContain("5227002");
  });

  it("names the application on every request, because Open Targets' gateway refuses Node's default User-Agent", async () => {
    const { fake, calls } = fakeServices({
      clinvar: () => json({ esearchresult: { count: "1" } }),
      pubmed: () => json({ esearchresult: { count: "1" } }),
      openTargets: (id) => json({ data: { variant: { id } } }),
    });
    await loadVariantLinks(input, { sleep: instant, fetch: fake, config: on });
    expect(calls).toHaveLength(3);
    for (const call of calls) expect(call.userAgent).toBe(PHEMESH_USER_AGENT);
  });

  it("treats a network error as unavailable, not as a crash", async () => {
    const fake = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await loadVariantLinks(input, { sleep: instant, fetch: fake, config: on })).toEqual(NO_LINKS);
  });

  it("cancels and rejects oversized chunked responses without a Content-Length header", async () => {
    const encoder = new TextEncoder();
    let chunksPulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled += 1;
        controller.enqueue(encoder.encode("a".repeat(64 * 1024)));
      },
    });
    const fake = vi.fn(async () => new Response(stream, { status: 200 })) as unknown as typeof fetch;
    const outcome = await clinvarCount(hbs, { fetch: fake, now: () => 0, sleep: instant });
    expect(outcome).toEqual({ status: "unavailable", reason: "invalid" });
    expect(chunksPulled).toBeLessThanOrEqual(6);
  });
});

describe("NCBI's turn", () => {
  const rsids = ["rs1", "rs2", "rs3"];
  const counting = () => {
    const sleeps: number[] = [];
    return { sleeps, sleep: async (ms: number) => void sleeps.push(ms) };
  };

  it("spaces NCBI's requests 0.45 s apart, so the four of one page view stay under three a second", async () => {
    const { fake } = fakeServices({});
    const { sleeps, sleep } = counting();
    await loadVariantLinks({ variant: hbs, rsids }, { fetch: fake, config: on, now: () => 0, sleep });
    // ClinVar and three PubMed lookups: the first goes at once, the others take the next three turns.
    expect(sleeps.sort((a, b) => a - b)).toEqual([450, 900, 1350]);
  });

  it("takes no turn for Open Targets, for a request it did not need to make, or for an answer it remembered", async () => {
    const { fake } = fakeServices({});
    const { sleeps, sleep } = counting();
    const deps = { fetch: fake, config: on, now: () => 0, sleep };
    await loadVariantLinks({ variant: hbs, rsids: [] }, deps);
    expect(sleeps).toEqual([]);
    await loadVariantLinks({ variant: hbs, rsids }, deps);
    const after = sleeps.length;
    await loadVariantLinks({ variant: hbs, rsids }, deps);
    expect(sleeps.length).toBe(after);
  });

  it("does not queue for more than five seconds: past that a lookup is dropped, not delayed", async () => {
    const { fake } = fakeServices({});
    const deps = { fetch: fake, now: () => 0, sleep: instant };
    const outcomes = await Promise.all(Array.from({ length: 15 }, (_, i) => clinvarCount({ chrom: "1", pos: i + 1 }, deps)));
    // Turns are 0.45 s apart: the twelfth waits 4.95 s, the thirteenth would wait 5.4 s.
    expect(outcomes.filter((outcome) => outcome.status === "ok")).toHaveLength(12);
    expect(outcomes.filter((outcome) => outcome.status === "unavailable" && outcome.reason === "busy")).toHaveLength(3);
    expect(fake).toHaveBeenCalledTimes(12);
    expect(warn).toHaveBeenCalledWith("[variant] lookup busy: https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi");
  });

  it("lets the queue drain: a turn comes again once the clock has passed the last one", async () => {
    const { fake } = fakeServices({});
    let clock = 0;
    const { sleeps, sleep } = counting();
    const deps = { fetch: fake, now: () => clock, sleep };
    await clinvarCount({ chrom: "1", pos: 1 }, deps);
    await clinvarCount({ chrom: "1", pos: 2 }, deps);
    expect(sleeps).toEqual([450]);
    clock = 10_000;
    await clinvarCount({ chrom: "1", pos: 3 }, deps);
    expect(sleeps).toEqual([450]);
  });
});

describe("a 429 from NCBI", () => {
  const rateLimited = () => new Response('{"error":"API rate limit exceeded"}', { status: 429 });

  it("is tried once more after the one-second window, and the retry's answer is used", async () => {
    let asked = 0;
    const sleeps: number[] = [];
    const { fake } = fakeServices({ clinvar: () => (++asked === 1 ? rateLimited() : json({ esearchresult: { count: "5" } })) });
    const outcome = await clinvarCount(hbs, { fetch: fake, now: () => 0, sleep: async (ms) => void sleeps.push(ms) });
    expect(outcome).toEqual({ status: "ok", value: 5 });
    expect(asked).toBe(2);
    expect(sleeps).toContain(1000);
  });

  it("takes another turn for the retry, so it is spaced like any other request", async () => {
    let asked = 0;
    const sleeps: number[] = [];
    const { fake } = fakeServices({ clinvar: () => (++asked === 1 ? rateLimited() : json({ esearchresult: { count: "5" } })) });
    // The clock is frozen, so the first attempt's turn (the queue now stands at 0.45 s) is still ahead of the retry.
    await clinvarCount(hbs, { fetch: fake, now: () => 0, sleep: async (ms) => void sleeps.push(ms) });
    expect(sleeps.sort((a, b) => a - b)).toEqual([450, 1000]);
  });

  it("is given up on after one retry, and left out", async () => {
    const { fake } = fakeServices({ clinvar: () => rateLimited() });
    expect(await clinvarCount(hbs, { fetch: fake, now: () => 0, sleep: instant })).toEqual({ status: "unavailable", reason: "http" });
    expect(fake).toHaveBeenCalledTimes(2);
  });

  it("is the only failure that is retried", async () => {
    const { fake } = fakeServices({ clinvar: () => new Response("down", { status: 503 }) });
    expect(await clinvarCount(hbs, { fetch: fake, now: () => 0, sleep: instant })).toEqual({ status: "unavailable", reason: "http" });
    expect(fake).toHaveBeenCalledTimes(1);
  });
});

describe("cache retention and AbortSignal handling", () => {
  it("stores settled plain values in the cache and clears the inflight map after settlement", async () => {
    const { fake } = fakeServices({ clinvar: () => json({ esearchresult: { count: "7" } }) });
    expect(await clinvarCount(hbs, { fetch: fake, now: () => 0, sleep: instant })).toEqual({ status: "ok", value: 7 });

    const pinned = (globalThis as Record<symbol, unknown>)[Symbol.for("pheweb.variant-lookups-cache")] as {
      entries: Map<string, { expires: number; value: unknown }>;
      inflight: Map<string, unknown>;
    };
    expect(pinned.inflight.size).toBe(0);
    expect(pinned.entries.size).toBe(1);
    const [entry] = pinned.entries.values();
    expect(entry.value).toEqual({ status: "ok", value: 7 });
    expect(entry.value instanceof Promise).toBe(false);
  });

  it("skips NCBI turns and fetches when signal is already aborted", async () => {
    const { fake } = fakeServices({ clinvar: () => json({ esearchresult: { count: "7" } }) });
    const sleeps: number[] = [];
    const controller = new AbortController();
    controller.abort();

    const result = await loadVariantLinks(
      { variant: hbs, rsids: ["rs1", "rs2"] },
      { fetch: fake, config: on, now: () => 0, sleep: async (ms) => void sleeps.push(ms), signal: controller.signal },
    );
    expect(result).toEqual(NO_LINKS);
    expect(fake).not.toHaveBeenCalled();
    expect(sleeps).toEqual([]);

    // The NCBI queue was not advanced by the aborted request, so the next real request runs without waiting.
    const next = await clinvarCount(hbs, { fetch: fake, now: () => 0, sleep: async (ms) => void sleeps.push(ms) });
    expect(next).toEqual({ status: "ok", value: 7 });
    expect(sleeps).toEqual([]);
  });

  it("cancels an in-flight lookup without caching a failure when its only caller aborts", async () => {
    let seenSignal: AbortSignal | null | undefined;
    let calls = 0;
    const fake = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1;
      seenSignal = init?.signal;
      if (calls === 1) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
        });
      }
      return Promise.resolve(json({ esearchresult: { count: "11" } }));
    }) as unknown as typeof fetch;

    const controller = new AbortController();
    const pending = clinvarCount(hbs, { fetch: fake, now: () => 0, sleep: instant, signal: controller.signal });
    await vi.waitFor(() => expect(calls).toBe(1));
    controller.abort();
    expect(await pending).toEqual({ status: "unavailable", reason: "timeout" });
    expect(seenSignal?.aborted).toBe(true);

    // Subsequent request is not poisoned by the earlier cancellation.
    expect(await clinvarCount(hbs, { fetch: fake, now: () => 1_000, sleep: instant })).toEqual({ status: "ok", value: 11 });
    expect(calls).toBe(2);
  });

  it("keeps a shared in-flight lookup alive when one of two concurrent callers aborts", async () => {
    let release!: (response: Response) => void;
    const held = new Promise<Response>((resolve) => (release = resolve));
    const fake = vi.fn(() => held) as unknown as typeof fetch;

    const firstController = new AbortController();
    const first = clinvarCount(hbs, { fetch: fake, now: () => 0, sleep: instant, signal: firstController.signal });
    const second = clinvarCount(hbs, { fetch: fake, now: () => 0, sleep: instant });

    firstController.abort();
    expect(await first).toEqual({ status: "unavailable", reason: "timeout" });

    release(json({ esearchresult: { count: "19" } }));
    expect(await second).toEqual({ status: "ok", value: 19 });
    expect(fake).toHaveBeenCalledTimes(1);
  });
});

