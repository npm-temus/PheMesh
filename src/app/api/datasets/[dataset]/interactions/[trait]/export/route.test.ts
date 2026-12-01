import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDataset } from "@/lib/datasets";
import { InvalidPublicData } from "@/lib/pheweb/public-model";
import { PublicSourceError } from "@/lib/pheweb/public-http";
import type { InteractionPageData, InteractionPageResult } from "@/features/interaction-page/contracts";

const mocks = vi.hoisted(() => ({
  loadInteractionPage: vi.fn<(...args: unknown[]) => Promise<InteractionPageResult>>(),
}));

vi.mock("@/features/interaction-page/server", () => ({ loadInteractionPage: mocks.loadInteractionPage }));

import { GET } from "./route";

const SNAPSHOT = `snapshot-v1-${"a".repeat(64)}`;
const SAFE_FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/u;

function readyData(overrides: Partial<InteractionPageData> = {}): InteractionPageData {
  return {
    datasetId: "clsa",
    datasetName: "Canadian Longitudinal Study on Aging",
    genomeBuild: "GRCh38",
    trait: "SMK_WHLCG_COM",
    label: "Ever smoked a whole cigarette",
    interaction: "sex",
    group: "all-combined",
    groupCode: "all.combined",
    groupLabel: "All ancestries · All sexes",
    sourceTest: "ADD-INT_SNPxsex",
    samples: 26488,
    definitions: [],
    points: [],
    ranges: [],
    snapshotId: SNAPSHOT,
    releaseId: "live-release",
    releaseKind: "live_fingerprint",
    sources: [],
    expectedSourceChanged: false,
    ...overrides,
  };
}

function call(options: {
  dataset?: string;
  trait?: string;
  query?: Record<string, string>;
  signal?: AbortSignal;
} = {}) {
  const dataset = options.dataset ?? "clsa";
  const trait = options.trait ?? "SMK_WHLCG_COM";
  const params = new URLSearchParams(
    options.query ?? { term: "sex", group: "all-combined", snapshot: SNAPSHOT },
  );
  const request = new NextRequest(
    `https://example.test/api/datasets/${encodeURIComponent(dataset)}/interactions/trait/export?${params}`,
    options.signal ? { signal: options.signal } : undefined,
  );
  return GET(request, { params: Promise.resolve({ dataset, trait }) });
}

