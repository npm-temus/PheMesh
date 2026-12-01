import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatasetProvider, useDataset } from "@/components/DatasetProvider";
import { datasetCapabilities } from "@/lib/dataset-capabilities";
import { createDatasetFetch, useDatasetFetch } from "@/lib/dataset-client";
import { useDatasetRouter } from "@/lib/dataset-router";
import { LOCAL_DATASET, getDataset, scopeDatasetHref } from "@/lib/datasets";
import { FETCH_DEBOUNCE_MS, useRegionContext, useRegionLd, useRegionRows } from "@/features/regional-page/use-region-data";
import type { RegionRowsResponse, RegionWindow } from "@/features/regional-page/contracts";
import { requireGenomeBuild } from "@/features/visualizations-next/contracts";

const navigation = vi.hoisted(() => ({
  pathname: "/datasets/ukb-topmed",
  push: vi.fn(),
  replace: vi.fn(),
  prefetch: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ push: navigation.push, replace: navigation.replace, prefetch: navigation.prefetch }),
}));

const view: RegionWindow = { chrom: "11", start: 100, end: 200 };
const rows = (releaseId: string): RegionRowsResponse => ({
  status: "ready", trait: "t", ancestry: "study-cohort", window: view, count: 1,
  rows: [[150, "A", "G", 1e-8, null, null, null, null, null]], releaseId,
});
const wrapper = ({ children }: { children: ReactNode }) => <DatasetProvider>{children}</DatasetProvider>;
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(FETCH_DEBOUNCE_MS + 20); });

