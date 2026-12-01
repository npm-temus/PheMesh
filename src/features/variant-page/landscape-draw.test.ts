import { afterEach, describe, expect, it } from "vitest";
import type { RecordedCanvasCall, RecordingCanvasContext } from "../../../test/setup-vitest";
import { type FamilyView } from "@/features/variant-page/family";
import { drawBase, drawGlyph, drawOverlay, type OverlayMark } from "@/features/variant-page/landscape-draw";
import { buildGeometry, TOP_PAD, type Geometry } from "@/features/variant-page/landscape-geometry";
import { makeRow, sampleView, smallRows, syntheticRows } from "@/features/variant-page/test-fixtures";
import { SAMPLE_ANCESTRY_IDS as ANCESTRIES, SAMPLE_LOOKUP } from "@/lib/ancestry-fixtures";

/**
 * The painter, run for real against the repo's recording 2D context (see
 * test/setup-vitest.ts). jsdom rasterises nothing, but the recorder says exactly
 * what was drawn, in what order, under which style, and where.
 *
 * Expected coordinates are worked out by hand, as in landscape-geometry.test.ts:
 * smallRows() at 900px is four lanes of 100px at y = 24 + 128 * lane, a 46px left
 * margin, 840px of plot and 140px per phenotype (phenotype t centred on
 * x = 46 + 140 * (t + 0.5)); the y axis runs 0..15.
 */

type Call = RecordedCanvasCall;

const FONT = "Test Sans";
const TAU = 6.2832;

afterEach(() => { document.body.innerHTML = ""; });

function context() {
  const canvas = document.createElement("canvas");
  document.body.append(canvas); // the recorder only serves a canvas that is mounted
  const ctx = canvas.getContext("2d")!;
  return { ctx, calls: (ctx as unknown as RecordingCanvasContext).calls };
}

function paintBase(view: FamilyView, options: { width?: number; compact?: boolean } = {}) {
  const { ctx, calls } = context();
  const compact = options.compact ?? false;
  const geo = buildGeometry(view, options.width ?? 900, compact);
  drawBase(ctx, geo, view, { fontFamily: FONT, compact });
  return { geo, calls };
}

function paintOverlay(view: FamilyView, marks: readonly OverlayMark[], options: { width?: number; compact?: boolean } = {}) {
  const { ctx, calls } = context();
  const geo = buildGeometry(view, options.width ?? 900, options.compact ?? false);
  drawOverlay(ctx, geo, view, marks);
  return { geo, calls };
}

const only = (calls: readonly Call[], method: Call["method"]) => calls.filter((call) => call.method === method);
const texts = (calls: readonly Call[]) => only(calls, "fillText").map((call) => call.text!);

type Glyph = Readonly<{ shape: "up" | "down" | "diamond"; x: number; y: number; scale: number; fill: Call; stroke: Call }>;

/**
 * Every closed marker path, read back as the shape, centre and scale it was drawn at.
 * drawGlyph's vertices lie 7 * scale from the centre at the apex and 6 * scale at the base.
 */
function glyphsOf(calls: readonly Call[]): Glyph[] {
  const found: Glyph[] = [];
  calls.forEach((call, i) => {
    if (call.method !== "closePath") return;
    const segments: Call[] = [];
    let j = i - 1;
    while (j >= 0 && calls[j].method === "lineTo") segments.unshift(calls[j--]);
    const start = calls[j];
    if (start?.method !== "moveTo") return;
    const [fill, stroke] = [calls[i + 1], calls[i + 2]];
    if (segments.length === 2) {
      const up = start.args[1] < segments[0].args[1];
      const scale = Math.abs(segments[0].args[1] - start.args[1]) / 13;
      found.push({ shape: up ? "up" : "down", x: start.args[0], y: start.args[1] + (up ? 7 : -7) * scale, scale, fill, stroke });
    } else if (segments.length === 3) {
      const scale = (segments[0].args[0] - start.args[0]) / 7;
      found.push({ shape: "diamond", x: start.args[0], y: start.args[1] + 7 * scale, scale, fill, stroke });
    }
  });
  return found;
}

type Line = Readonly<{ y: number; x0: number; x1: number; dashed: boolean }>;

/** Every horizontal stroked segment (a gridline or a threshold line), with whether a dash pattern was active. */
function horizontalLines(calls: readonly Call[]): Line[] {
  const lines: Line[] = [];
  let dashed = false;
  calls.forEach((call, i) => {
    if (call.method === "setLineDash") dashed = call.args.length > 0;
    if (call.method !== "stroke") return;
    const [a, b] = [calls[i - 2], calls[i - 1]];
    if (a?.method === "moveTo" && b?.method === "lineTo" && a.args[1] === b.args[1]) {
      lines.push({ y: a.args[1], x0: a.args[0], x1: b.args[0], dashed });
    }
  });
  return lines;
}

/** Every stroke, with whether a dash pattern was active when it was drawn. */
function strokesWithDash(calls: readonly Call[]): { call: Call; dashed: boolean }[] {
  const found: { call: Call; dashed: boolean }[] = [];
  let dashed = false;
  for (const call of calls) {
    if (call.method === "setLineDash") dashed = call.args.length > 0;
    else if (call.method === "stroke" || call.method === "strokeRect") found.push({ call, dashed });
  }
  return found;
}

