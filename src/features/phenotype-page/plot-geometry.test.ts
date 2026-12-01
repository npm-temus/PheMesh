import { describe, expect, it } from "vitest";
import {
  buildPlacedIndex,
  nearestPointInIndex,
  placeLabels,
  plotDims,
  plotFrame,
  viewportFor,
  type Placed,
} from "@/features/phenotype-page/plot-geometry";
import type { ManhattanBandModel, ManhattanFrame, ManhattanPointModel } from "@/features/visualizations-next/phenotype/manhattan/contracts";

/** Outer radius of the selected locus ring (`r = 11`, `strokeWidth = 2` in `plot-marks.tsx`). */
const SELECTED_RING_OUTER_RADIUS = 12;

describe("plotDims", () => {
  it("lays a wide plot out with the desktop gutter and height", () => {
    const dims = plotDims(900);
    expect(dims).toMatchObject({ width: 900, compact: false, left: 46, right: 890 });
    expect(dims.bottom - dims.dataTop).toBe(300);
  });

  it("switches to the compact layout below 640px", () => {
    const dims = plotDims(375);
    expect(dims).toMatchObject({ compact: true, left: 40 });
    expect(dims.bottom - dims.dataTop).toBe(220);
  });

  it("leaves ample headroom above the strongest value so its 12px outer selection ring never clips the top border", () => {
    expect(plotDims(375).dataTop - plotDims(375).top).toBe(20);
    expect(plotDims(900).dataTop - plotDims(900).top).toBe(24);
    for (const width of [320, 700, 1200]) {
      const dims = plotDims(width);
      const headroom = dims.dataTop - dims.top;
      // The selection ring is 12px in outer radius (r = 11, strokeWidth = 2) and mp-ping scales to 17.6px.
      expect(headroom).toBeGreaterThanOrEqual(20);
      expect(headroom - SELECTED_RING_OUTER_RADIUS).toBeGreaterThanOrEqual(8);
    }
  });

  it("leaves horizontal inset at both edges so chr 1 and chr 22 dots and their 12px selection ring never clip the side borders", () => {
    for (const width of [320, 375, 640, 700, 900, 1200]) {
      const dims = plotDims(width);
      const leftInset = dims.dataLeft - dims.left;
      const rightInset = dims.right - dims.dataRight;
      // Clears both the 12px outer selection ring and the 17.6px mp-ping peak.
      expect(leftInset).toBeGreaterThanOrEqual(18);
      expect(rightInset).toBeGreaterThanOrEqual(18);
      expect(leftInset - SELECTED_RING_OUTER_RADIUS).toBeGreaterThanOrEqual(6);
      expect(rightInset - SELECTED_RING_OUTER_RADIUS).toBeGreaterThanOrEqual(6);
      expect(dims.dataRight).toBeGreaterThan(dims.dataLeft);
    }
  });

  it("never collapses to nothing before the container has been measured", () => {
    expect(plotDims(0).width).toBeGreaterThan(0);
    expect(plotDims(0).dataRight).toBeGreaterThan(plotDims(0).dataLeft);
  });

  it("maps the data inside the headroom and side insets, not onto the clip edges", () => {
    const dims = plotDims(900);
    const frame = plotFrame(dims);
    expect(frame.left).toBe(dims.dataLeft);
    expect(frame.right).toBe(dims.dataRight);
    expect(frame.top).toBe(dims.dataTop);
    expect(frame.bottom).toBe(dims.bottom);
  });
});

describe("viewportFor", () => {
  const frame: ManhattanFrame = { width: 1200, height: 520, left: 60, right: 1190, top: 20, bottom: 440 };
  const band: ManhattanBandModel = { chrom: "3", length: 198_295_559, x0: 200, x1: 300, labelX: 250, color: "#000" };

  it("is the whole frame with no chromosome", () => {
    expect(viewportFor(frame, null)).toEqual({ x0: 60, x1: 1190, y0: 20, y1: 440 });
  });

  it("is one chromosome with a margin, and never outside the frame", () => {
    expect(viewportFor(frame, band)).toEqual({ x0: 196, x1: 304, y0: 20, y1: 440 });
    const edge = viewportFor(frame, { ...band, x0: 61, x1: 1189 });
    expect(edge.x0).toBeGreaterThanOrEqual(60);
    expect(edge.x1).toBeLessThanOrEqual(1190);
  });
});

