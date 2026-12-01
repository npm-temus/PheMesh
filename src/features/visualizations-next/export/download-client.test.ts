import { afterEach, describe, expect, it, vi } from "vitest";
import {
  announceVisualizationExport,
  createExportDownloadClient,
  subscribeVisualizationExport,
  type ExportAnnouncementEvent,
} from "@/features/visualizations-next/export/download-client";
import {
  announceVisualizationExport as announceFromSplitModule,
  subscribeVisualizationExport as subscribeFromSplitModule,
} from "@/features/visualizations-next/export/export-announcements";

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("createExportDownloadClient", () => {
  it("delays object URL revocation by 30s by default while keeping scheduleRevoke injectable", async () => {
    vi.useFakeTimers();
    const revokeObjectURL = vi.fn();
    const client = createExportDownloadClient({
      announcer: vi.fn(),
      createObjectURL: () => "blob:test-default",
      revokeObjectURL,
    });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const downloadPromise = client.downloadBlob({ blob: new Blob(["ok"]), filename: "out.csv" });
    await vi.runAllTicks();
    expect(await downloadPromise).toBe("downloaded");
    expect(clickSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(29_999);
    expect(revokeObjectURL).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:test-default");

    // Injectable scheduleRevoke stays immediate for tests.
    const instantRevoke = vi.fn();
    const instantClient = createExportDownloadClient({
      announcer: vi.fn(),
      createObjectURL: () => "blob:test-instant",
      revokeObjectURL: instantRevoke,
      scheduleRevoke: (callback) => callback(),
    });
    const instantPromise = instantClient.downloadBlob({ blob: new Blob(["ok"]), filename: "instant.csv" });
    await vi.runAllTicks();
    expect(await instantPromise).toBe("downloaded");
    expect(instantRevoke).toHaveBeenCalledWith("blob:test-instant");
  });
});

describe("announceVisualizationExport", () => {
  it("never hijacks React status or visualization live regions and schedules text updates on animation frame", async () => {
    document.body.innerHTML = `
      <div data-visualization-workspace="true">
        <div role="status" aria-live="polite" id="unrelated-react-status">Link copied</div>
        <div role="status" aria-live="polite" data-visualization-live-region="true" id="viz-state-live">Selected variant</div>
      </div>
    `;
    const unrelated = document.getElementById("unrelated-react-status")!;
    const vizState = document.getElementById("viz-state-live")!;

    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });

    const region = announceVisualizationExport("Preparing export: bmi.csv.", document);
    expect(region).not.toBe(unrelated);
    expect(region).not.toBe(vizState);
    expect(region.dataset.visualizationExportLiveRegion).toBe("true");
    expect(unrelated.textContent).toBe("Link copied");
    expect(unrelated.getAttribute("role")).toBe("status");
    expect(vizState.textContent).toBe("Selected variant");
    expect(vizState.getAttribute("role")).toBe("status");

    // Text update is deferred to the next turn/frame; stale frames do not clobber newer text.
    expect(region.textContent).toBe("");
    announceVisualizationExport("Export complete: bmi.csv.", document);
    expect(frames).toHaveLength(2);

    frames[0](16);
    expect(region.textContent).toBe("");
    frames[1](32);
    expect(region.textContent).toBe("Export complete: bmi.csv.");
  });

  it("does not mutate role inline on an existing React-managed export live region", () => {
    document.body.innerHTML = `
      <div id="scope">
        <div data-visualization-export-live-region="true" role="status" aria-live="polite" id="managed"></div>
      </div>
    `;
    const scope = document.getElementById("scope")!;
    const managed = document.getElementById("managed")!;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(16);
      return 1;
    });

    const region = announceVisualizationExport("Export failed: network error.", scope);
    expect(region).toBe(managed);
    expect(managed.getAttribute("role")).toBe("status");
    expect(managed.textContent).toBe("Export failed: network error.");
  });

  it("notifies subscribers with assertive error metadata and allows unsubscribing", () => {
    const events: ExportAnnouncementEvent[] = [];
    const unsubscribe = subscribeVisualizationExport((event) => events.push(event));
    try {
      announceVisualizationExport("Preparing export: bmi.csv.", document);
      announceVisualizationExport("Export failed: Session expired.", document, { politeness: "assertive", isError: true });
      announceVisualizationExport("Unexpected custom error", document, { isError: true });
    } finally {
      unsubscribe();
    }
    announceVisualizationExport("Export complete: bmi.csv.", document);

    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({
      message: "Preparing export: bmi.csv.",
      kind: "export-preparing",
      politeness: "polite",
      isError: false,
      busy: true,
    });
    expect(events[1]).toMatchObject({
      message: "Export failed: Session expired.",
      kind: "export-failure",
      politeness: "assertive",
      isError: true,
      busy: false,
    });
    expect(events[2]).toMatchObject({
      message: "Unexpected custom error",
      kind: "export-failure",
      politeness: "assertive",
      isError: true,
      busy: false,
    });
  });

  it("shares the exact announcement module between download-client re-exports and export-announcements", () => {
    expect(announceVisualizationExport).toBe(announceFromSplitModule);
    expect(subscribeVisualizationExport).toBe(subscribeFromSplitModule);
    const events: ExportAnnouncementEvent[] = [];
    const unsubscribe = subscribeVisualizationExport((event) => events.push(event));
    try {
      announceFromSplitModule("Export complete: split.csv.", document);
    } finally {
      unsubscribe();
    }
    expect(events).toHaveLength(1);
    expect(events[0]?.message).toBe("Export complete: split.csv.");
  });

  it("classifies Export cancelled announcements as export-cancelled instead of ready", async () => {
    const events: ExportAnnouncementEvent[] = [];
    const unsubscribe = subscribeVisualizationExport((event) => events.push(event));
    try {
      const region = announceVisualizationExport("Export cancelled: bmi.csv.", document);
      expect(region.dataset.exportKind).toBe("export-cancelled");
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        message: "Export cancelled: bmi.csv.",
        kind: "export-cancelled",
        politeness: "polite",
        isError: false,
        busy: false,
      });

      const client = createExportDownloadClient({
        fetcher: vi.fn((_url, init) => new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
        })) as unknown as typeof fetch,
      });
      const pending = client.download({ url: "/api/visualizations/phenotype/export?format=csv", filename: "first.csv" });
      client.cancel();
      expect(await pending).toBe("cancelled");
      expect(events.at(-1)).toMatchObject({
        message: "Export cancelled: first.csv.",
        kind: "export-cancelled",
        isError: false,
        busy: false,
      });
    } finally {
      unsubscribe();
    }
  });
});