/** Axis-break marks: a path of one move and three lines that is stroked and left open. */
function zigzags(calls: readonly Call[]): Call[][] {
  const found: Call[][] = [];
  calls.forEach((call, i) => {
    if (call.method !== "stroke") return;
    const path = calls.slice(i - 4, i);
    if (path.map((c) => c.method).join() === "moveTo,lineTo,lineTo,lineTo") found.push(path);
  });
  return found;
}

/** Where `view`'s mark for `code` in `lane` was placed. */
function markOf(view: FamilyView, geo: Geometry, code: string, lane: number): number {
  const t = view.indexOfCode.get(code);
  for (let mark = geo.panelStart[lane]; mark < geo.panelStart[lane + 1]; mark += 1) {
    if (geo.pointT[mark] === t) return mark;
  }
  throw new Error(`${code} has no mark in lane ${lane}`);
}

const stat = (pval: number, beta: number | null = 0.1) => ({ pval, beta, se: 0.01, af: 0.2, maf: 0.2 });
const codeOf = (index: number) => `t${String(index).padStart(4, "0")}`;
/** `count` phenotypes with one weak All-mega result each, so none is significant. */
const weakView = (count: number) => sampleView(
  Array.from({ length: count }, (_, i) => makeRow(codeOf(i), "C", { "all-mega": stat(0.9) })),
);

const small = sampleView(smallRows());
/** A 1e-120 result takes the axis well past 40, so it is compressed above 20. */
const broken = sampleView([
  makeRow("big", "C", { "all-mega": stat(1e-120), bangladesh: stat(1e-9) }),
  makeRow("small", "C", { "all-mega": stat(0.2), bangladesh: stat(0.3) }),
]);
/** A p = 0 result hits the representable p-value floor (atFloor = 1, q = 323). */
const floored = sampleView([
  makeRow("pinned", "C", { "all-mega": stat(0, 0.4), bangladesh: stat(1e-8, -0.2) }),
  makeRow("small", "C", { "all-mega": stat(0.2), bangladesh: stat(0.3) }),
]);

describe("drawGlyph", () => {
  const draw = (beta: number, scale?: number) => {
    const { ctx, calls } = context();
    drawGlyph(ctx, beta, 10, 20, "#123456", scale);
    return calls;
  };
  const shape = (calls: readonly Call[]) => calls.map((call) => [call.method, ...call.args]);

  it("draws a triangle pointing up for a positive estimate", () => {
    expect(shape(draw(0.5))).toEqual([
      ["beginPath"], ["moveTo", 10, 13], ["lineTo", 3, 26], ["lineTo", 17, 26], ["closePath"], ["fill"], ["stroke"],
    ]);
  });

  it("draws a triangle pointing down for a negative estimate", () => {
    expect(shape(draw(-0.5))).toEqual([
      ["beginPath"], ["moveTo", 10, 27], ["lineTo", 3, 14], ["lineTo", 17, 14], ["closePath"], ["fill"], ["stroke"],
    ]);
  });

  it("draws a diamond for a zero estimate, including negative zero", () => {
    const diamond = [
      ["beginPath"], ["moveTo", 10, 13], ["lineTo", 17, 20], ["lineTo", 10, 27], ["lineTo", 3, 20], ["closePath"], ["fill"], ["stroke"],
    ];
    expect(shape(draw(0))).toEqual(diamond);
    expect(shape(draw(-0))).toEqual(diamond);
  });

  it("draws a circle when no estimate was supplied, because NaN has no sign to show", () => {
    expect(shape(draw(Number.NaN))).toEqual([["beginPath"], ["arc", 10, 20, 6, 0, TAU], ["fill"], ["stroke"]]);
  });

  it("scales every shape about its centre", () => {
    expect(shape(draw(0.5, 0.5)).slice(1, 4)).toEqual([["moveTo", 10, 16.5], ["lineTo", 6.5, 23], ["lineTo", 13.5, 23]]);
    expect(shape(draw(Number.NaN, 0.5))[1]).toEqual(["arc", 10, 20, 3, 0, TAU]);
  });

  it("fills in the colour it is given and edges the shape in white so overlapping markers stay distinct", () => {
    const calls = draw(0.5);
    expect(only(calls, "fill")[0]).toMatchObject({ fillStyle: "#123456", globalAlpha: 1 });
    expect(only(calls, "stroke")[0]).toMatchObject({ strokeStyle: "#fff", lineWidth: 1.4 });
  });
});

