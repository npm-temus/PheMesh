import { afterEach, describe, expect, it, vi } from "vitest";
import { subscribeVisualizationExport, type ExportAnnouncementEvent } from "@/features/visualizations-next/export/download-client";
import {
  downloadFullSeriesData,
  downloadFullSeriesManifest,
} from "./full-series-download";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("full association series browser download", () => {
  it("uses a native download anchor instead of fetching the file into memory", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    const fetcher = vi.fn(async () => new Response(null, { status: 200 }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      expect(this).toHaveAttribute("href", `${location.origin}/api/visualizations/series/export?trait=t&ancestry=g&file=series-id&format=gz`);
      expect(this).toHaveAttribute("download", "");
      expect(this).toHaveAttribute("target", "_blank");
      expect(this).toHaveAttribute("rel", "noopener noreferrer");
      expect(this.isConnected).toBe(true);
    });
    await downloadFullSeriesData("/api/visualizations/series/export?trait=t&ancestry=g&file=series-id&format=gz", { fetcher });
    expect(click).toHaveBeenCalledTimes(1);
    // Only the HEAD pre-check goes over the network; the file itself streams through the anchor.
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ method: "HEAD" }));
    expect(fetch).not.toHaveBeenCalled();
    expect(document.querySelector("a[download]")).toBeNull();
  });

  it.each(["https://outside.test/file.gz", "//outside.test/file.gz", "/api/other/file.gz"])("refuses an unrelated download target (%s)", async (href) => {
    const fetcher = vi.fn(async () => new Response(null, { status: 200 }));
    await expect(downloadFullSeriesData(href, { fetcher })).rejects.toThrow(/local series endpoint/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("pre-checks full-series data with a same-origin HEAD request before clicking the download anchor", async () => {
    const href = "/api/visualizations/series/export?trait=t&ancestry=g&file=series-id&format=gz";
    const fetcher = vi.fn(async () => new Response(null, { status: 200 }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    await downloadFullSeriesData(href, { fetcher });

    expect(fetcher).toHaveBeenCalledWith(`${location.origin}${href}`, {
      method: "HEAD",
      credentials: "same-origin",
    });
    expect(click).toHaveBeenCalledTimes(1);
  });

  it.each([
    [409, /changed|refresh/i],
    [401, /session has expired/i],
    [404, /could not be found/i],
    [503, /temporarily unavailable/i],
  ])("surfaces HTTP %i from the HEAD pre-check as an assertive export error without downloading", async (status, pattern) => {
    const href = "/api/visualizations/series/export?trait=t&ancestry=g&file=series-id&format=gz";
    const fetcher = vi.fn(async () => new Response(null, { status }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const announcements: ExportAnnouncementEvent[] = [];
    const unsubscribe = subscribeVisualizationExport((event) => announcements.push(event));

    try {
      await expect(downloadFullSeriesData(href, { fetcher })).rejects.toThrow(pattern);
      expect(click).not.toHaveBeenCalled();
      expect(announcements.at(-1)).toMatchObject({
        isError: true,
        politeness: "assertive",
      });
      expect(announcements.at(-1)?.message).toMatch(pattern);
    } finally {
      unsubscribe();
    }
  });

  it("downloads the full-series manifest via the export client and surfaces 409 JSON errors cleanly", async () => {
    const href = "/api/visualizations/series/export?trait=fan31_bmi&ancestry=all-mega&file=series-id&format=json";
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:manifest");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const clicked: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this.download);
    });

    const okFetch = vi.fn(async () => new Response('{"schemaVersion":"pheweb-full-series-v1"}', {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    await downloadFullSeriesManifest(href, { fetcher: okFetch });
    expect(clicked).toEqual(["fan31_bmi-all-mega-full-series.manifest.json"]);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    revokeObjectURL.mockRestore();

    const announcements: ExportAnnouncementEvent[] = [];
    const unsubscribe = subscribeVisualizationExport((event) => announcements.push(event));
    try {
      const conflictFetch = vi.fn(async () => new Response(
        JSON.stringify({
          error: "source_changed",
          message: "The supplied association file changed. Refresh the phenotype page and download the current series.",
        }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      ));
      await expect(downloadFullSeriesManifest(href, { fetcher: conflictFetch })).rejects.toThrow(/supplied association file changed/i);
      expect(announcements.at(-1)).toMatchObject({
        isError: true,
        politeness: "assertive",
      });
      expect(announcements.at(-1)?.message).toContain("The supplied association file changed");
    } finally {
      unsubscribe();
    }
  });
});
