import { describe, expect, it } from "vitest";
import type { RegionRow } from "@/features/regional-page/contracts";
import {
  BUCKET_COLORS,
  BUCKET_NONE,
  BUCKET_REFERENCE,
  bucketOfR2,
  buildScatterIndex,
  nearestRow,
  paintScatter,
  visibleScatterStats,
  type ScatterContext,
} from "@/features/regional-page/scatter";
import { LD_BINS, LD_NO_DATA_COLOR, LD_REFERENCE_COLOR, ldColor } from "@/features/regional-page/ld";

const row = (pos: number, p: number, ref = "A", alt = "G"): RegionRow => [pos, ref, alt, p, null, null, null, null, null];

describe("bucketOfR2", () => {
  it("numbers the bins weakest to strongest, with none at 0", () => {
    expect(bucketOfR2(null)).toBe(BUCKET_NONE);
    expect(bucketOfR2(undefined)).toBe(BUCKET_NONE);
    expect(bucketOfR2(0)).toBe(1);
    expect(bucketOfR2(0.19)).toBe(1);
    expect(bucketOfR2(0.2)).toBe(2);
    expect(bucketOfR2(0.6)).toBe(4);
    expect(bucketOfR2(0.8)).toBe(5);
    expect(bucketOfR2(1)).toBe(5);
  });

  it("agrees with ldColor for every r²", () => {
    for (const r2 of [0, 0.05, 0.2, 0.35, 0.4, 0.55, 0.6, 0.79, 0.8, 1]) {
      expect(BUCKET_COLORS[bucketOfR2(r2)]).toBe(ldColor(r2));
    }
    expect(BUCKET_COLORS[BUCKET_NONE]).toBe(LD_NO_DATA_COLOR);
    expect(BUCKET_COLORS[BUCKET_REFERENCE]).toBe(LD_REFERENCE_COLOR);
    expect(BUCKET_COLORS).toHaveLength(LD_BINS.length + 2);
  });
});

describe("buildScatterIndex buckets", () => {
  const rows = [row(100, 1e-3), row(200, 1e-9), row(300, 1e-5)];

  it("leaves every row without data when there is no LD", () => {
    expect([...buildScatterIndex(rows, null, null).buckets]).toEqual([0, 0, 0]);
  });

  it("buckets by r², and marks the reference whatever its r²", () => {
    const ld = new Map([["100:A:G", 0.9], ["200:A:G", 1], ["300:A:G", 0.1]]);
    expect([...buildScatterIndex(rows, ld, "200:A:G").buckets]).toEqual([5, BUCKET_REFERENCE, 1]);
  });

  it("marks the reference even before LD arrives", () => {
    expect([...buildScatterIndex(rows, null, "300:A:G").buckets]).toEqual([0, 0, BUCKET_REFERENCE]);
  });
});

function recorder() {
  const log: string[] = [];
  const state = { fillStyle: "", strokeStyle: "", lineWidth: 0, globalAlpha: 1 };
  const context = {
    setTransform: (...args: number[]) => log.push(`transform ${args.join(",")}`),
    clearRect: () => log.push("clear"),
    save: () => log.push("save"),
    restore: () => log.push("restore"),
    beginPath: () => log.push("begin"),
    rect: () => log.push("rect"),
    clip: () => log.push("clip"),
    arc: () => log.push("arc"),
    moveTo: () => log.push("move"),
    lineTo: () => log.push("line"),
    closePath: () => log.push("close"),
    fill: () => log.push(`fill ${state.fillStyle}`),
    stroke: () => log.push("stroke"),
    get fillStyle() { return state.fillStyle; },
    set fillStyle(value: string) { state.fillStyle = value; },
    get strokeStyle() { return state.strokeStyle; },
    set strokeStyle(value: string) { state.strokeStyle = value; },
    get lineWidth() { return state.lineWidth; },
    set lineWidth(value: number) { state.lineWidth = value; },
    get globalAlpha() { return state.globalAlpha; },
    set globalAlpha(value: number) { state.globalAlpha = value; },
  } as unknown as ScatterContext;
  return { context, log };
}