beforeEach(() => {
  vi.useFakeTimers();
  navigation.pathname = "/datasets/ukb-topmed";
  // Deliberately different from the provider: request scope must come from context.
  window.history.replaceState(null, "", "/gene/LOCAL");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("explicit client dataset scope", () => {
  it("scopes requests with its explicit dataset without reading the address bar", async () => {
    const fetchImpl = vi.fn(async () => Response.json({}));
    const scoped = createDatasetFetch(getDataset("ukb-saige")!, fetchImpl);
    await scoped("/api/region/context?region=11%3A100-200");
    expect(fetchImpl).toHaveBeenCalledWith("/api/datasets/ukb-saige/region/context?region=11%3A100-200", undefined);
    await scoped("https://example.com/source");
    expect(fetchImpl).toHaveBeenLastCalledWith("https://example.com/source", undefined);
  });

  it("scopes same-origin URL and Request inputs while preserving cross-origin and global API requests", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({}));
    const scoped = createDatasetFetch(getDataset("ukb-saige")!, fetchImpl);
    const origin = window.location.origin;

    await scoped(new URL("/api/region/context?region=11:100-200", origin));
    const urlArg = fetchImpl.mock.lastCall?.[0];
    expect(urlArg).toBeInstanceOf(URL);
    expect((urlArg as URL).href).toBe(`${origin}/api/datasets/ukb-saige/region/context?region=11:100-200`);

    const healthUrl = new URL("/api/health", origin);
    await scoped(healthUrl);
    expect(fetchImpl.mock.lastCall?.[0]).toBe(healthUrl);

    const externalUrl = new URL("https://example.com/api/region/context");
    await scoped(externalUrl);
    expect(fetchImpl.mock.lastCall?.[0]).toBe(externalUrl);

    const apiReq = new Request(`${origin}/api/search/autocomplete?q=bmi`, {
      method: "GET",
      headers: { "X-Test": "1" },
    });
    await scoped(apiReq);
    const scopedReq = fetchImpl.mock.lastCall?.[0] as Request;
    expect(scopedReq).toBeInstanceOf(Request);
    expect(scopedReq.url).toBe(`${origin}/api/datasets/ukb-saige/search/autocomplete?q=bmi`);
    expect(scopedReq.headers.get("X-Test")).toBe("1");

    const externalReq = new Request("https://example.com/api/search/autocomplete?q=bmi");
    await scoped(externalReq);
    expect(fetchImpl.mock.lastCall?.[0]).toBe(externalReq);
  });

  it("memoizes useDatasetFetch on [dataset.source, dataset.id] rather than object identity", () => {
    navigation.pathname = "/";
    let currentLocal = { ...LOCAL_DATASET, name: "Copy 1" };
    const { result, rerender } = renderHook(() => useDatasetFetch(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <DatasetProvider localDataset={currentLocal}>{children}</DatasetProvider>
      ),
    });
    const first = result.current;
    currentLocal = { ...LOCAL_DATASET, name: "Copy 2" };
    rerender();
    expect(result.current).toBe(first);

    navigation.pathname = "/datasets/ukb-saige";
    rerender();
    expect(result.current).not.toBe(first);
  });

  it("wraps router.prefetch with scopeDatasetHref on public datasets and leaves local untouched", () => {
    navigation.prefetch.mockReset();
    navigation.pathname = "/datasets/ukb-saige";
    const { result, rerender } = renderHook(() => useDatasetRouter(), { wrapper });
    result.current.prefetch("/pheno/250.2");
    expect(navigation.prefetch).toHaveBeenCalledExactlyOnceWith("/datasets/ukb-saige/pheno/250.2", undefined);

    navigation.prefetch.mockReset();
    navigation.pathname = "/";
    rerender();
    result.current.prefetch("/pheno/bmi");
    expect(navigation.prefetch).toHaveBeenCalledExactlyOnceWith("/pheno/bmi");
  });

  it("scopes root query and hash paths without a trailing slash on public and local datasets", () => {
    const hrc = getDataset("ukb-saige")!;
    expect(scopeDatasetHref(hrc, "/")).toBe("/datasets/ukb-saige");
    expect(scopeDatasetHref(hrc, "/?tab=summary")).toBe("/datasets/ukb-saige?tab=summary");
    expect(scopeDatasetHref(hrc, "/#notes")).toBe("/datasets/ukb-saige#notes");
    expect(scopeDatasetHref(hrc, "/?tab=summary#notes")).toBe("/datasets/ukb-saige?tab=summary#notes");
    expect(scopeDatasetHref(LOCAL_DATASET, "/")).toBe("/local");
    expect(scopeDatasetHref(LOCAL_DATASET, "/?tab=summary")).toBe("/local?tab=summary");
    expect(scopeDatasetHref(LOCAL_DATASET, "/#notes")).toBe("/local#notes");
  });

  it("requires a confirmed genome build for local full-series exports", () => {
    expect(datasetCapabilities(LOCAL_DATASET).exports.fullSeries).toBe(true);
    expect(datasetCapabilities({ ...LOCAL_DATASET, genomeBuild: null }).exports.fullSeries).toBe(false);
    expect(datasetCapabilities(getDataset("ukb-saige")!).exports.fullSeries).toBe(false);
  });

  it("drops rows from the previous provider and reloads the same series and window in the new dataset", async () => {
    const initial = rows("topmed-initial");
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json(rows("saige-response")));
    vi.stubGlobal("fetch", fetchImpl);
    const { result, rerender } = renderHook(() => {
      const dataset = useDataset();
      const fetchImpl = useDatasetFetch();
      return useRegionRows({ trait: "t", ancestry: "study-cohort", view, initial, fetchImpl, scopeKey: dataset.id });
    }, { wrapper });
    expect(result.current.response).toBe(initial);
    await settle();
    expect(fetchImpl).not.toHaveBeenCalled();

    navigation.pathname = "/datasets/ukb-saige";
    rerender();
    expect(result.current.response).toBeNull();
    expect(result.current.loading).toBe(true);
    await settle();
    expect(result.current.response?.releaseId).toBe("saige-response");
    expect(fetchImpl.mock.lastCall?.[0]).toContain("/api/datasets/ukb-saige/region/association?");

    navigation.pathname = "/datasets/ukb-topmed";
    rerender();
    expect(result.current.response).toBeNull();
    await settle();
    expect(result.current.response).toBe(initial);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("never reuses the previous provider's context or LD cache for an identical window and reference", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://fixture");
      const id = url.pathname.split("/")[3];
      if (url.pathname.endsWith("/context")) {
        const [, start, end] = /^(\w+):(\d+)-(\d+)$/.exec(url.searchParams.get("region")!)!.slice(1);
        return Response.json({ window: { chrom: "11", start: Number(start), end: Number(end) }, genes: { status: "unavailable", reason: "disabled" }, recomb: { status: "unavailable", reason: "disabled" }, catalog: { status: "unavailable", reason: "disabled" } });
      }
      return Response.json({ status: "ready", ref: "11:150:A:G", pop: "SAS", panel: id, entries: [[150, "A", "G", 1]], matched: 1, total: 1 });
    });
    vi.stubGlobal("fetch", fetchImpl);
    const { result, rerender } = renderHook(() => {
      const dataset = useDataset();
      const fetchImpl = useDatasetFetch();
      return {
        context: useRegionContext(view, requireGenomeBuild(dataset.genomeBuild), { fetchImpl, scopeKey: dataset.id }),
        ld: useRegionLd({ trait: "t", ancestry: "study-cohort", window: view, referenceId: "11:150:A:G", pop: "SAS", fetchImpl, scopeKey: dataset.id }),
      };
    }, { wrapper });
    await settle();
    expect(result.current.context.context).not.toBeNull();
    expect(result.current.ld.panel).toBe("ukb-topmed");
    navigation.pathname = "/datasets/ukb-saige";
    rerender();
    expect(result.current.context.context).toBeNull();
    expect(result.current.ld.ld).toBeNull();
    await settle();
    expect(result.current.context.context).not.toBeNull();
    expect(result.current.ld.panel).toBe("ukb-saige");
    expect(fetchImpl.mock.calls.map(([url]) => String(url))).toEqual([
      expect.stringContaining("/api/datasets/ukb-topmed/region/context?"),
      expect.stringContaining("/api/datasets/ukb-topmed/region/ld?"),
      expect.stringContaining("/api/datasets/ukb-saige/region/context?"),
      expect.stringContaining("/api/datasets/ukb-saige/region/ld?"),
    ]);
  });
});
