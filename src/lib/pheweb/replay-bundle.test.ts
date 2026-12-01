import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { RemoteFile } from "generic-filehandle2";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readCapped } from "@/lib/read-capped";
import {
  buildReplayKey,
  canonicalizeReplayUrl,
  extractRequestDescriptor,
  installReplayFetch,
  maybeInstallReplayFromEnv,
  ReplayIntegrityError,
  ReplayMissError,
  verifyReplayBundleIntegrity,
  type ReplayBundleManifest,
  type ReplayFetchHandle,
  type ReplayIndexEntry,
} from "./replay-bundle";

function makeBgzfBlock(text: string): Buffer {
  const gz = zlib.gzipSync(Buffer.from(text, "utf8"));
  const total = gz.length + 8;
  const out = Buffer.alloc(total);
  gz.copy(out, 0, 0, 10);
  out[3] |= 0x04; // FEXTRA flag
  out.writeUInt16LE(6, 10);
  out[12] = 66; // 'B'
  out[13] = 67; // 'C'
  out.writeUInt16LE(2, 14);
  out.writeUInt16LE(total - 1, 16);
  gz.copy(out, 18, 10);
  return out;
}

describe("replay-bundle (record/replay offline HTTP/S3 capture)", () => {
  const originalFetch = globalThis.fetch;
  let tmpRoot = "";
  const activeHandles: ReplayFetchHandle[] = [];

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "phemesh-replay-test-"));
  });

  afterEach(() => {
    while (activeHandles.length > 0) {
      activeHandles.pop()?.restore();
    }
    globalThis.fetch = originalFetch;
    if (tmpRoot && fs.existsSync(tmpRoot)) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("canonicalizes URLs, normalizes methods, and extracts Range headers case-insensitively across string, URL, and Request inputs", () => {
    expect(canonicalizeReplayUrl("HTTPS://PheWeb.Org:443/UKB/api/phenos?a=1#frag")).toBe(
      "https://pheweb.org/UKB/api/phenos?a=1",
    );

    const d1 = extractRequestDescriptor("https://s3.example/file.tsv.bgz", {
      headers: { Range: "bytes=0-65535" },
    });
    const d2 = extractRequestDescriptor(new URL("https://s3.example:443/file.tsv.bgz#top"), {
      method: "get",
      headers: new Headers([["range", "  bytes=0-65535  "]]),
    });
    const d3 = extractRequestDescriptor(
      new Request("https://s3.example/file.tsv.bgz", {
        method: "GET",
        headers: [["RANGE", "bytes=0-65535"]],
      }),
    );

    expect(d1.key).toBe(buildReplayKey("GET", "https://s3.example/file.tsv.bgz", "bytes=0-65535"));
    expect(d2.key).toBe(d1.key);
    expect(d3.key).toBe(d1.key);

    const headDesc = extractRequestDescriptor(
      new Request("https://s3.example/file.tsv.bgz", { method: "head" }),
    );
    expect(headDesc.method).toBe("HEAD");
    expect(headDesc.range).toBeNull();
    expect(headDesc.key).toBe("HEAD https://s3.example/file.tsv.bgz");
  });

  it("records and replays JSON GET (with gzip header reconciliation), 206 binary BGZF Range, HEAD, and 404 responses with content-addressed deduplication", async () => {
    const bundleDir = path.join(tmpRoot, "bundle");
    const jsonPayload = JSON.stringify({ variant: "10:112998590:C:T", pval: 1.2e-18, beta: 0.34 });
    const bgzfBytes = Buffer.concat([
      makeBgzfBlock("chr\tpos\tref\talt\tbeta_AFR\tse_AFR\tneglog10_pval_AFR\n"),
      makeBgzfBlock("10\t114758349\tC\tT\t0.25\t0.04\t12.5\n"),
    ]);
    const duplicateEmptyJson = "[]";

    const upstreamFetch = vi.fn<typeof fetch>(async (input, init) => {
      const desc = extractRequestDescriptor(input, init);
      if (desc.url === "https://portal.example/api/variant/10-112998590-C-T") {
        // Simulate undici transparent gzip decompression: body is already decoded UTF-8 JSON,
        // while upstream headers still carry content-encoding: gzip and compressed content-length.
        return new Response(jsonPayload, {
          status: 200,
          statusText: "OK",
          headers: {
            "content-type": "application/json; charset=utf-8",
            "content-encoding": "gzip",
            "content-length": "19",
            etag: '"v1-tcf7l2"',
            "last-modified": "Tue, 10 Nov 2026 00:00:00 GMT",
          },
        });
      }
      if (desc.url === "https://s3.example/sumstats/t2d.tsv.bgz" && desc.method === "HEAD") {
        return new Response(null, {
          status: 200,
          statusText: "OK",
          headers: {
            "content-type": "binary/octet-stream",
            "content-length": String(bgzfBytes.byteLength),
            "accept-ranges": "bytes",
            etag: '"s3-etag-bgz"',
          },
        });
      }
      if (desc.url === "https://s3.example/sumstats/t2d.tsv.bgz" && desc.range) {
        const match = /^bytes=(\d+)-(\d+)$/.exec(desc.range);
        if (!match) return new Response(null, { status: 416 });
        const start = Number(match[1]);
        const end = Math.min(Number(match[2]), bgzfBytes.byteLength - 1);
        const slice = bgzfBytes.subarray(start, end + 1);
        return new Response(new Uint8Array(slice), {
          status: 206,
          statusText: "Partial Content",
          headers: {
            "content-type": "binary/octet-stream",
            "content-range": `bytes ${start}-${end}/${bgzfBytes.byteLength}`,
            "content-length": String(slice.byteLength),
            "accept-ranges": "bytes",
            etag: '"s3-etag-bgz"',
          },
        });
      }
      if (desc.url === "https://portal.example/api/missing") {
        return new Response(JSON.stringify({ error: "not_found" }), {
          status: 404,
          statusText: "Not Found",
          headers: { "content-type": "application/json" },
        });
      }
      if (
        desc.url === "https://portal.example/api/empty-a" ||
        desc.url === "https://portal.example/api/empty-b"
      ) {
        return new Response(duplicateEmptyJson, {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected upstream URL: ${desc.key}`);
    });

    globalThis.fetch = upstreamFetch;

    // --- RECORD PHASE ---
    const recorder = installReplayFetch({ mode: "record", bundlePath: bundleDir });
    activeHandles.push(recorder);

    const recJsonRes = await fetch("https://portal.example/api/variant/10-112998590-C-T");
    expect(recJsonRes.status).toBe(200);
    expect(recJsonRes.headers.get("content-encoding")).toBeNull();
    expect(recJsonRes.headers.get("content-length")).toBe(
      String(Buffer.byteLength(jsonPayload, "utf8")),
    );
    expect(recJsonRes.headers.get("etag")).toBe('"v1-tcf7l2"');
    expect(recJsonRes.headers.get("last-modified")).toBe("Tue, 10 Nov 2026 00:00:00 GMT");
    const recCapped = await readCapped(recJsonRes, 1024 * 1024);
    expect(recCapped?.text).toBe(jsonPayload);

    const recHeadRes = await fetch("https://s3.example/sumstats/t2d.tsv.bgz", { method: "HEAD" });
    expect(recHeadRes.status).toBe(200);
    expect(recHeadRes.body).toBeNull();
    expect(recHeadRes.headers.get("content-length")).toBe(String(bgzfBytes.byteLength));
    expect(recHeadRes.headers.get("accept-ranges")).toBe("bytes");

    const rangeEnd = bgzfBytes.byteLength - 1;
    const recRangeRes = await fetch("https://s3.example/sumstats/t2d.tsv.bgz", {
      headers: { Range: `bytes=0-${rangeEnd}` },
    });
    expect(recRangeRes.status).toBe(206);
    expect(recRangeRes.headers.get("content-range")).toBe(
      `bytes 0-${rangeEnd}/${bgzfBytes.byteLength}`,
    );
    const recRangeBuf = Buffer.from(await recRangeRes.arrayBuffer());
    expect(recRangeBuf.equals(bgzfBytes)).toBe(true);

    const rec404 = await fetch("https://portal.example/api/missing");
    expect(rec404.status).toBe(404);
    expect(await rec404.json()).toEqual({ error: "not_found" });

    // Two distinct URLs with identical payload -> content-addressed deduplication!
    const dupA = await fetch("https://portal.example/api/empty-a");
    const dupB = await fetch("https://portal.example/api/empty-b");
    expect(await dupA.text()).toBe("[]");
    expect(await dupB.text()).toBe("[]");

    const manifest = recorder.flush();
    const recStats = recorder.stats();
    expect(manifest.version).toBe(1);
    expect(manifest.entryCount).toBe(6);
    // 6 entries, but empty-a & empty-b share 1 blob -> 5 unique blobs!
    expect(manifest.uniqueBlobCount).toBe(5);
    expect(recStats.deduplicatedBytesSaved).toBe(Buffer.byteLength(duplicateEmptyJson, "utf8"));
    expect(upstreamFetch).toHaveBeenCalledTimes(6);

    const blobFiles = fs.readdirSync(path.join(bundleDir, "blobs"));
    expect(blobFiles).toHaveLength(5);

    const parsedManifest = JSON.parse(
      fs.readFileSync(path.join(bundleDir, "manifest.json"), "utf8"),
    ) as ReplayBundleManifest;
    expect(parsedManifest).toEqual(manifest);

    recorder.restore();
    expect(globalThis.fetch).toBe(upstreamFetch);

    // --- REPLAY PHASE (ZERO NETWORK ACCESS) ---
    const forbiddenNetworkFetch = vi.fn<typeof fetch>(async () => {
      throw new Error("Network must never be called in strict offline replay mode");
    });
    globalThis.fetch = forbiddenNetworkFetch;

    const replayer = installReplayFetch({ mode: "replay", bundlePath: bundleDir });
    activeHandles.push(replayer);

    // Replay JSON GET
    const repJson = await fetch("https://portal.example/api/variant/10-112998590-C-T");
    expect(repJson.status).toBe(200);
    expect(repJson.headers.get("etag")).toBe('"v1-tcf7l2"');
    expect(repJson.headers.get("content-encoding")).toBeNull();
    expect(await repJson.json()).toEqual(JSON.parse(jsonPayload));

    // Replay HEAD via Request object
    const repHead = await fetch(new Request("https://s3.example/sumstats/t2d.tsv.bgz", { method: "HEAD" }));
    expect(repHead.status).toBe(200);
    expect(repHead.body).toBeNull();
    expect(repHead.headers.get("content-length")).toBe(String(bgzfBytes.byteLength));
    expect(repHead.headers.get("etag")).toBe('"s3-etag-bgz"');

    // Replay 206 Partial Content with lowercase `range` header (as generic-filehandle2 sends!)
    const repRange = await fetch("https://s3.example/sumstats/t2d.tsv.bgz", {
      headers: { range: `bytes=0-${rangeEnd}` },
    });
    expect(repRange.status).toBe(206);
    expect(repRange.headers.get("content-range")).toBe(
      `bytes 0-${rangeEnd}/${bgzfBytes.byteLength}`,
    );
    const repRangeBuf = Buffer.from(await repRange.arrayBuffer());
    expect(repRangeBuf.equals(bgzfBytes)).toBe(true);
    expect(crypto.createHash("sha256").update(repRangeBuf).digest("hex")).toBe(
      crypto.createHash("sha256").update(bgzfBytes).digest("hex"),
    );

    // Replay 404
    const rep404 = await fetch("https://portal.example/api/missing");
    expect(rep404.status).toBe(404);
    expect(await rep404.json()).toEqual({ error: "not_found" });

    // Replay deduplicated endpoints
    expect(await (await fetch("https://portal.example/api/empty-a")).text()).toBe("[]");
    expect(await (await fetch("https://portal.example/api/empty-b")).text()).toBe("[]");

    // Strict offline miss throws explicit ReplayMissError (wrong URL, wrong Range, wrong Method)
    await expect(fetch("https://portal.example/api/unrecorded")).rejects.toThrow(ReplayMissError);
    await expect(
      fetch("https://s3.example/sumstats/t2d.tsv.bgz", { headers: { range: "bytes=0-9" } }),
    ).rejects.toThrow(ReplayMissError);
    await expect(
      fetch("https://portal.example/api/missing", { method: "HEAD" }),
    ).rejects.toThrow(ReplayMissError);

    expect(forbiddenNetworkFetch).not.toHaveBeenCalled();
    expect(replayer.stats()).toMatchObject({
      mode: "replay",
      replayHits: 6,
      replayMisses: 3,
      entryCount: 6,
      uniqueBlobCount: 5,
    });
  });

  it("supports generic-filehandle2 RemoteFile (stat, Range read, readFile) across record -> packToTarGz -> offline .tar.gz replay", async () => {
    const bundleDir = path.join(tmpRoot, "tabix-bundle");
    const archivePath = path.join(tmpRoot, "archives", "panukbb-replay.tar.gz");
    const fullBgzf = Buffer.concat([
      makeBgzfBlock("chr\tpos\tref\talt\tbeta_AFR\n"),
      makeBgzfBlock("1\t55505647\tG\tT\t-0.45\n"),
    ]);
    const fakeTbi = zlib.gzipSync(Buffer.from("TBI\x01mock-index-payload", "utf8"));

    globalThis.fetch = vi.fn<typeof fetch>(async (input, init) => {
      const desc = extractRequestDescriptor(input, init);
      if (desc.url === "https://s3.example/data.tsv.bgz.tbi") {
        return new Response(new Uint8Array(fakeTbi), {
          status: 200,
          headers: {
            "content-type": "binary/octet-stream",
            "content-length": String(fakeTbi.byteLength),
            etag: '"tbi-etag"',
          },
        });
      }
      if (desc.url === "https://s3.example/data.tsv.bgz" && desc.range) {
        const m = /^bytes=(\d+)-(\d+)$/.exec(desc.range);
        if (!m) return new Response(null, { status: 416 });
        const start = Number(m[1]);
        const end = Math.min(Number(m[2]), fullBgzf.byteLength - 1);
        if (start >= fullBgzf.byteLength) return new Response(null, { status: 416 });
        const slice = fullBgzf.subarray(start, end + 1);
        return new Response(new Uint8Array(slice), {
          status: 206,
          headers: {
            "content-type": "binary/octet-stream",
            "content-range": `bytes ${start}-${end}/${fullBgzf.byteLength}`,
            "content-length": String(slice.byteLength),
            "accept-ranges": "bytes",
          },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    // Record RemoteFile operations
    const recorder = installReplayFetch({ mode: "record", bundlePath: bundleDir });
    activeHandles.push(recorder);

    const recDataHandle = new RemoteFile("https://s3.example/data.tsv.bgz", {
      fetch: (...args) => globalThis.fetch(...args),
    });
    const recTbiHandle = new RemoteFile("https://s3.example/data.tsv.bgz.tbi", {
      fetch: (...args) => globalThis.fetch(...args),
    });

    const stat1 = await recDataHandle.stat();
    const slice1 = await recDataHandle.read(fullBgzf.byteLength, 0);
    const tbi1 = await recTbiHandle.readFile();
    expect(stat1.size).toBe(fullBgzf.byteLength);
    expect(Buffer.from(slice1).equals(fullBgzf)).toBe(true);
    expect(Buffer.from(tbi1).equals(fakeTbi)).toBe(true);

    const packed = recorder.packToTarGz(archivePath);
    expect(fs.existsSync(packed.outPath)).toBe(true);
    expect(packed.byteLength).toBeGreaterThan(0);
    expect(packed.sha256).toMatch(/^[0-9a-f]{64}$/);
    recorder.restore();

    // Delete original uncompressed bundle directory to prove replay uses ONLY the .tar.gz archive!
    fs.rmSync(bundleDir, { recursive: true, force: true });
    expect(fs.existsSync(bundleDir)).toBe(false);

    // Verify standalone integrity on .tar.gz
    const integrity = verifyReplayBundleIntegrity(archivePath);
    expect(integrity.ok).toBe(true);
    expect(integrity.entryCount).toBe(3);

    // Install offline replay directly from .tar.gz
    const forbiddenFetch = vi.fn<typeof fetch>(async () => {
      throw new Error("Offline replay must not touch network");
    });
    globalThis.fetch = forbiddenFetch;

    const replayer = installReplayFetch({ mode: "replay", bundlePath: archivePath });
    activeHandles.push(replayer);
    const extractedTempDir = replayer.resolvedDir;
    expect(fs.existsSync(extractedTempDir)).toBe(true);

    const repDataHandle = new RemoteFile("https://s3.example/data.tsv.bgz", {
      fetch: (...args) => globalThis.fetch(...args),
    });
    const repTbiHandle = new RemoteFile("https://s3.example/data.tsv.bgz.tbi", {
      fetch: (...args) => globalThis.fetch(...args),
    });

    const stat2 = await repDataHandle.stat();
    const slice2 = await repDataHandle.read(fullBgzf.byteLength, 0);
    const tbi2 = await repTbiHandle.readFile();

    expect(stat2.size).toBe(fullBgzf.byteLength);
    expect(Buffer.from(slice2).equals(fullBgzf)).toBe(true);
    expect(Buffer.from(tbi2).equals(fakeTbi)).toBe(true);
    expect(forbiddenFetch).not.toHaveBeenCalled();

    // restore() cleans up temporary extracted directory
    replayer.restore();
    expect(fs.existsSync(extractedTempDir)).toBe(false);
  });

  it("detects tampered blobs and tampered index.ndjson with ReplayIntegrityError both on load and on runtime read", async () => {
    const bundleDir = path.join(tmpRoot, "tamper-bundle");
    globalThis.fetch = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ ok: true, value: 42 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const recorder = installReplayFetch({ mode: "record", bundlePath: bundleDir });
    activeHandles.push(recorder);
    await fetch("https://portal.example/api/check");
    recorder.flush();
    recorder.restore();

    // Baseline passes integrity
    expect(verifyReplayBundleIntegrity(bundleDir).ok).toBe(true);

    // Read recorded entry to locate its blob file
    const indexLines = fs
      .readFileSync(path.join(bundleDir, "index.ndjson"), "utf8")
      .trim()
      .split("\n");
    const entry = JSON.parse(indexLines[0]) as ReplayIndexEntry;
    const blobPath = path.join(bundleDir, "blobs", `${entry.bodySha256}.bin`);
    const originalBlob = fs.readFileSync(blobPath);

    // 1. Tamper 1 byte in blob (same byteLength, different SHA-256!)
    const tampered = Buffer.from(originalBlob);
    tampered[tampered.length - 2] = tampered[tampered.length - 2] ^ 0x01;
    fs.writeFileSync(blobPath, tampered);

    expect(() => verifyReplayBundleIntegrity(bundleDir)).toThrow(ReplayIntegrityError);

    // Installing replay with default verifyOnLoad: true must fail and leave globalThis.fetch untouched.
    const sentinelFetch = vi.fn<typeof fetch>();
    globalThis.fetch = sentinelFetch;
    expect(() => installReplayFetch({ mode: "replay", bundlePath: bundleDir })).toThrow(
      ReplayIntegrityError,
    );
    expect(globalThis.fetch).toBe(sentinelFetch);

    // 2. Restore blob, install replay, THEN tamper blob on disk before fetch -> caught on runtime read!
    fs.writeFileSync(blobPath, originalBlob);
    const replayer = installReplayFetch({ mode: "replay", bundlePath: bundleDir });
    activeHandles.push(replayer);
    fs.writeFileSync(blobPath, tampered);
    await expect(fetch("https://portal.example/api/check")).rejects.toThrow(ReplayIntegrityError);
    replayer.restore();

    // 3. Restore blob, tamper index.ndjson so manifest.sha256Index mismatches -> caught!
    fs.writeFileSync(blobPath, originalBlob);
    fs.appendFileSync(path.join(bundleDir, "index.ndjson"), " \n");
    expect(() => verifyReplayBundleIntegrity(bundleDir)).toThrow(ReplayIntegrityError);
  });

  it("supports environment-driven activation via maybeInstallReplayFromEnv()", async () => {
    const bundleDir = path.join(tmpRoot, "env-bundle");
    expect(maybeInstallReplayFromEnv({})).toBeNull();
    expect(() =>
      maybeInstallReplayFromEnv({
        PHEMESH_REPLAY_BUNDLE: bundleDir,
        PHEMESH_REPLAY_RECORD: bundleDir,
      }),
    ).toThrow(/only one mode/i);

    globalThis.fetch = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ envTest: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const recHandle = maybeInstallReplayFromEnv({ PHEMESH_REPLAY_RECORD: bundleDir });
    expect(recHandle).not.toBeNull();
    activeHandles.push(recHandle!);
    // Idempotent while active
    expect(maybeInstallReplayFromEnv({ PHEMESH_REPLAY_RECORD: bundleDir })).toBe(recHandle);

    expect(await (await fetch("https://portal.example/api/env")).json()).toEqual({ envTest: true });
    recHandle!.restore();

    globalThis.fetch = vi.fn<typeof fetch>(async () => {
      throw new Error("Should not call live network");
    });

    const repHandle = maybeInstallReplayFromEnv({ PHEMESH_REPLAY_BUNDLE: bundleDir });
    expect(repHandle).not.toBeNull();
    activeHandles.push(repHandle!);
    expect(await (await fetch("https://portal.example/api/env")).json()).toEqual({ envTest: true });
    await expect(fetch("https://portal.example/api/other")).rejects.toThrow(ReplayMissError);
    repHandle!.restore();
  });

  it("handles aborted signals, exposes structured ReplayMissError fields, and supports empty bundle pack/verify round-trip", async () => {
    const emptyDir = path.join(tmpRoot, "empty-bundle");
    const emptyTar = path.join(tmpRoot, "empty-bundle.tar.gz");

    const recorder = installReplayFetch({ mode: "record", bundlePath: emptyDir });
    activeHandles.push(recorder);
    const packed = recorder.packToTarGz(emptyTar);
    expect(packed.manifest.entryCount).toBe(0);
    expect(packed.manifest.uniqueBlobCount).toBe(0);
    expect(packed.manifest.totalRawBytes).toBe(0);
    recorder.restore();

    expect(verifyReplayBundleIntegrity(emptyTar)).toMatchObject({
      ok: true,
      entryCount: 0,
      uniqueBlobCount: 0,
      totalRawBytes: 0,
    });

    const replayer = installReplayFetch({ mode: "replay", bundlePath: emptyTar });
    activeHandles.push(replayer);

    // Aborted signal rejects immediately
    const ac = new AbortController();
    ac.abort(new Error("caller cancelled"));
    await expect(
      fetch("https://portal.example/api/aborted", { signal: ac.signal }),
    ).rejects.toThrow("caller cancelled");

    // Miss exposes exact structured method/url/range/key
    let caught: unknown = null;
    try {
      await fetch("https://s3.example/missing.tsv.bgz", {
        headers: { Range: "bytes=100-199" },
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ReplayMissError);
    expect(caught).toMatchObject({
      method: "GET",
      url: "https://s3.example/missing.tsv.bgz",
      range: "bytes=100-199",
      key: "GET https://s3.example/missing.tsv.bgz [Range: bytes=100-199]",
    });
  });

  it("records and deterministically replays upstream timeout and network errors without triggering ReplayMissError", async () => {
    const bundleDir = path.join(tmpRoot, "error-replay-bundle");
    const archivePath = path.join(tmpRoot, "error-replay.tar.gz");

    globalThis.fetch = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : String(input);
      if (url.includes("/slow")) {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      }
      throw new TypeError("fetch failed: ECONNRESET");
    });

    const recorder = installReplayFetch({ mode: "record", bundlePath: bundleDir });
    activeHandles.push(recorder);
    await expect(fetch("https://koges.example/api/slow")).rejects.toThrow(/timeout/i);
    await expect(fetch("https://clsa.example/api/reset")).rejects.toThrow(TypeError);
    recorder.packToTarGz(archivePath);
    recorder.restore();

    expect(verifyReplayBundleIntegrity(archivePath)).toMatchObject({
      ok: true,
      entryCount: 2,
    });

    globalThis.fetch = vi.fn<typeof fetch>(async () => {
      throw new Error("NETWORK_MUST_NOT_BE_CALLED");
    });
    const replayer = installReplayFetch({ mode: "replay", bundlePath: archivePath });
    activeHandles.push(replayer);

    await expect(fetch("https://koges.example/api/slow")).rejects.toMatchObject({
      name: "AbortError",
    });
    await expect(fetch("https://clsa.example/api/reset")).rejects.toBeInstanceOf(TypeError);
    expect(replayer.stats().replayHits).toBe(2);
    expect(replayer.stats().replayMisses).toBe(0);
  });
});