describe("paintScatter", () => {
  const box = { left: 50, right: 250, top: 20, bottom: 120 };
  const spec = (rows: readonly RegionRow[], buckets: Uint8Array) => ({
    rows, buckets, box, width: 300, height: 160, devicePixelRatio: 2, radius: 3.5,
    x: (bp: number) => bp, y: (q: number) => 120 - q * 10,
  });

  it("paints in bucket order, so the strongest LD ends up on top, and the reference last", () => {
    const rows = [row(100, 1e-2), row(110, 1e-2), row(120, 1e-2), row(130, 1e-2)];
    const buckets = new Uint8Array([BUCKET_REFERENCE, 5, BUCKET_NONE, 1]);
    const { context, log } = recorder();
    const drawn = paintScatter(context, spec(rows, buckets));
    expect(drawn).toBe(4);
    const fills = log.filter((entry) => entry.startsWith("fill ")).map((entry) => entry.slice(5));
    expect(fills).toEqual([...BUCKET_COLORS]);
    expect(log[0]).toBe("transform 2,0,0,2,0,0");
    expect(log.indexOf("clip")).toBeGreaterThan(-1);
    expect(log.indexOf("clip")).toBeLessThan(log.indexOf("arc"));
  });

  it("draws the reference as a diamond (lines), not a circle", () => {
    const { context, log } = recorder();
    paintScatter(context, spec([row(100, 1e-2)], new Uint8Array([BUCKET_REFERENCE])));
    expect(log).toContain("line");
    expect(log).not.toContain("arc");
  });

  it("skips rows outside the panel, and rows whose p is not a probability", () => {
    const rows = [row(10, 1e-2), row(300, 1e-2), row(100, 1e-2), row(110, Number.NaN)];
    const { context } = recorder();
    expect(paintScatter(context, spec(rows, new Uint8Array(4)))).toBe(1);
  });

  it("runs the underlay after the clip and before the first dot, so the fill sits behind them", () => {
    const { context, log } = recorder();
    paintScatter(context, {
      ...spec([row(100, 1e-2)], new Uint8Array([1])),
      underlay: (ctx) => { ctx.beginPath(); ctx.stroke(); log.push("underlay"); },
    });
    expect(log.indexOf("underlay")).toBeGreaterThan(log.indexOf("clip"));
    expect(log.indexOf("underlay")).toBeLessThan(log.indexOf("arc"));
  });

  it("runs beforeReference after non-reference buckets and right before the reference diamond, inside the clip", () => {
    const { context, log } = recorder();
    paintScatter(context, {
      ...spec([row(100, 1e-2), row(110, 1e-2)], new Uint8Array([5, BUCKET_REFERENCE])),
      beforeReference: (ctx) => { ctx.beginPath(); ctx.stroke(); log.push("beforeReference"); },
    });
    const at = log.indexOf("beforeReference");
    expect(at).toBeGreaterThan(log.indexOf("clip"));
    expect(at).toBeGreaterThan(log.indexOf(`fill ${BUCKET_COLORS[5]}`));
    expect(at).toBeLessThan(log.indexOf(`fill ${BUCKET_COLORS[BUCKET_REFERENCE]}`));
    expect(at).toBeLessThan(log.indexOf("restore"));
  });

  it("clears and still returns zero for an empty window", () => {
    const { context, log } = recorder();
    expect(paintScatter(context, spec([], new Uint8Array(0)))).toBe(0);
    expect(log).toContain("clear");
  });

  it("survives a nonsense device pixel ratio", () => {
    const { context, log } = recorder();
    paintScatter(context, { ...spec([], new Uint8Array(0)), devicePixelRatio: Number.NaN });
    expect(log[0]).toBe("transform 1,0,0,1,0,0");
  });
});