function expectPrivateNoStore(response: Response) {
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(response.headers.get("Vary")).toBe("Cookie");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("EXPORTS_ENABLED", "true");
  mocks.loadInteractionPage.mockResolvedValue({ status: "ready", data: readyData() });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/api/datasets/[dataset]/interactions/[trait]/export", () => {
  it("refuses with 404 exports_disabled and PRIVATE_NO_STORE when EXPORTS_ENABLED is off", async () => {
    vi.stubEnv("EXPORTS_ENABLED", "false");
    const response = await call();
    expect(response.status).toBe(404);
    expectPrivateNoStore(response);
    expect(await response.json()).toEqual({
      schemaVersion: "interaction-summary-export-v1",
      status: "error",
      code: "exports_disabled",
    });
    expect(mocks.loadInteractionPage).not.toHaveBeenCalled();
  });

  it.each(["unknown", "local", "cls%61", "100%"])(
    "returns 404 with PRIVATE_NO_STORE for unknown, local, or double-encoded dataset %j",
    async (dataset) => {
      const response = await call({ dataset });
      expect(response.status).toBe(404);
      expectPrivateNoStore(response);
      expect(await response.json()).toMatchObject({ status: "error", code: "source_not_supplied" });
      expect(mocks.loadInteractionPage).not.toHaveBeenCalled();
    },
  );

  it("passes already-decoded literal % and %2F trait names directly without double-decoding", async () => {
    const clsa = getDataset("clsa")!;

    mocks.loadInteractionPage.mockResolvedValueOnce({ status: "ready", data: readyData({ trait: "BMI_100%" }) });
    const percentRes = await call({ trait: "BMI_100%" });
    expect(percentRes.status).toBe(200);
    expectPrivateNoStore(percentRes);
    expect(mocks.loadInteractionPage).toHaveBeenCalledWith(clsa, "BMI_100%", {
      term: "sex",
      group: "all-combined",
      snapshot: SNAPSHOT,
    });

    mocks.loadInteractionPage.mockResolvedValueOnce({ status: "ready", data: readyData({ trait: "A%2FB" }) });
    const encodedSlashRes = await call({ trait: "A%2FB" });
    expect(encodedSlashRes.status).toBe(200);
    expectPrivateNoStore(encodedSlashRes);
    expect(mocks.loadInteractionPage).toHaveBeenLastCalledWith(clsa, "A%2FB", {
      term: "sex",
      group: "all-combined",
      snapshot: SNAPSHOT,
    });

    mocks.loadInteractionPage.mockResolvedValueOnce({ status: "not_supplied", message: "not supplied" });
    const decodedSlashRes = await call({ trait: "A/B" });
    expect(decodedSlashRes.status).toBe(422);
    expectPrivateNoStore(decodedSlashRes);
    expect(mocks.loadInteractionPage).toHaveBeenLastCalledWith(clsa, "A/B", {
      term: "sex",
      group: "all-combined",
      snapshot: SNAPSHOT,
    });
  });

  it("returns 409 snapshot_mismatch and stale_link with PRIVATE_NO_STORE", async () => {
    const stale = await call({ query: { term: "sex", group: "all-combined", snapshot: "bad-snapshot" } });
    expect(stale.status).toBe(409);
    expectPrivateNoStore(stale);
    expect(await stale.json()).toMatchObject({ status: "error", code: "stale_link" });

    mocks.loadInteractionPage.mockResolvedValueOnce({
      status: "ready",
      data: readyData({ expectedSourceChanged: true }),
    });
    const mismatch = await call();
    expect(mismatch.status).toBe(409);
    expectPrivateNoStore(mismatch);
    expect(await mismatch.json()).toMatchObject({ status: "error", code: "snapshot_mismatch" });
  });

  it.each([
    { trait: "../../etc/passwd", interaction: "sex", group: "all-combined" },
    { trait: "a..b...c", interaction: "x..y", group: "z..w" },
    { trait: ".hidden", interaction: "sex", group: "all" },
    { trait: "-leading-dash", interaction: "sex", group: "all" },
    { trait: "___leading_under", interaction: "sex", group: "all" },
    { trait: "%100", interaction: "sex", group: "all" },
    { trait: "...", interaction: "---", group: "___" },
    { trait: "T".repeat(200), interaction: "sex", group: "all-combined" },
  ])("sanitizes Content-Disposition filename stem safely for %j", async ({ trait, interaction, group }) => {
    mocks.loadInteractionPage.mockResolvedValueOnce({
      status: "ready",
      data: readyData({ trait, interaction, group }),
    });
    const response = await call({ trait });
    expect(response.status).toBe(200);
    expectPrivateNoStore(response);
    const disposition = response.headers.get("Content-Disposition") ?? "";
    const match = /^attachment; filename="([^"]+)"$/.exec(disposition);
    expect(match).not.toBeNull();
    const filename = match![1];
    expect(filename).toMatch(SAFE_FILENAME);
    expect(filename).not.toContain("..");
    expect(filename.endsWith("-interaction-summary.json")).toBe(true);
  });

  it("sets PRIVATE_NO_STORE on error and cancellation responses", async () => {
    const badQuery = await call({ query: { term: "sex" } });
    expect(badQuery.status).toBe(400);
    expectPrivateNoStore(badQuery);

    const controller = new AbortController();
    controller.abort();
    const cancelled = await call({ signal: controller.signal });
    expect(cancelled.status).toBe(499);
    expectPrivateNoStore(cancelled);

    mocks.loadInteractionPage.mockRejectedValueOnce(new InvalidPublicData());
    const invalid = await call();
    expect(invalid.status).toBe(422);
    expectPrivateNoStore(invalid);

    mocks.loadInteractionPage.mockRejectedValueOnce(new PublicSourceError("unavailable", "down"));
    const unavailable = await call();
    expect(unavailable.status).toBe(503);
    expectPrivateNoStore(unavailable);

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.loadInteractionPage.mockRejectedValueOnce(new Error("unexpected internal detail"));
    const unexpected = await call();
    expect(unexpected.status).toBe(500);
    expectPrivateNoStore(unexpected);
    expect(await unexpected.json()).toEqual({
      schemaVersion: "interaction-summary-export-v1",
      status: "error",
      code: "unknown_failure",
    });
    expect(errorSpy).toHaveBeenCalledOnce();
    errorSpy.mockRestore();
  });
});