describe("placeLabels", () => {
  const bounds = { left: 46, right: 800, top: 22 };

  it("labels a lone lead beside it without an unnecessary leader", () => {
    expect(placeLabels([{ x: 400, y: 120, text: "POC5" }], bounds, 6)).toEqual([{ x: 410, y: 120, text: "POC5", anchor: "start" }]);
  });

  it("never lets two labels overlap: the second moves, or is dropped", () => {
    const placed = placeLabels(
      [
        { x: 400, y: 120, text: "ADIPOQ" },
        { x: 405, y: 122, text: "APOA5" },
      ],
      bounds,
      6,
    );
    for (const a of placed) {
      for (const b of placed) {
        if (a === b) continue;
        const aw = a.text.length * 8;
        const bw = b.text.length * 8;
        const a0 = a.anchor === "start" ? a.x : a.anchor === "end" ? a.x - aw : a.x - aw / 2;
        const b0 = b.anchor === "start" ? b.x : b.anchor === "end" ? b.x - bw : b.x - bw / 2;
        const overlapsX = a0 < b0 + bw + 6 && a0 + aw > b0 - 6;
        expect(overlapsX && Math.abs(a.y - b.y) < 14).toBe(false);
      }
    }
  });

  it("flips a label that would run off the right edge to the lead's left", () => {
    const [label] = placeLabels([{ x: 780, y: 120, text: "TCF7L2" }], bounds, 6);
    expect(label.anchor).toBe("end");
  });

  it("drops a label that fits nowhere rather than overprinting", () => {
    expect(placeLabels([{ x: 790, y: 24, text: "A_VERY_LONG_GENE_SYMBOL" }], bounds, 6)).toEqual([]);
  });

  it("stops at the limit", () => {
    const many = Array.from({ length: 10 }, (_, index) => ({ x: 100 + index * 70, y: 120, text: "G" }));
    expect(placeLabels(many, bounds, 3)).toHaveLength(3);
  });

  it("lifts a peak sitting on an avoided threshold line cleanly above it using centered-above placement with a leader", () => {
    const thresholdY = 268;
    const [label] = placeLabels([{ x: 300, y: 267, text: "IQCJ-SCHIP1" }], bounds, 6, {
      avoidY: [thresholdY, 281],
    });
    expect(label).toBeDefined();
    expect(label.anchor).toBe("middle");
    expect(label.x).toBe(300);
    expect(label.y).toBe(254);
    expect(Math.abs(label.y - thresholdY)).toBeGreaterThanOrEqual(9);
    expect(label.leader).toBeDefined();
  });

  it("uses the higher nudged-up offset when a peak sits slightly below a threshold line", () => {
    const thresholdY = 268;
    const [label] = placeLabels([{ x: 300, y: 274, text: "NEAR_LINE" }], bounds, 6, {
      avoidY: [thresholdY, 281],
    });
    expect(label).toBeDefined();
    expect(label.y).toBe(258);
    expect(Math.abs(label.y - thresholdY)).toBeGreaterThanOrEqual(9);
    expect(label.leader).toBeDefined();
  });

  it("checks horizontal bounds accurately for centered-above labels near plot edges", () => {
    const [leftEdge] = placeLabels([{ x: 58, y: 268, text: "IQCJ-SCHIP1" }], bounds, 6, {
      avoidY: [268],
    });
    expect(leftEdge).toBeDefined();
    expect(leftEdge.anchor).toBe("start");
    expect(leftEdge.x).toBeGreaterThanOrEqual(bounds.left + 3);

    const [rightEdge] = placeLabels([{ x: 785, y: 268, text: "IQCJ-SCHIP1" }], bounds, 6, {
      avoidY: [268],
    });
    expect(rightEdge).toBeDefined();
    expect(rightEdge.anchor).toBe("end");
    expect(rightEdge.x).toBeLessThanOrEqual(bounds.right - 3);
  });

  it("avoids covering other peak and non-lead tower dots while ignoring its own anchor dot", () => {
    const dots = [
      { x: 300, y: 120 },
      { x: 325, y: 120 },
    ];
    const [label] = placeLabels([{ x: 300, y: 120, text: "HLA-B" }], bounds, 6, { dots });
    // Right placement [310..350] would cover the neighbouring dot at x=325, so it flips left.
    expect(label).toEqual({ x: 290, y: 120, text: "HLA-B", anchor: "end" });
  });

  it("avoids dense stacked non-lead LD tower dots around a peak such as CCND3", () => {
    const towerDots = [
      { x: 380, y: 140 }, // anchor
      // Dense LD tower just right of CCND3
      { x: 396, y: 140 },
      { x: 404, y: 142 },
      { x: 412, y: 138 },
      // Another tower dot just left
      { x: 355, y: 140 },
    ];
    const [label] = placeLabels([{ x: 380, y: 140, text: "CCND3" }], bounds, 6, { dots: towerDots });
    expect(label).toBeDefined();
    const width = label.text.length * 8;
    const x0 = label.anchor === "start" ? label.x : label.anchor === "end" ? label.x - width : label.x - width / 2;
    const x1 = x0 + width;
    for (const dot of towerDots.slice(1)) {
      const collides = dot.x > x0 - 5 && dot.x < x1 + 5 && Math.abs(dot.y - label.y) < 8;
      expect(collides).toBe(false);
    }
  });

  it("avoids rectangular obstacles such as right-edge threshold badges", () => {
    const [label] = placeLabels([{ x: 710, y: 255, text: "CHR_X" }], bounds, 6, {
      avoidBoxes: [{ x0: 715, x1: 797, y0: 245, y1: 265 }],
    });
    expect(label).toBeDefined();
    expect(label.anchor).toBe("end");
    expect(label.x).toBe(700);
  });

  it("keeps side labels at least 16px clear of the selected dot's 12px ring", () => {
    const [label] = placeLabels([{ x: 400, y: 46, text: "HBS1L" }], bounds, 6, {
      selectedDot: { x: 400, y: 46 },
    });
    expect(label).toBeDefined();
    expect(label.anchor).toBe("start");
    expect(label.x - 400).toBeGreaterThanOrEqual(16);
    expect(label.leader).toBeUndefined();
  });

  it("prefers staying inside the candidate's chromosome band before crossing into a neighbour", () => {
    // Dot near chr 6 left edge [350, 440], with a dot blocking its immediate right slot at y=120.
    const [label] = placeLabels(
      [{ x: 358, y: 120, text: "H2BC11", chromBounds: [350, 440] }],
      bounds,
      6,
      { dots: [{ x: 358, y: 120 }, { x: 385, y: 120 }] },
    );
    expect(label).toBeDefined();
    const width = label.text.length * 8;
    const x0 = label.anchor === "start" ? label.x : label.anchor === "end" ? label.x - width : label.x - width / 2;
    const x1 = x0 + width;
    // Prefers lifted in-band placement inside chr 6 rather than flipping left into chr 5.
    expect(x0).toBeGreaterThanOrEqual(348);
    expect(x1).toBeLessThanOrEqual(442);
    expect(label.y).toBeLessThan(120);
  });

  it("emits a leader line when forced to cross its chromosome boundary", () => {
    // Narrow chromosome band [350, 385] cannot hold a 48px label inside it at any height.
    const [label] = placeLabels(
      [{ x: 356, y: 120, text: "H2BC11", chromBounds: [350, 385] }],
      bounds,
      6,
    );
    expect(label).toBeDefined();
    expect(label.leader).toBeDefined();
    expect(Math.hypot(label.leader!.x2 - label.leader!.x1, label.leader!.y2 - label.leader!.y1)).toBeGreaterThan(1);
  });

  it("avoids all colliding dots accurately on a dense 2,000-dot MHC tower using the spatial grid", () => {
    const denseDots: Array<{ x: number; y: number }> = [];
    // 1,500 low-q background dots across the plot + 500 dense tower dots on chr 6 [360..420]
    for (let i = 0; i < 1500; i += 1) {
      denseDots.push({ x: 50 + (i % 740), y: 200 + (i % 140) });
    }
    for (let i = 0; i < 500; i += 1) {
      denseDots.push({ x: 365 + (i % 50), y: 50 + (i % 180) });
    }
    const candidates = [
      { x: 380, y: 80, text: "HLA-B", chromBounds: [350, 440] as const },
      { x: 390, y: 95, text: "CCND3", chromBounds: [350, 440] as const },
      { x: 180, y: 70, text: "PCSK9", chromBounds: [120, 240] as const },
      { x: 600, y: 65, text: "APOE", chromBounds: [560, 660] as const },
    ];
    for (const c of candidates) denseDots.push({ x: c.x, y: c.y });

    const placed = placeLabels(candidates, bounds, 6, { dots: denseDots });
    expect(placed.length).toBeGreaterThanOrEqual(2);
    for (const label of placed) {
      const candidate = candidates.find((c) => c.text === label.text)!;
      const width = label.text.length * 8;
      const x0 = label.anchor === "start" ? label.x : label.anchor === "end" ? label.x - width : label.x - width / 2;
      const x1 = x0 + width;
      for (const dot of denseDots) {
        if (Math.abs(dot.x - candidate.x) < 0.5 && Math.abs(dot.y - candidate.y) < 0.5) continue;
        const collides = dot.x > x0 - 5 && dot.x < x1 + 5 && Math.abs(dot.y - label.y) < 8;
        expect(collides, `${label.text} collides with (${dot.x},${dot.y})`).toBe(false);
      }
    }
  });
});