describe("nearestRow", () => {
  const rows = [row(100, 1e-2), row(103, 1e-2), row(200, 1e-2)];
  const x = (bp: number) => bp;
  const y = (q: number) => 100 - q * 10;

  it("finds the closest row within the radius, and -1 beyond it", () => {
    const buckets = new Uint8Array(3);
    expect(nearestRow(rows, buckets, x, y, 101, 80, 10)).toBe(0);
    expect(nearestRow(rows, buckets, x, y, 102, 80, 10)).toBe(1);
    expect(nearestRow(rows, buckets, x, y, 150, 80, 10)).toBe(-1);
  });

  it("prefers the reference on a near tie", () => {
    const buckets = new Uint8Array([0, BUCKET_REFERENCE, 0]);
    expect(nearestRow(rows, buckets, x, y, 101.6, 80, 10)).toBe(1);
  });

  it("ignores rows with no usable p", () => {
    expect(nearestRow([row(100, Number.NaN)], new Uint8Array(1), x, y, 100, 100, 10)).toBe(-1);
  });

  it("matches unindexed paintScatter and nearestRow when using buildScatterIndex with binary-search bounds", () => {
    const sorted = Array.from({ length: 120 }, (_, i) => row(100 + i * 2, i === 60 ? 0 : 10 ** -(1 + (i % 8))));
    const ld = new Map<string, number>([["220:A:G", 1], ["216:A:G", 0.85], ["120:A:G", 0.25]]);
    const index = buildScatterIndex(sorted, ld, "220:A:G");
    expect(index.posSorted).toBe(true);
    expect(index.hasUnderflow).toBe(true);
    expect(index.maxQ).toBe(323);

    const a = recorder();
    const b = recorder();
    const box = { left: 140, right: 240, top: 0, bottom: 400 };
    const plainDrawn = paintScatter(a.context, {
      rows: sorted, buckets: index.buckets, box, width: 300, height: 400, devicePixelRatio: 1, radius: 3.5,
      x: (bp) => bp, y: (q) => 400 - q,
    });
    const indexedDrawn = paintScatter(b.context, {
      rows: sorted, buckets: index.buckets, index, xRange: { minBp: 135, maxBp: 245 },
      box, width: 300, height: 400, devicePixelRatio: 1, radius: 3.5,
      x: (bp) => bp, y: (q) => 400 - q,
    });
    expect(indexedDrawn).toBe(plainDrawn);
    expect(b.log).toEqual(a.log);

    const hitPlain = nearestRow(sorted, index.buckets, (bp) => bp, (q) => 400 - q, 220, 77, 11);
    const hitIndexed = nearestRow(sorted, index.buckets, (bp) => bp, (q) => 400 - q, 220, 77, 11, index, { minBp: 209, maxBp: 231 });
    expect(hitIndexed).toBe(60);
    expect(hitIndexed).toBe(hitPlain);
  });

  it("enforces strict hit radius for BUCKET_REFERENCE and rejects rows outside xBounds", () => {
    const refRows = [row(100, 1e-2), row(112, 1e-2)];
    const refBuckets = new Uint8Array([0, BUCKET_REFERENCE]);
    // Distance to reference at x=112 from px=100 is 12px > radius=11px, even though 12^2 * 0.5 = 72 < 121.
    expect(nearestRow(refRows, refBuckets, x, y, 100, 80, 11)).toBe(0);
    // With only the reference 12px away (> 11px), returns -1 instead of inflating radius by sqrt(2).
    expect(nearestRow([row(112, 1e-2)], new Uint8Array([BUCKET_REFERENCE]), x, y, 100, 80, 11)).toBe(-1);

    // Clipped row at x=98 (outside minX=99) is closer to px=100 than visible row at x=104, but must not shadow it.
    const edgeRows = [row(98, 1e-2), row(104, 1e-2)];
    const edgeBuckets = new Uint8Array([0, 0]);
    expect(nearestRow(edgeRows, edgeBuckets, x, y, 100, 80, 11, undefined, undefined, { minX: 99, maxX: 200 })).toBe(1);
  });

  it("computes visibleScatterStats strictly over [start, end] for sorted and unsorted rows", () => {
    const sorted = [row(100, 0), row(200, 1e-5), row(300, 1e-8), row(400, 1e-320)];
    const sortedIdx = buildScatterIndex(sorted, null, null);
    expect(visibleScatterStats(sortedIdx, 150, 350)).toEqual({ maxQ: 8, hasUnderflow: false });
    expect(visibleScatterStats(sortedIdx, 50, 250)).toEqual({ maxQ: 323, hasUnderflow: true });

    const unsorted = [row(400, 0), row(200, 1e-6), row(100, 1e-3)];
    const unsortedIdx = buildScatterIndex(unsorted, null, null);
    expect(unsortedIdx.posSorted).toBe(false);
    expect(visibleScatterStats(unsortedIdx, 150, 350)).toEqual({ maxQ: 6, hasUnderflow: false });
  });
});