describe("drawBase", () => {
  describe("the canvas", () => {
    it("clears the whole canvas before painting anything", () => {
      const { geo, calls } = paintBase(small);
      expect(calls[0]).toMatchObject({ method: "clearRect", args: [0, 0, 900, 542] });
      expect(geo.dims.height).toBe(542);
    });

    it("paints nothing outside the area it clears, in any layout", () => {
      const layouts: [string, FamilyView, { width: number; compact: boolean }][] = [
        ["regular", small, { width: 900, compact: false }],
        ["compact", small, { width: 400, compact: true }],
        ["broken axis", broken, { width: 900, compact: false }],
        ["broken axis, compact", broken, { width: 400, compact: true }],
        ["floored axis", floored, { width: 900, compact: false }],
        ["floored axis, compact", floored, { width: 400, compact: true }],
        ["dense", sampleView(syntheticRows(400)), { width: 900, compact: false }],
      ];
      for (const [name, view, options] of layouts) {
        const { geo, calls } = paintBase(view, options);
        const inside = (x: number, y: number) => x >= 0 && x <= geo.width && y >= 0 && y <= geo.dims.height;
        let checked = 0;
        for (const call of calls) {
          if (call.method === "fillRect" || call.method === "strokeRect") {
            const [x, y, w, h] = call.args;
            expect(inside(x, y) && inside(x + w, y + h), `${name}: ${call.method} ${call.args}`).toBe(true);
            checked += 1;
          } else if (call.method === "arc") {
            const [x, y, r] = call.args;
            expect(inside(x - r, y - r) && inside(x + r, y + r), `${name}: arc ${call.args}`).toBe(true);
            checked += 1;
          } else if (["moveTo", "lineTo", "fillText"].includes(call.method)) {
            expect(inside(call.args[0], call.args[1]), `${name}: ${call.method} ${call.args}`).toBe(true);
            checked += 1;
          }
        }
        expect(checked, name).toBeGreaterThan(30);
      }
    });
  });

  describe("lanes", () => {
    it("gives each lane a plot area, outlined, and shades alternate category runs behind its marks", () => {
      const { geo, calls } = paintBase(small);
      const fills = only(calls, "fillRect").map((call) => call.args);
      const outlines = only(calls, "strokeRect").map((call) => call.args);
      geo.dims.tops.forEach((top, lane) => {
        const area = [46, top, 840, 100];
        expect(fills.some((args) => args.every((value, i) => Math.abs(value - area[i]) < 1e-9))).toBe(true);
        expect(outlines[lane]).toEqual([46.5, top + 0.5, 839, 99]);
        // Runs 1 (phenotype 2) and 3 (phenotype 5) are the odd ones: one 140px band each, in every lane.
        for (const x of [326, 746]) {
          expect(fills.filter((args) => Math.abs(args[0] - x) < 1e-9 && args[1] === top)).toHaveLength(1);
        }
      });
      expect(fills.filter((args) => Math.abs(args[2] - 140) < 1e-9 && args[3] === 100 && args[0] > 100)).toHaveLength(8);
    });

    it("titles each lane with a dot in the ancestry's colour and its name, above the lane's top-left corner", () => {
      const { geo, calls } = paintBase(small);
      const titles = only(calls, "fillText").filter((call) => call.font === `600 12px ${FONT}`);
      expect(titles.map((call) => call.text)).toEqual(ANCESTRIES.map((ancestry) => SAMPLE_LOOKUP.label(ancestry)));
      expect(titles.map((call) => call.text)).toEqual(["All-mega", "Bangladesh", "Pakistan", "Sri Lanka"]);
      titles.forEach((title, lane) => {
        expect(title.args).toEqual([geo.left + 14, geo.dims.tops[lane] - 11]);
        expect(title).toMatchObject({ textAlign: "left", textBaseline: "middle" });
      });
      const dots = only(calls, "arc").filter((call) => call.args[2] === 4);
      expect(dots.map((dot) => dot.args)).toEqual(geo.dims.tops.map((top) => [geo.left + 4, top - 11, 4, 0, TAU]));
      expect(dots.map((dot) => dot.fillStyle)).toEqual(ANCESTRIES.map((ancestry) => SAMPLE_LOOKUP.color(ancestry)));
    });

    it("writes only axis numbers, lane names and category labels: no caption, threshold, lead or axis-break text, and nothing stroked", () => {
      const { calls } = paintBase(small);
      expect(only(calls, "strokeText")).toEqual([]);
      const ticks = ["0", "5", "10", "15"];
      const expected = [
        ...ANCESTRIES.flatMap((ancestry) => [...ticks, SAMPLE_LOOKUP.label(ancestry)]),
        "1 Anthropometry", "2 Clinical chemistry", "3 Lipids", "4 Uncategorized",
      ];
      expect([...texts(calls)].sort()).toEqual([...expected].sort());
      expect(texts(paintBase(broken).calls).some((text) => /axis break|p </i.test(text))).toBe(false);
    });

    it("sets every label in the font family it is given", () => {
      const { calls } = paintBase(small);
      const labels = only(calls, "fillText");
      expect(labels.length).toBeGreaterThan(20);
      expect(labels.every((call) => call.font!.endsWith(` ${FONT}`))).toBe(true);
    });
  });

  describe("the y axis", () => {
    it("labels each tick at its height, right-aligned in the left margin, with a gridline across the lane", () => {
      const { calls } = paintBase(small);
      const labels = only(calls, "fillText").filter((call) => call.font === `11px ${FONT}`).slice(0, 4);
      expect(labels.map((call) => call.text)).toEqual(["0", "5", "10", "15"]);
      const lines = horizontalLines(calls).filter((line) => !line.dashed && line.y >= 24 && line.y <= 124);
      const innerHeight = 100 - TOP_PAD;
      [0, 5, 10, 15].forEach((tick, i) => {
        const y = 124 - (tick / 15) * innerHeight;
        expect(labels[i].args[0]).toBe(39);
        expect(labels[i].args[1]).toBeCloseTo(y, 9);
        expect(labels[i]).toMatchObject({ textAlign: "right", textBaseline: "middle" });
        expect(lines.some((line) => Math.abs(line.y - y) < 1e-9 && line.x0 === 46 && line.x1 === 886)).toBe(true);
      });
    });

    it("labels the floor-capped top tick as ≥300 instead of 323 when a result is at the p-value floor, keeping non-floor maximums numeric", () => {
      for (const options of [{ width: 900, compact: false }, { width: 400, compact: true }]) {
        const { geo, calls } = paintBase(floored, options);
        const tickLabels = only(calls, "fillText").filter((call) => call.font === `11px ${FONT}`);
        const textsOnly = tickLabels.map((call) => call.text);
        expect(textsOnly).toContain("≥300");
        expect(textsOnly).not.toContain("323");
        // Verify right-aligned "≥300" leaves clean breathing room inside the left margin (even on compact mobile).
        const floorTick = tickLabels.find((call) => call.text === "≥300")!;
        expect(floorTick.args[0] - floorTick.text!.length * 6).toBeGreaterThanOrEqual(10);
        // Pinned mark sits at top + TOP_PAD inside the lane frame.
        const pinnedMark = markOf(floored, geo, "pinned", 0);
        expect(geo.py[pinnedMark]).toBeCloseTo(geo.dims.tops[0] + TOP_PAD, 3);
      }
      // Non-floor broken maximum (e.g. 1e-120 -> max 126) stays numeric.
      const nonFloor = paintBase(broken);
      const nonFloorLabels = only(nonFloor.calls, "fillText").filter((call) => call.font === `11px ${FONT}`).map((c) => c.text);
      expect(nonFloorLabels).toContain(String(nonFloor.geo.axis.max));
      expect(nonFloorLabels).not.toContain("≥300");
    });

    it("drops a tick label that would crowd the one before it, but always keeps 0 and the top of the axis", () => {
      // Compact lanes are 76px tall (66px inner height); with the axis broken, 5-unit ticks below the break are 12.9px apart.
      const compact = paintBase(broken, { width: 400, compact: true });
      const lane0 = only(compact.calls, "fillText").filter((call) => call.font === `11px ${FONT}`).slice(0, 4);
      expect(lane0.map((call) => call.text)).toEqual(["0", "10", "20", String(compact.geo.axis.max)]);
      // The same ticks have room on a regular lane (90px inner height -> 17.55px spacing).
      const regular = paintBase(broken);
      const all = only(regular.calls, "fillText").filter((call) => call.font === `11px ${FONT}`).slice(0, 6);
      expect(all.map((call) => call.text)).toEqual(["0", "5", "10", "15", "20", String(regular.geo.axis.max)]);
    });

    it("draws one dashed threshold line per lane, at that ancestry's own threshold, then goes back to solid lines", () => {
      const { geo, calls } = paintBase(small);
      expect(only(calls, "setLineDash").map((call) => call.args)).toEqual([[6, 5], [], [6, 5], [], [6, 5], [], [6, 5], []]);
      const thresholds = [0.05 / 6, 0.05 / 4, 0.05, 0.05]; // each ancestry's own 0.05 / (phenotypes it tested)
      const dashed = horizontalLines(calls).filter((line) => line.dashed);
      expect(dashed).toHaveLength(4);
      const innerHeight = 100 - TOP_PAD;
      dashed.forEach((line, lane) => {
        expect(line.y).toBeCloseTo(geo.dims.tops[lane] + 100 - (-Math.log10(thresholds[lane]) / 15) * innerHeight, 9);
        expect([line.x0, line.x1]).toEqual([46, 886]);
      });
      // By hand: 24 + 100 - 12.48 = 111.52 in the first lane, 408 + 100 - 7.81 = 500.19 in the last.
      expect(dashed[0].y).toBeCloseTo(111.52, 2);
      expect(dashed[3].y).toBeCloseTo(500.19, 2);
      // Only those four strokes are dashed: every gridline, outline and glyph edge drawn after them is solid again.
      const strokes = strokesWithDash(calls);
      expect(strokes.filter((stroke) => stroke.dashed)).toHaveLength(4);
      expect(strokes.filter((stroke) => !stroke.dashed).length).toBeGreaterThan(20);
    });

    it("draws no break marker while the axis is linear", () => {
      expect(paintBase(small).geo.axis.breakAt).toBeNull();
      expect(zigzags(paintBase(small).calls)).toEqual([]);
    });

    it("marks the break with a zigzag across the axis in every lane once the axis is compressed", () => {
      const { geo, calls } = paintBase(broken);
      expect(geo.axis.breakAt).toBe(20);
      const marks = zigzags(calls);
      expect(marks).toHaveLength(2);
      marks.forEach((path, lane) => {
        const yBreak = geo.dims.tops[lane] + 100 - (100 - TOP_PAD) * 0.78;
        expect(path.map((call) => call.args)).toEqual([
          [41, yBreak - 8], [51, yBreak - 4], [41, yBreak], [51, yBreak + 4],
        ]);
      });
    });
  });

  describe("marks", () => {
    it("draws each significant result as a signed glyph at its mark, in its ancestry's colour", () => {
      const { geo, calls } = paintBase(small);
      const glyphs = glyphsOf(calls);
      // All-mega: bmi, weight (positive), hba1c, hdl (negative). Bangladesh: bmi, weight. Pakistan: bmi.
      expect(glyphs.map((glyph) => glyph.shape)).toEqual(["up", "up", "down", "down", "up", "up", "up"]);
      expect(glyphs.map((glyph) => glyph.fill.fillStyle)).toEqual([
        ...Array<string>(4).fill(SAMPLE_LOOKUP.color("all-mega")),
        ...Array<string>(2).fill(SAMPLE_LOOKUP.color("bangladesh")),
        SAMPLE_LOOKUP.color("pakistan"),
      ]);
      const expected = [
        markOf(small, geo, "bmi", 0), markOf(small, geo, "weight", 0), markOf(small, geo, "hba1c", 0), markOf(small, geo, "hdl", 0),
        markOf(small, geo, "bmi", 1), markOf(small, geo, "weight", 1),
        markOf(small, geo, "bmi", 2),
      ];
      glyphs.forEach((glyph, i) => {
        expect(glyph.x).toBeCloseTo(geo.px[expected[i]], 3);
        expect(glyph.y).toBeCloseTo(geo.py[expected[i]], 3);
        expect(glyph.scale).toBeCloseTo(1, 9);
      });
    });

    it("fills a glyph opaque and edges it in white, even though the dots before it are translucent", () => {
      const glyphs = glyphsOf(paintBase(small).calls);
      expect(glyphs).toHaveLength(7);
      for (const glyph of glyphs) {
        expect(glyph.fill).toMatchObject({ method: "fill", globalAlpha: 1 });
        expect(glyph.stroke).toMatchObject({ method: "stroke", strokeStyle: "#fff" });
      }
    });

    it("draws every other result as a quiet translucent dot in its ancestry's colour, at its mark", () => {
      const { geo, calls } = paintBase(small);
      const dots = only(calls, "arc").filter((call) => call.args[2] === 3.6); // 3.6 is the radius for fewer than 80 phenotypes
      const expected = [
        markOf(small, geo, "ldl", 0), markOf(small, geo, "mystery", 0),
        markOf(small, geo, "hba1c", 1), markOf(small, geo, "hdl", 1),
        markOf(small, geo, "hba1c", 3),
      ];
      expect(dots).toHaveLength(5);
      dots.forEach((dot, i) => {
        expect(dot.args[0]).toBeCloseTo(geo.px[expected[i]], 3);
        expect(dot.args[1]).toBeCloseTo(geo.py[expected[i]], 3);
        expect(dot.args.slice(3)).toEqual([0, TAU]);
        expect(dot.globalAlpha).toBe(0.62);
        expect(dot.fillStyle).toBe(SAMPLE_LOOKUP.color(ANCESTRIES[geo.pointPanel[expected[i]]]));
      });
    });

    it("starts every dot as its own sub-path, so filling them together does not join them with lines", () => {
      const { calls } = paintBase(small);
      calls.forEach((call, i) => {
        if (call.method !== "arc" || call.args[2] !== 3.6) return;
        expect(calls[i - 1]).toMatchObject({ method: "moveTo", args: [call.args[0] + 3.6, call.args[1]] });
      });
      expect(only(calls, "arc").filter((call) => call.args[2] === 3.6)).toHaveLength(5);
    });

    it("paints the lane backgrounds first and the quiet dots before the glyphs, so nothing hides a significant result", () => {
      const { calls } = paintBase(small);
      // The last lane's outline is the last thing a lane's frame draws, so everything behind the marks comes before it.
      const lastBackground = calls.map((call) => call.method === "strokeRect").lastIndexOf(true);
      const dotIndexes = calls.flatMap((call, i) => (call.method === "arc" && call.args[2] === 3.6 ? [i] : []));
      const glyphStarts = calls.flatMap((call, i) => (call.method === "closePath" ? [i] : []));
      expect(dotIndexes).toHaveLength(5);
      expect(glyphStarts).toHaveLength(7);
      expect(lastBackground).toBeLessThan(dotIndexes[0]);
      expect(Math.max(...dotIndexes)).toBeLessThan(glyphStarts[0]);
    });

    it("batches a lane's quiet dots into one filled path rather than one fill per dot", () => {
      const view = sampleView(syntheticRows(600));
      const { geo, calls } = paintBase(view);
      const quiet = Array.from(geo.pointSig.slice(0, geo.panelStart[geo.panelStart.length - 1])).filter((flag) => !flag).length;
      expect(quiet).toBeGreaterThan(1_000);
      expect(only(calls, "arc").filter((call) => call.args[2] === 2.2)).toHaveLength(quiet);
      expect(only(calls, "fill").filter((call) => call.globalAlpha === 0.62)).toHaveLength(view.panels.length);
    });

    it.each([
      [79, 3.6, 0.62],
      [80, 2.8, 0.62],
      [399, 2.8, 0.62],
      [400, 2.2, 0.62],
      [2000, 2.2, 0.62],
      [2001, 2.2, 0.5],
      [2499, 2.2, 0.5],
      [2500, 1.7, 0.5],
    ])("with %i phenotypes the dots have radius %s and opacity %s, thinning as the plot gets denser", (count, radius, alpha) => {
      const { calls } = paintBase(weakView(count));
      const dots = only(calls, "arc").filter((call) => call.args[2] === radius);
      expect(dots).toHaveLength(count);
      expect(dots.every((dot) => dot.globalAlpha === alpha)).toBe(true);
    });

    it("draws a significant result that has no estimate as a circle", () => {
      const view = sampleView([
        makeRow("noestimate", "C", { "all-mega": stat(1e-9, null) }),
        makeRow("other", "C", { "all-mega": stat(0.4) }),
      ]);
      const { geo, calls } = paintBase(view);
      const circles = only(calls, "arc").filter((call) => call.args[2] === 6);
      expect(circles).toHaveLength(1);
      const mark = markOf(view, geo, "noestimate", 0);
      expect(circles[0].args[0]).toBeCloseTo(geo.px[mark], 3);
      expect(circles[0].args[1]).toBeCloseTo(geo.py[mark], 3);
      expect(glyphsOf(calls)).toEqual([]);
    });

    it("draws glyphs at 80% size when compact", () => {
      const regular = glyphsOf(paintBase(small).calls);
      const compact = glyphsOf(paintBase(small, { width: 400, compact: true }).calls);
      expect(compact).toHaveLength(regular.length);
      expect(regular.every((glyph) => Math.abs(glyph.scale - 1) < 1e-9)).toBe(true);
      expect(compact.every((glyph) => Math.abs(glyph.scale - 0.8) < 1e-9)).toBe(true);
    });
  });

  describe("category strip", () => {
    it("draws one block per category run, directly under the lanes, in the category's own tint", () => {
      const { geo, calls } = paintBase(small);
      const blocks = only(calls, "fillRect").filter((call) => call.args[1] === geo.dims.stripTop);
      expect(geo.dims.stripTop).toBe(516);
      expect(blocks.map((block) => block.fillStyle)).toEqual(small.categories.map((category) => category.tint));
      // Phenotypes 0-1, 2, 3-4 and 5 span 280, 140, 280 and 140px from x = 46; each block leaves a half-pixel seam.
      const expected = [[46.5, 516, 279, 20], [326.5, 516, 139, 20], [466.5, 516, 279, 20], [746.5, 516, 139, 20]];
      blocks.forEach((block, i) => block.args.forEach((value, j) => expect(value).toBeCloseTo(expected[i][j], 9)));
    });

    it("numbers each block and names it when the name fits, centred in the block", () => {
      const { calls } = paintBase(small);
      const labels = only(calls, "fillText").filter((call) => call.font === `600 11px ${FONT}`);
      expect(labels.map((label) => label.text)).toEqual(["1 Anthropometry", "2 Clinical chemistry", "3 Lipids", "4 Uncategorized"]);
      const centres = [186, 396, 606, 816];
      labels.forEach((label, i) => {
        expect(label.args[0]).toBeCloseTo(centres[i], 9);
        expect(label.args[1]).toBeCloseTo(526.5, 9);
        expect(label).toMatchObject({ textAlign: "center", textBaseline: "middle" });
      });
    });

    it("keeps every block uniformly numbered when any category run is too narrow for its full name", () => {
      // One wide category ("digestive", 10 phenotypes) would fit its full name, while "musculoskeletal" (1 phenotype) does not.
      // Rather than drawing a lone "1 Digestive" alongside bare numbers, every block uses only its number.
      const mixed = sampleView([
        ...Array.from({ length: 10 }, (_, i) => makeRow(`d${i}`, "digestive", { "all-mega": stat(0.2) })),
        makeRow("m0", "musculoskeletal", { "all-mega": stat(0.2) }),
      ]);
      const labels = only(paintBase(mixed, { width: 900 }).calls, "fillText").filter((call) => call.font === `600 11px ${FONT}`);
      expect(labels.map((label) => label.text)).toEqual(["1", "2"]);
    });

    it("formats raw category labels when full names fit", () => {
      const formatted = sampleView([
        makeRow("a", "digestive", { "all-mega": stat(0.2) }),
        makeRow("b", "blood|metabolic", { "all-mega": stat(0.2) }),
      ]);
      const labels = only(paintBase(formatted, { width: 900 }).calls, "fillText").filter((call) => call.font === `600 11px ${FONT}`);
      expect(labels.map((label) => label.text)).toEqual(["1 Blood / metabolic", "2 Digestive"]);
    });

    it("keeps only the number when the name does not fit the block", () => {
      // 200px wide leaves 140px of plot: the blocks are 47, 23, 47 and 23px, too narrow for any name.
      const labels = only(paintBase(small, { width: 200 }).calls, "fillText").filter((call) => call.font === `600 11px ${FONT}`);
      expect(labels.map((label) => label.text)).toEqual(["1", "2", "3", "4"]);
    });

    it("writes nothing in a block narrower than 14px", () => {
      // 120px wide leaves 60px of plot: the two-phenotype blocks are 20px, the one-phenotype blocks 10px.
      const { calls } = paintBase(small, { width: 120 });
      const labels = only(calls, "fillText").filter((call) => call.font === `600 11px ${FONT}`);
      expect(labels.map((label) => label.text)).toEqual(["1", "3"]);
      expect(only(calls, "fillRect").filter((call) => call.args[1] === 516)).toHaveLength(4); // the blocks are still drawn
    });
  });
});

