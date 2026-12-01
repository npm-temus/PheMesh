import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/variants/coloc/route";

const colocServer = vi.hoisted(() => ({ runGlobalColoc: vi.fn() }));
vi.mock("@/features/global-coloc/server", () => colocServer);

beforeEach(() => {
  vi.clearAllMocks();
  colocServer.runGlobalColoc.mockResolvedValue({
    schemaVersion: "phemesh-global-coloc-v1",
    status: "blocked_overlap",
    snapshotId: "coloc-v1-test",
    queriedAt: "2026-11-29T00:00:00.000Z",
    completedAt: "2026-11-29T00:00:00.000Z",
    targetBuild: "GRCh38",
    window: { chrom: "10", start: 112_748_590, end: 113_248_590, centerPos: 112_998_590, windowKb: 500 },
    overlaps: [],
    coloc: null,
    message: "blocked",
    sources: [],
  });
});

describe("/api/variants/coloc", () => {
  it("forwards allowOverlap (default false, true when allowOverlap=1 or true) to runGlobalColoc", async () => {
    const base =
      "http://localhost/api/variants/coloc?dataset1=estbb-ukb-nmr&trait1=ApoB&dataset2=ukb-topmed&trait2=272.1&chrom=10&pos=112998590";

    const resDefault = await GET(new NextRequest(base));
    expect(resDefault.status).toBe(200);
    expect(colocServer.runGlobalColoc).toHaveBeenLastCalledWith(
      expect.objectContaining({ allowOverlap: false, allowHla: false }),
      expect.any(Object),
    );

    const resOne = await GET(new NextRequest(`${base}&allowOverlap=1`));
    expect(resOne.status).toBe(200);
    expect(colocServer.runGlobalColoc).toHaveBeenLastCalledWith(
      expect.objectContaining({ allowOverlap: true }),
      expect.any(Object),
    );

    const resTrue = await GET(new NextRequest(`${base}&allowOverlap=true`));
    expect(resTrue.status).toBe(200);
    expect(colocServer.runGlobalColoc).toHaveBeenLastCalledWith(
      expect.objectContaining({ allowOverlap: true }),
      expect.any(Object),
    );
  });

  it("returns 400 on invalid query parameters and 404 on unknown dataset", async () => {
    const bad = await GET(new NextRequest("http://localhost/api/variants/coloc?dataset1=finngen-r13"));
    expect(bad.status).toBe(400);

    const unknown = await GET(
      new NextRequest(
        "http://localhost/api/variants/coloc?dataset1=does-not-exist&trait1=T2D&dataset2=tpmi&trait2=250.2&chrom=10&pos=112998590",
      ),
    );
    expect(unknown.status).toBe(404);
  });
});
