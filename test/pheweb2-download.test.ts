import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { gzipSync } from "node:zlib";
import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { LOCAL_DATASET } from "@/lib/datasets";
import type { OpenSeries } from "@/lib/pheweb/full-series";

const fixture = vi.hoisted(() => ({ directory: "", opened: [] as OpenSeries[] }));
const file = () => path.join(fixture.directory, "trait.gz");
vi.mock("@/lib/pheweb/catalog", () => ({ phenocodeFor: (trait: string, ancestry: string) => trait === "trait" && ancestry === "group" ? "trait" : null }));
vi.mock("@/lib/pheweb/paths", () => ({
  getPhewebPaths: () => ({ root: fixture.directory }),
  seriesFiles: () => ({ data: file(), index: file() + ".tbi" }),
  localReleaseIdentity: () => ({ releaseId: "download-test", releaseKind: "live_fingerprint" }),
}));
vi.mock("@/lib/pheweb/local-dataset", () => ({ getLocalDataset: () => LOCAL_DATASET }));
vi.mock("@/lib/pheweb/pheweb2-api", async original => ({
  ...await original<typeof import("@/lib/pheweb/pheweb2-api")>(),
  resolvePheweb2Series: (trait: string, group: string) => ({ trait, ancestry: group, phenocode: "trait" }),
}));
vi.mock("@/lib/pheweb/full-series", async original => {
  const actual = await original<typeof import("@/lib/pheweb/full-series")>();
  return { ...actual, openFullSeries: vi.fn(async (trait: string, group: string) => {
    const opened = await actual.openFullSeries(trait, group, LOCAL_DATASET);
    if (opened) { vi.spyOn(opened.handle, "close"); fixture.opened.push(opened); }
    return opened;
  }) };
});
import { openFullSeries } from "@/lib/pheweb/full-series";
import { handlePheweb2Download } from "@/server/handlers/pheweb2-download";

const header = "#chrom\tpos\tref\talt\taf\tpval\tsebeta\tbeta\textra";
const row = (position: number, af: string, ref = "A", alt = "G") =>
  `1\t${position}\t${ref}\t${alt}\t${af}\t0.1\t0.01\t0.1\tβeta-${position}`;
const rows = [row(1, "0"), row(2, ".5"), row(3, "NA"), row(4, ".125"), row(5, ".25"), row(6, ".75"), row(7, ".375"), row(8, ".625"), row(9, ".3", "A", "AC"), row(10, ".2", "AT", "CG"), row(11, ".99")];
const text = [header, ...rows].join("\r\n");
const source = Buffer.concat([gzipSync(text.slice(0, 120)), gzipSync(text.slice(120))]);
const request = (query = "", headers: Record<string, string> = {}, signal?: AbortSignal) =>
  new NextRequest(`http://localhost/api/v1/phenotypes/trait/group/download${query ? "?" + query : ""}`, { headers, signal });

beforeEach(async () => {
  fixture.directory = await mkdtemp(path.join(os.tmpdir(), "pheweb2-download-"));
  fixture.opened.length = 0;
  Reflect.deleteProperty(globalThis, Symbol.for("pheweb.pheweb2-downloads.v1"));
  await writeFile(file(), source);
});
afterEach(async () => {
  vi.useRealTimers();
  await Promise.allSettled(fixture.opened.map(opened => opened.handle.close()));
  await rm(fixture.directory, { recursive: true, force: true });
});