describe("drawOverlay", () => {
  const SELECTED_BAND = "rgba(88,65,153,.13)";
  const HOVER_BAND = "rgba(45,45,45,.07)";
  const STRIP_ACCENT = "#584199";
  const RING_FILL = "rgba(255,255,255,0.88)";
  const bmi = small.indexOfCode.get("bmi")!;
  const hdl = small.indexOfCode.get("hdl")!;
  const mystery = small.indexOfCode.get("mystery")!;

  it("clears the overlay and draws nothing else when no phenotype is marked", () => {
    const { calls } = paintOverlay(small, []);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "clearRect", args: [0, 0, 900, 542] });
  });

  it("marks a selected phenotype in every lane: a band over its column, a rule down its centre, a ring with its glyph, and a category strip underline", () => {
    const { geo, calls } = paintOverlay(small, [{ t: bmi, hover: false }]);

    const bands = only(calls, "fillRect").filter((call) => call.fillStyle === SELECTED_BAND);
    expect(bands).toHaveLength(4);
    bands.forEach((band, lane) => {
      expect(band.args).toEqual([46, geo.dims.tops[lane], 140, 100]); // exactly the phenotype's 140px column
    });

    // Category 0 ("Anthropometry", phenotypes 0..1) gets an accent underline below the category strip.
    const underlines = only(calls, "fillRect").filter((call) => call.fillStyle === STRIP_ACCENT);
    expect(underlines).toHaveLength(1);
    expect(underlines[0].args).toEqual([46.5, geo.dims.stripTop + geo.dims.stripHeight, 279, 2.5]);

    const rules = only(calls, "stroke").filter((call) => call.strokeStyle === "rgba(88,65,153,.7)");
    expect(rules).toHaveLength(4);
    rules.forEach((rule) => expect(rule.lineWidth).toBe(1));
    geo.dims.tops.forEach((top, lane) => {
      const at = calls.indexOf(rules[lane]);
      expect(calls[at - 2]).toMatchObject({ method: "moveTo", args: [116, top] });
      expect(calls[at - 1]).toMatchObject({ method: "lineTo", args: [116, top + 100] });
    });

    // bmi has results in All-mega, Bangladesh and Pakistan but not Sri Lanka: three rings, each exactly on the base layer's mark.
    const rings = only(calls, "arc").filter((call) => call.args[2] === 8.5);
    expect(rings).toHaveLength(3);
    rings.forEach((ring, lane) => {
      const mark = markOf(small, geo, "bmi", lane);
      expect(ring.args[0]).toBeCloseTo(geo.px[mark], 3);
      expect(ring.args[1]).toBeCloseTo(geo.py[mark], 3);
      const at = calls.indexOf(ring);
      expect(calls[at + 1]).toMatchObject({ method: "fill", fillStyle: RING_FILL });
      expect(calls[at + 2]).toMatchObject({ method: "stroke", strokeStyle: SAMPLE_LOOKUP.color(ANCESTRIES[lane]), lineWidth: 2 });
    });

    const glyphs = glyphsOf(calls);
    expect(glyphs.map((glyph) => glyph.shape)).toEqual(["up", "up", "up"]);
    expect(glyphs.map((glyph) => glyph.fill.fillStyle)).toEqual(ANCESTRIES.slice(0, 3).map((ancestry) => SAMPLE_LOOKUP.color(ancestry)));
    glyphs.forEach((glyph) => expect(glyph.scale).toBeCloseTo(0.8, 9));
  });

  it("draws a hovered phenotype lighter, with a thinner and smaller ring, and no category strip underline", () => {
    const { calls } = paintOverlay(small, [{ t: hdl, hover: true }]);
    const bands = only(calls, "fillRect");
    expect(bands).toHaveLength(4);
    bands.forEach((band) => expect(band.fillStyle).toBe(HOVER_BAND));
    expect(only(calls, "stroke").filter((call) => call.strokeStyle === "rgba(45,45,45,.35)")).toHaveLength(4);
    // hdl has no Pakistan or Sri Lanka result: two rings, in the hover size, and two downward triangles.
    const rings = only(calls, "arc").filter((call) => call.args[2] === 7.5);
    expect(rings).toHaveLength(2);
    expect(only(calls, "arc").filter((call) => call.args[2] === 8.5)).toHaveLength(0);
    const at = calls.indexOf(rings[0]);
    expect(calls[at + 1]).toMatchObject({ method: "fill", fillStyle: RING_FILL });
    expect(calls[at + 2]).toMatchObject({ method: "stroke", lineWidth: 1.5 });
    expect(glyphsOf(calls).map((glyph) => glyph.shape)).toEqual(["down", "down"]);
  });

  it("paints the marks in the order given, so a selection can sit on top of a hover", () => {
    const { calls } = paintOverlay(small, [{ t: hdl, hover: true }, { t: bmi, hover: false }]);
    expect(only(calls, "fillRect").map((band) => band.fillStyle)).toEqual([
      ...Array<string>(4).fill(HOVER_BAND),
      ...Array<string>(4).fill(SELECTED_BAND),
      STRIP_ACCENT,
    ]);
    expect(only(calls, "arc").filter((call) => call.args[2] === 7.5 || call.args[2] === 8.5).map((call) => call.args[2]))
      .toEqual([7.5, 7.5, 8.5, 8.5, 8.5]);
  });

  it("draws the band but no ring in a lane where the phenotype has no result", () => {
    const { geo, calls } = paintOverlay(small, [{ t: bmi, hover: false }]);
    const lastLane = geo.dims.tops[3];
    expect(only(calls, "fillRect").filter((band) => band.args[1] === lastLane)).toHaveLength(1);
    expect(only(calls, "arc").filter((ring) => ring.args[1] >= lastLane - 20)).toEqual([]);
    // mystery was supplied by All-mega alone: four lane bands, one strip underline, one ring.
    const alone = paintOverlay(small, [{ t: mystery, hover: false }]).calls;
    expect(only(alone, "fillRect").filter((band) => band.fillStyle === SELECTED_BAND)).toHaveLength(4);
    expect(only(alone, "arc").filter((ring) => ring.args[2] === 8.5)).toHaveLength(1);
  });

  it("draws a circle inside the ring when the selected result has no estimate", () => {
    const { calls } = paintOverlay(small, [{ t: mystery, hover: false }]);
    const radii = only(calls, "arc").map((call) => call.args[2]);
    expect(radii).toHaveLength(2);
    expect(radii[0]).toBe(8.5);
    expect(radii[1]).toBeCloseTo(4.8, 9); // the glyph's own 6px circle at the overlay's 0.8 scale
    expect(glyphsOf(calls)).toEqual([]);
  });

  it("ignores a position beyond the phenotypes there are", () => {
    for (const t of [-1, small.n, small.n + 1, 1_000_000]) {
      const { calls } = paintOverlay(small, [{ t, hover: false }, { t, hover: true }]);
      expect(calls.map((call) => call.method)).toEqual(["clearRect"]);
    }
  });

  it("still draws the phenotypes that are in range when another mark is not", () => {
    const { calls } = paintOverlay(small, [{ t: 99, hover: true }, { t: bmi, hover: false }]);
    expect(only(calls, "fillRect").filter((band) => band.fillStyle === SELECTED_BAND)).toHaveLength(4);
  });

  it("never makes the band thinner than 3px, however many phenotypes share the plot", () => {
    const dense = weakView(1_000);
    const { geo, calls } = paintOverlay(dense, [{ t: 500, hover: false }]);
    const [band] = only(calls, "fillRect").filter((call) => call.fillStyle === SELECTED_BAND);
    expect(geo.plotWidth / dense.n).toBeLessThan(3);
    expect(band.args[0]).toBeCloseTo(geo.xOf(500) - 1.5, 9);
    expect(band.args[2]).toBe(3);
  });

  it("stays inside the area it clears at either end of the plot, and keeps a pinned top hit's selection ring inside its lane frame", () => {
    for (const [view, options] of [[small, { width: 900, compact: false }], [small, { width: 400, compact: true }], [floored, { width: 900, compact: false }]] as const) {
      for (const t of [0, view.n - 1]) {
        const { geo, calls } = paintOverlay(view, [{ t, hover: false }], options);
        expect(only(calls, "fillRect").filter((band) => band.fillStyle === SELECTED_BAND)).toHaveLength(view.panels.length);
        expect(only(calls, "arc").length).toBeGreaterThan(0);
        for (const rect of only(calls, "fillRect")) {
          expect(rect.args[0]).toBeGreaterThanOrEqual(0);
          expect(rect.args[0] + rect.args[2]).toBeLessThanOrEqual(geo.width);
          expect(rect.args[1]).toBeGreaterThanOrEqual(0);
          expect(rect.args[1] + rect.args[3]).toBeLessThanOrEqual(geo.dims.height);
        }
        for (const ring of only(calls, "arc")) {
          expect(ring.args[0] - ring.args[2]).toBeGreaterThanOrEqual(0);
          expect(ring.args[0] + ring.args[2]).toBeLessThanOrEqual(geo.width);
          expect(ring.args[1] - ring.args[2]).toBeGreaterThanOrEqual(0);
          expect(ring.args[1] + ring.args[2]).toBeLessThanOrEqual(geo.dims.height);
        }
      }
    }
    const pinnedT = floored.indexOfCode.get("pinned")!;
    const { geo, calls } = paintOverlay(floored, [{ t: pinnedT, hover: false }]);
    const topRing = only(calls, "arc").find((call) => call.args[2] === 8.5)!;
    expect(topRing.args[1] - topRing.args[2]).toBeGreaterThanOrEqual(geo.dims.tops[0]);
  });
});