describe("nearestPointInIndex over the bucketed spatial index", () => {
  const frame: ManhattanFrame = { width: 800, height: 374, left: 46, right: 790, top: 46, bottom: 346 };
  const point = (id: string, isPeak: boolean) => ({ variantId: id, isPeak }) as unknown as ManhattanPointModel;

  it("picks the nearest point within the radius, and nothing beyond it", () => {
    const entries: Placed[] = [{ point: point("a", true), x: 100, y: 100 }, { point: point("b", true), x: 140, y: 100 }];
    const index = buildPlacedIndex(entries, frame);
    expect(nearestPointInIndex(index, 104, 100, 14)?.point.variantId).toBe("a");
    expect(nearestPointInIndex(index, 100, 160, 14)).toBeNull();
  });

  it("enforces distance <= radius before applying peak tie-break preference (no 1.29x radius inflation)", () => {
    const entries: Placed[] = [{ point: point("peak", true), x: 100, y: 100 }];
    const index = buildPlacedIndex(entries, frame);
    // 16px > 14px radius; previously 16^2 * 0.6 = 153.6 < 196 falsely matched.
    expect(nearestPointInIndex(index, 116, 100, 14)).toBeNull();
    // Exactly at 14px boundary still matches.
    expect(nearestPointInIndex(index, 114, 100, 14)?.point.variantId).toBe("peak");
  });

  it("prefers a lead to an ordinary variant that is slightly nearer inside the radius", () => {
    // 5px to the ordinary variant, 6px to the lead: near enough to a tie that the lead wins.
    const entries: Placed[] = [{ point: point("ordinary", false), x: 100, y: 100 }, { point: point("lead", true), x: 111, y: 100 }];
    const index = buildPlacedIndex(entries, frame);
    expect(nearestPointInIndex(index, 105, 100, 14)?.point.variantId).toBe("lead");
  });

  it("still picks an ordinary variant that is clearly nearer than any lead", () => {
    const entries: Placed[] = [{ point: point("ordinary", false), x: 100, y: 100 }, { point: point("lead", true), x: 112, y: 100 }];
    const index = buildPlacedIndex(entries, frame);
    expect(nearestPointInIndex(index, 101, 100, 14)?.point.variantId).toBe("ordinary");
  });

  it("reaches further for a finger than for a mouse", () => {
    const entries: Placed[] = [{ point: point("a", true), x: 100, y: 100 }];
    const index = buildPlacedIndex(entries, frame);
    expect(nearestPointInIndex(index, 100, 120, 14)).toBeNull();
    expect(nearestPointInIndex(index, 100, 120, 26)?.point.variantId).toBe("a");
  });
});
