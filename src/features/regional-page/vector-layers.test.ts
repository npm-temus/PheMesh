import { describe, expect, it } from "vitest";
import type { RegionRow } from "@/features/regional-page/contracts";
import { BUCKET_COLORS, BUCKET_REFERENCE } from "@/features/regional-page/scatter";
import { clipCurveToX, regionalVectorLayers } from "@/features/regional-page/vector-layers";

const row = (pos: number, p: number): RegionRow => [pos, "A", "G", p, null, null, null, null, null];
const box = { left: 50, right: 250, top: 20, bottom: 120, dataTop: 30 };
const base = { x: (bp: number) => bp, y: (q: number) => 120 - q * 10, box, radius: 3.6, recomb: null };

const parse = (markup: string) => new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg">${markup}</svg>`, "image/svg+xml");

describe("regionalVectorLayers", () => {
  it("writes the dots in bucket order, weakest LD first and the reference last, each group in its colour", () => {
    const rows = [row(100, 1e-2), row(110, 1e-2), row(120, 1e-2), row(130, 1e-2)];
    const buckets = new Uint8Array([BUCKET_REFERENCE, 5, 0, 1]);
    const { markup, drawn } = regionalVectorLayers({ ...base, rows, buckets });
    expect(drawn).toBe(4);
    const doc = parse(markup);
    const groups = [...doc.querySelectorAll("[data-bucket]")];
    expect(groups.map((group) => Number(group.getAttribute("data-bucket")))).toEqual([0, 1, 5, BUCKET_REFERENCE]);
    expect(groups.map((group) => group.getAttribute("fill"))).toEqual([0, 1, 5, BUCKET_REFERENCE].map((bucket) => BUCKET_COLORS[bucket]));
    expect(doc.querySelectorAll("circle")).toHaveLength(3);
    expect(doc.querySelectorAll("path")).toHaveLength(1);
  });

  it("draws the reference as a diamond, opaque, and the rest as slightly translucent circles", () => {
    const { markup } = regionalVectorLayers({ ...base, rows: [row(100, 1e-2), row(110, 1e-2)], buckets: new Uint8Array([BUCKET_REFERENCE, 2]) });
    const doc = parse(markup);
    expect(doc.querySelector(`[data-bucket="${BUCKET_REFERENCE}"]`)!.getAttribute("fill-opacity")).toBe("1");
    expect(doc.querySelector('[data-bucket="2"]')!.getAttribute("fill-opacity")).toBe("0.88");
  });

  it("writes no dot whose centre is outside the panel, nor one with no usable p", () => {
    const rows = [row(10, 1e-2), row(300, 1e-2), row(100, 1e-2), row(110, Number.NaN), row(120, 1e-30)];
    const { markup, drawn } = regionalVectorLayers({ ...base, rows, buckets: new Uint8Array(5) });
    // 1e-30 is q 30, which is above the panel (y = -180).
    expect(drawn).toBe(1);
    expect(parse(markup).querySelectorAll("circle")).toHaveLength(1);
  });

  it("rounds positions to two places, so a large window does not write a long file", () => {
    const { markup } = regionalVectorLayers({ ...base, x: (bp) => bp + 0.123456, rows: [row(100, 1e-2)], buckets: new Uint8Array(1) });
    expect(markup).toContain('cx="100.12"');
  });

  it("writes an empty window as an empty layer", () => {
    expect(regionalVectorLayers({ ...base, rows: [], buckets: new Uint8Array(0) })).toEqual({ markup: '<g data-layer="regional-scatter"></g>', drawn: 0 });
  });

  it("writes the recombination area fill under dots, and the halo and curve over LD buckets before the reference diamond", () => {
    const recomb = { pos: [0, 100, 200, 400], rate: [0, 50, 100, 0] };
    const { markup } = regionalVectorLayers({
      ...base,
      rows: [row(100, 1e-2), row(150, 1e-3)],
      buckets: new Uint8Array([1, BUCKET_REFERENCE]),
      recomb,
    });
    const doc = parse(markup);
    const area = doc.querySelector('polygon[data-layer="recombination-area"]')!;
    expect(area).not.toBeNull();
    const areaPoints = area.getAttribute("points")!.split(" ").map((pair) => pair.split(",").map(Number));
    expect(areaPoints[0]).toEqual([50, box.bottom]);
    expect(areaPoints.at(-1)).toEqual([250, box.bottom]);

    const polylines = [...doc.querySelectorAll('polyline[data-layer="recombination"]')];
    expect(polylines).toHaveLength(2);
    const points = polylines[1].getAttribute("points")!.split(" ").map((pair) => pair.split(",").map(Number));
    expect(points.every(([px]) => px >= 50 && px <= 250)).toBe(true);
    // It enters at the left edge and leaves at the right, rather than starting at the first point inside.
    expect(points[0][0]).toBe(50);
    expect(points.at(-1)![0]).toBe(250);
    expect(polylines[0].getAttribute("points")).toBe(polylines[1].getAttribute("points"));

    const polygonOffset = markup.indexOf("<polygon");
    const ldBucketOffset = markup.indexOf('<g data-bucket="1"');
    const polylineOffset = markup.indexOf("<polyline");
    const refBucketOffset = markup.indexOf(`<g data-bucket="${BUCKET_REFERENCE}"`);
    expect(polygonOffset).toBeLessThan(ldBucketOffset);
    expect(ldBucketOffset).toBeLessThan(polylineOffset);
    expect(polylineOffset).toBeLessThan(refBucketOffset);
  });

  it("has no curve line or area fill when it has no curve, or none inside the panel", () => {
    const empty = regionalVectorLayers({ ...base, rows: [], buckets: new Uint8Array(0), recomb: { pos: [], rate: [] } }).markup;
    expect(empty).not.toContain("polyline");
    expect(empty).not.toContain("polygon");
    const outside = regionalVectorLayers({ ...base, rows: [], buckets: new Uint8Array(0), recomb: { pos: [300, 400], rate: [1, 2] } }).markup;
    expect(outside).not.toContain("polyline");
    expect(outside).not.toContain("polygon");
  });

  it("uses SVG 1.1 hex strokes, teal recombination contrast, white halo, area fill, and opacity attributes rather than rgba()", () => {
    const recomb = { pos: [50, 250], rate: [10, 60] };
    const { markup } = regionalVectorLayers({ ...base, rows: [row(100, 1e-2)], buckets: new Uint8Array([0]), recomb });
    expect(markup).not.toContain("rgba(");
    const doc = parse(markup);
    const area = doc.querySelector('polygon[data-layer="recombination-area"]');
    expect(area?.getAttribute("fill")).toBe("#0f766e");
    expect(area?.getAttribute("fill-opacity")).toBe("0.075");
    expect(area?.getAttribute("stroke")).toBe("none");

    const polylines = [...doc.querySelectorAll('polyline[data-layer="recombination"]')];
    expect(polylines).toHaveLength(2);
    expect(polylines[0].getAttribute("data-recomb-halo")).toBe("true");
    expect(polylines[0].getAttribute("stroke")).toBe("#ffffff");
    expect(polylines[0].getAttribute("stroke-opacity")).toBe("0.88");
    expect(polylines[0].getAttribute("stroke-width")).toBe("3.6");
    expect(polylines[1].getAttribute("stroke")).toBe("#0f766e");
    expect(polylines[1].getAttribute("stroke-opacity")).toBe("0.88");
    expect(polylines[1].getAttribute("stroke-width")).toBe("1.8");

    expect(doc.querySelector("[data-bucket='0']")?.getAttribute("stroke")).toBe("#0f172a");
    expect(doc.querySelector("[data-bucket='0']")?.getAttribute("stroke-opacity")).toBe("0.32");
  });

  it("confines the recombination curve to recombBox when supplied for a broken y-axis", () => {
    const recomb = { pos: [50, 250], rate: [0, 100] };
    const recombBox = { left: 50, right: 250, dataTop: 70, bottom: 120 };
    const { markup } = regionalVectorLayers({ ...base, recombBox, rows: [row(100, 1e-2)], buckets: new Uint8Array([0]), recomb });
    const doc = parse(markup);
    const polyline = doc.querySelectorAll('polyline[data-layer="recombination"]')[1]!;
    expect(polyline.getAttribute("points")).toBe("50,120 250,70");
  });
});

describe("clipCurveToX", () => {
  const curve: Array<[number, number]> = [[0, 0], [100, 100], [200, 0], [300, 100]];

  it("keeps what is inside and interpolates where the curve crosses an edge", () => {
    expect(clipCurveToX(curve, 50, 250)).toEqual([[50, 50], [100, 100], [200, 0], [250, 50]]);
  });

  it("returns the whole curve when it is inside", () => {
    expect(clipCurveToX(curve, -10, 400)).toEqual(curve);
  });

  it("handles one segment that spans the whole panel", () => {
    expect(clipCurveToX([[0, 0], [100, 100]], 25, 75)).toEqual([[25, 25], [75, 75]]);
  });

  it("returns nothing for a curve wholly outside", () => {
    expect(clipCurveToX(curve, 500, 600)).toEqual([]);
    expect(clipCurveToX(curve, -100, -10)).toEqual([]);
    expect(clipCurveToX([], 0, 10)).toEqual([]);
  });
});