describe("PheWeb2 complete-series downloads", () => {
  it("streams decompressed concatenated gzip members without changing rows or native fields, delegating HTTP compression to Next.js", async () => {
    const response = await handlePheweb2Download(request("", { "accept-encoding": "gzip" }), "trait", "group");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(text);
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("content-length")).toBeNull();
    expect(response.headers.get("content-type")).toContain("tab-separated-values");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("vary")).toBe("Cookie, Accept-Encoding");
    expect(response.headers.get("x-pheweb-series-identity")).toMatch(/^series-v1-/);
    expect(fixture.opened[0].handle.close).toHaveBeenCalledOnce();
  });

  it("decompresses unfiltered TSV exactly, retaining zero, half-frequency and missing AF rows", async () => {
    const response = await handlePheweb2Download(request("min_maf=0&max_maf=.5&indel=both"), "trait", "group");
    expect(await response.text()).toBe(text);
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("content-length")).toBeNull();
  });

  it("uses inclusive derived-MAF bounds across the full file and preserves CRLF, Unicode and all columns", async () => {
    const response = await handlePheweb2Download(request("min_maf=.125&max_maf=.375"), "trait", "group");
    expect(await response.text()).toBe([header, rows[3], rows[4], rows[5], rows[6], rows[7], rows[8], rows[9], ""].join("\r\n"));
    expect(response.headers.get("x-pheweb-download-scope")).toBe("complete_supplied_series");
  });

  it("classifies indels by length change (ref.length !== alt.length), keeping MNVs non-indel", async () => {
    const response = await handlePheweb2Download(request("indel=true"), "trait", "group");
    expect(await response.text()).toBe([header, rows[8], ""].join("\r\n"));
    const snvs = await handlePheweb2Download(request("indel=false&min_maf=.125&max_maf=.375"), "trait", "group");
    expect(await snvs.text()).toBe([header, rows[3], rows[4], rows[5], rows[6], rows[7], rows[9], ""].join("\r\n"));
  });

  it("emits plain UTF-8 filtered output even when gzip is accepted so Next.js compresses once at the transport layer", async () => {
    const response = await handlePheweb2Download(request("min_maf=.125&max_maf=.375", { "accept-encoding": "br, gzip;q=.7" }), "trait", "group");
    expect(await response.text()).toBe([header, rows[3], rows[4], rows[5], rows[6], rows[7], rows[8], rows[9], ""].join("\r\n"));
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("content-length")).toBeNull();
    expect(response.headers.get("vary")).toBe("Cookie, Accept-Encoding");
  });

  it("keeps filtered chunks bounded when a native Unicode field spans many decompression chunks", async () => {
    const large = header + "\n" + row(5, ".25") + "β".repeat(100_000);
    await writeFile(file(), gzipSync(large));
    const response = await handlePheweb2Download(request("min_maf=.1"), "trait", "group");
    const reader = response.body!.getReader(), chunks: Uint8Array[] = [];
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      expect(next.value.byteLength).toBeLessThanOrEqual(64 * 1024);
      chunks.push(next.value);
    }
    expect(Buffer.concat(chunks).toString()).toBe(large);
  });

  it("honors an explicit gzip exclusion over wildcard acceptance", async () => {
    const response = await handlePheweb2Download(request("", { "accept-encoding": "gzip;q=0, *;q=1" }), "trait", "group");
    expect(await response.text()).toBe(text);
    expect(response.headers.get("content-encoding")).toBeNull();
  });

  it("rejects a missing AF column before returning a filtered download and closes its handle", async () => {
    await writeFile(file(), gzipSync("chrom\tpos\tref\talt\tpval\n1\t1\tA\tG\t.1\n"));
    await expect(handlePheweb2Download(request("min_maf=.1"), "trait", "group"))
      .rejects.toMatchObject({ status: 422, code: "source_invalid" });
    expect(fixture.opened[0].handle.close).toHaveBeenCalledOnce();
  });

  it.each([header + "\taf", header + "\t"])("rejects duplicate or empty native field names before filtering (%s)", async badHeader => {
    await writeFile(file(), gzipSync(badHeader + "\n"));
    await expect(handlePheweb2Download(request("min_maf=.1"), "trait", "group"))
      .rejects.toMatchObject({ status: 422, code: "source_invalid" });
    expect(fixture.opened[0].handle.close).toHaveBeenCalledOnce();
  });

  it("terminates truncated sources and malformed filtered rows instead of completing partial files", async () => {
    await writeFile(file(), source.subarray(0, -8));
    const truncated = await handlePheweb2Download(request(), "trait", "group");
    await expect(truncated.text()).rejects.toThrow();
    expect(fixture.opened[0].handle.close).toHaveBeenCalledOnce();
    await writeFile(file(), gzipSync(header + "\n1\t1\tA\tG\tbad\t.1\t.01\t.1\textra\n"));
    const malformed = await handlePheweb2Download(request("min_maf=.1"), "trait", "group");
    await expect(malformed.text()).rejects.toThrow();
  });

  it("does not open cancelled requests and closes streams cancelled after opening", async () => {
    const controller = new AbortController(); controller.abort();
    expect((await handlePheweb2Download(request("", {}, controller.signal), "trait", "group")).status).toBe(499);
    expect(openFullSeries).not.toHaveBeenCalled();
    await writeFile(file(), gzipSync(randomBytes(400_000)));
    const response = await handlePheweb2Download(request("", { "accept-encoding": "gzip" }), "trait", "group");
    await response.body!.cancel();
    await vi.waitFor(() => expect(fixture.opened[0].handle.close).toHaveBeenCalledOnce());
  });

  it("detects in-place source mutation during streaming", async () => {
    await writeFile(file(), gzipSync(randomBytes(4 * 1024 * 1024)));
    const response = await handlePheweb2Download(request("", { "accept-encoding": "gzip" }), "trait", "group");
    const reader = response.body!.getReader();
    expect((await reader.read()).value!.byteLength).toBeLessThanOrEqual(64 * 1024);
    await writeFile(file(), gzipSync(text + "changed"));
    await expect((async () => { while (!(await reader.read()).done) { /* Drain to the identity check. */ } })()).rejects.toThrow();
  });

  it("bounds concurrent filtered streams and releases slots after cancellation", async () => {
    await writeFile(file(), gzipSync(header + "\n" + (row(5, ".25") + "\n").repeat(100_000)));
    const one = await handlePheweb2Download(request("min_maf=.1"), "trait", "group");
    const two = await handlePheweb2Download(request("min_maf=.1"), "trait", "group");
    const busy = await handlePheweb2Download(request("min_maf=.1"), "trait", "group");
    expect(busy.status).toBe(503);
    expect(busy.headers.get("retry-after")).toBe("5");
    expect(await busy.json()).toMatchObject({ data: [], error: "service_busy" });
    await Promise.all([one.body!.cancel(), two.body!.cancel()]);
    await vi.waitFor(() => {
      const state = Reflect.get(globalThis, Symbol.for("pheweb.pheweb2-downloads.v1")) as { active: number };
      expect(state.active).toBe(0);
    });
    const next = await handlePheweb2Download(request("min_maf=.1"), "trait", "group");
    expect(next.status).toBe(200);
    await next.body!.cancel();
  });

  it("validates filters before opening a source", async () => {
    await expect(handlePheweb2Download(request("min_maf=.2&min_maf=.3"), "trait", "group"))
      .rejects.toMatchObject({ status: 400 });
    expect(openFullSeries).not.toHaveBeenCalled();
  });

  it("bounds unfiltered gunzip concurrency with standard /api/v1 503 JSON and releases slots", async () => {
    await writeFile(file(), gzipSync(header + "\n" + (row(5, ".25") + "\n").repeat(100_000)));
    const streams = await Promise.all(Array.from({ length: 4 }, () => handlePheweb2Download(request(), "trait", "group")));
    expect(streams.every((r) => r.status === 200)).toBe(true);
    const busy = await handlePheweb2Download(request(), "trait", "group");
    expect(busy.status).toBe(503);
    expect(busy.headers.get("retry-after")).toBe("5");
    expect(await busy.json()).toMatchObject({ data: [], error: "service_busy" });
    await Promise.all(streams.map((r) => r.body!.cancel()));
    await vi.waitFor(() => {
      const state = Reflect.get(globalThis, Symbol.for("pheweb.pheweb2-downloads.v1")) as { gunzipActive: number };
      expect(state.gunzipActive).toBe(0);
    });
  });

  it("short-circuits HEAD requests without running decompression pipelines or consuming filter slots", async () => {
    await writeFile(file(), Buffer.from("not-valid-gzip-at-all"));
    const headReq = new NextRequest("http://localhost/api/v1/phenotypes/trait/group/download?min_maf=.1", { method: "HEAD" });
    const response = await handlePheweb2Download(headReq, "trait", "group");
    expect(response.status).toBe(200);
    expect(response.body).toBeNull();
    expect(response.headers.get("x-pheweb-series-identity")).toMatch(/^series-v1-/);
    expect(fixture.opened[0].handle.close).toHaveBeenCalledOnce();
    const state = Reflect.get(globalThis, Symbol.for("pheweb.pheweb2-downloads.v1")) as { active: number; gunzipActive: number };
    expect(state).toEqual({ active: 0, gunzipActive: 0 });
  });

  it("translates pre-header gzip, source-changed, and timeout errors to 422, 409, and 504", async () => {
    await writeFile(file(), Buffer.from("not-a-gzip-stream"));
    await expect(handlePheweb2Download(request("min_maf=.1"), "trait", "group"))
      .rejects.toMatchObject({ status: 422, code: "source_invalid" });

    // Pre-header SeriesChangedError: first assertUnchanged passes before stream, second throws inside chunks().
    await writeFile(file(), source);
    let checks = 0;
    const { SeriesChangedError } = await import("@/lib/pheweb/full-series");
    vi.mocked(openFullSeries).mockImplementationOnce(async () => {
      const actual = await vi.importActual<typeof import("@/lib/pheweb/full-series")>("@/lib/pheweb/full-series");
      const opened = await actual.openFullSeries("trait", "group", LOCAL_DATASET);
      if (!opened) return null;
      vi.spyOn(opened.handle, "close");
      fixture.opened.push(opened);
      return {
        ...opened,
        assertUnchanged: async () => {
          checks += 1;
          if (checks >= 2) throw new SeriesChangedError("changed mid-header");
        },
      };
    });
    await expect(handlePheweb2Download(request("min_maf=.1"), "trait", "group"))
      .rejects.toMatchObject({ status: 409, code: "source_changed" });

    // Pre-header timeout maps to 504 query_timeout and releases slots.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let readStarted!: () => void;
    const readReached = new Promise<void>(resolve => { readStarted = resolve; });
    vi.mocked(openFullSeries).mockImplementationOnce(async () => {
      const actual = await vi.importActual<typeof import("@/lib/pheweb/full-series")>("@/lib/pheweb/full-series");
      const opened = await actual.openFullSeries("trait", "group", LOCAL_DATASET);
      if (!opened) return null;
      vi.spyOn(opened.handle, "close");
      vi.spyOn(opened.handle, "read").mockImplementationOnce(() => {
        readStarted();
        return new Promise(() => {});
      });
      fixture.opened.push(opened);
      return opened;
    });
    const timedOutPending = handlePheweb2Download(request("min_maf=.1"), "trait", "group");
    const assertion = expect(timedOutPending).rejects.toMatchObject({ status: 504, code: "query_timeout" });
    await readReached;
    await vi.advanceTimersByTimeAsync(120_000);
    await assertion;
    const state = Reflect.get(globalThis, Symbol.for("pheweb.pheweb2-downloads.v1")) as { active: number; gunzipActive: number };
    expect(state).toEqual({ active: 0, gunzipActive: 0 });
  });

  it("clears the preparation timer after pre-header readiness so long streams continue past 120s, while pre-header unfiltered stalls still return 504", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const bodyText = header + "\n" + (row(5, ".25") + "\n").repeat(25_000);
    await writeFile(file(), gzipSync(bodyText));

    // Filtered download: headers return after readiness, then >120s elapse before draining.
    const filteredResponse = await handlePheweb2Download(request("min_maf=.1"), "trait", "group");
    expect(filteredResponse.status).toBe(200);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(await filteredResponse.text()).toBe(bodyText);

    // Unfiltered download: headers return after first decompressed chunk, then >120s elapse before draining.
    const unfilteredResponse = await handlePheweb2Download(request(), "trait", "group");
    expect(unfilteredResponse.status).toBe(200);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(await unfilteredResponse.text()).toBe(bodyText);

    // Pre-header stall on unfiltered download still times out with 504 query_timeout and releases gunzipActive.
    let readStarted!: () => void;
    const readReached = new Promise<void>(resolve => { readStarted = resolve; });
    vi.mocked(openFullSeries).mockImplementationOnce(async () => {
      const actual = await vi.importActual<typeof import("@/lib/pheweb/full-series")>("@/lib/pheweb/full-series");
      const opened = await actual.openFullSeries("trait", "group", LOCAL_DATASET);
      if (!opened) return null;
      vi.spyOn(opened.handle, "close");
      vi.spyOn(opened.handle, "read").mockImplementationOnce(() => {
        readStarted();
        return new Promise(() => {});
      });
      fixture.opened.push(opened);
      return opened;
    });
    const stalledUnfiltered = handlePheweb2Download(request(), "trait", "group");
    const stallAssertion = expect(stalledUnfiltered).rejects.toMatchObject({ status: 504, code: "query_timeout" });
    await readReached;
    await vi.advanceTimersByTimeAsync(120_000);
    await stallAssertion;
    const state = Reflect.get(globalThis, Symbol.for("pheweb.pheweb2-downloads.v1")) as { active: number; gunzipActive: number };
    expect(state).toEqual({ active: 0, gunzipActive: 0 });
  });
});
