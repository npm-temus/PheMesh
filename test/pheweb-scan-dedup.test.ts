import { beforeEach, expect, it, vi } from "vitest";
import type { SeriesScan } from "@/lib/pheweb/series-scan";

vi.mock("@/lib/pheweb/catalog", () => ({ getCatalog: () => ({ releaseId: "release" }) }));
vi.mock("@/lib/pheweb/paths", () => ({ assertSeriesReadable: (name: string) => ({ data: name }) }));
vi.mock("@/lib/pheweb/scan-cache", () => ({
  scanCacheKey: async (name: string) => name,
  persistentScan: (_key: string, _name: string, compute: () => Promise<SeriesScan>) => compute(),
  knownScanBytes: () => undefined,
}));
vi.mock("@/lib/pheweb/series-scan", () => ({ scanSeries: vi.fn() }));
import { scanSeries } from "@/lib/pheweb/series-scan";
import { getSeriesScan } from "@/lib/pheweb/plots";

beforeEach(() => {
  Reflect.deleteProperty(globalThis, Symbol.for("pheweb.scan-scheduler.v5"));
  vi.mocked(scanSeries).mockReset();
});

it("shares in-flight scans even when more than four series are requested", async () => {
  const finish: Array<() => void> = [];
  vi.mocked(scanSeries).mockImplementation((phenocode) => new Promise((resolve) => {
    finish.push(() => resolve({ phenocode } as SeriesScan));
  }));
  const requests = Array.from({ length: 6 }, (_, index) => getSeriesScan(String(index)));
  const repeated = getSeriesScan("0");
  for (let completed = 0; completed < 6; completed += 2) {
    await vi.waitFor(() => expect(scanSeries).toHaveBeenCalledTimes(completed + 2));
    // Six distinct requests must only run two scans concurrently.
    expect(finish).toHaveLength(2);
    finish.splice(0).forEach((resolve) => resolve());
  }
  const results = await Promise.all(requests);
  expect(await repeated).toBe(results[0]);
  expect(scanSeries).toHaveBeenCalledTimes(6);
  expect(await getSeriesScan("5")).toBe(results[5]);
  const evicted = getSeriesScan("0");
  await vi.waitFor(() => expect(scanSeries).toHaveBeenCalledTimes(7));
  finish.shift()!();
  await evicted;
});

it("retries rejected work instead of keeping a failed promise cached", async () => {
  vi.mocked(scanSeries).mockRejectedValueOnce(new Error("read failed"))
    .mockResolvedValueOnce({ phenocode: "test" } as SeriesScan);
  await expect(getSeriesScan("test")).rejects.toThrow("read failed");
  expect(await getSeriesScan("test")).toEqual({ phenocode: "test" });
  expect(scanSeries).toHaveBeenCalledTimes(2);
});