describe("createExportDownloadClient HTTP JSON error parsing and error announcements", () => {
  it.each([
    {
      label: "401 auth error without message",
      status: 401,
      body: { error: "Authentication required" },
      expected: /session has expired.*sign in again/i,
    },
    {
      label: "401 session expired with server message",
      status: 401,
      body: { code: "session_expired", message: "Your session has expired." },
      expected: /Your session has expired\. Sign in again/i,
    },
    {
      label: "409 snapshot mismatch with server message",
      status: 409,
      body: {
        code: "snapshot_mismatch",
        message: "This result or export link has changed. Refresh the page and export again.",
      },
      expected: /Refresh the page and export again/i,
    },
    {
      label: "409 release mismatch without message",
      status: 409,
      body: { code: "release_mismatch" },
      expected: /Refresh the page and export again/i,
    },
    {
      label: "413 result_limit_exceeded code",
      status: 413,
      body: { code: "result_limit_exceeded" },
      expected: /exceeds the maximum size limit/i,
    },
    {
      label: "413 region_too_wide with safe message",
      status: 413,
      body: { code: "region_too_wide", message: "Regional requests are limited to 500,000 base pairs." },
      expected: /Regional requests are limited to 500,000 base pairs/i,
    },
    {
      label: "422 source_invalid code",
      status: 422,
      body: { code: "source_invalid" },
      expected: /could not be validated for export/i,
    },
    {
      label: "503 query_busy code",
      status: 503,
      body: { code: "query_busy" },
      expected: /export service is busy/i,
    },
    {
      label: "503 service_busy with server message",
      status: 503,
      body: { data: [], error: "service_busy", message: "Filtered downloads are busy. Try again shortly." },
      expected: /Filtered downloads are busy\. Try again shortly/i,
    },
    {
      label: "504 query_timeout code",
      status: 504,
      body: { code: "query_timeout" },
      expected: /timed out/i,
    },
  ])("parses structured JSON errors for $label and announces assertively", async ({ status, body, expected }) => {
    const received: ExportAnnouncementEvent[] = [];
    const unsubscribe = subscribeVisualizationExport((event) => received.push(event));
    try {
      const client = createExportDownloadClient({
        fetcher: vi.fn(async () => Response.json(body, { status })) as unknown as typeof fetch,
      });

      await expect(
        client.download({ url: "/api/visualizations/phenotype/export?format=csv", filename: "bmi.csv" }),
      ).rejects.toThrow(expected);

      const failure = received.find((event) => event.isError);
      expect(failure).toBeDefined();
      expect(failure).toMatchObject({
        kind: "export-failure",
        politeness: "assertive",
        isError: true,
        busy: false,
      });
      expect(failure!.message).toMatch(/^Export failed: /);
      expect(failure!.message).toMatch(expected);
      expect(failure!.message).not.toMatch(/\.\.$/);
    } finally {
      unsubscribe();
    }
  });

  it("ignores unsafe HTML error messages and falls back to safe status/code copy", async () => {
    const client = createExportDownloadClient({
      announcer: vi.fn(),
      fetcher: vi.fn(async () => Response.json(
        { code: "result_limit_exceeded", message: "<script>alert(1)</script>" },
        { status: 413 },
      )) as unknown as typeof fetch,
    });

    await expect(
      client.download({ url: "/api/visualizations/region/export?format=csv", filename: "region.csv" }),
    ).rejects.toThrow(/exceeds the maximum size limit/i);
  });
});
