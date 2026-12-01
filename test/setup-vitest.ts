/**
 * Restored 2026-08-30. `f14db8d` deleted `test/` wholesale (241 files, -37,039
 * lines) but left `vitest.config.mts:14` pointing at this file and
 * `src/components/associations/RepeatDisclosure.test.tsx` in the tsconfig
 * program. Without the `@testing-library/jest-dom/vitest` import below, that
 * surviving test file produces 41 `toBeInTheDocument`/`toHaveTextContent`
 * type errors and `npm run build` FAILS AT TYPE-CHECK on a clean checkout of
 * main -- not because of anything in the tree, but because the matcher
 * declarations are gone.
 *
 * The rest of that harness -- the `test:node`/`pretest:e2e`/`test:e2e`/
 * `test:performance` scripts, `playwright.config.ts` and the ci.yml visual
 * regression job -- was removed on 2026-08-31 rather than restored, so this
 * file plus the vitest suites under `src/` are now the whole harness.
 */
import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => cleanup());

class TestResizeObserver {
  constructor(_callback: ResizeObserverCallback) {
    void _callback;
  }

  observe(_target: Element, _options?: ResizeObserverOptions) {
    void _target;
    void _options;
  }

  unobserve(_target: Element) {
    void _target;
  }

  disconnect() {}
}

globalThis.ResizeObserver = TestResizeObserver;

HTMLElement.prototype.scrollIntoView = () => {};

/**
 * jsdom implements neither `PointerEvent` nor the pointer-capture methods, so
 * without these `fireEvent.pointerMove` degrades to a bare `Event` and drops
 * `clientX`/`clientY` -- which silently turns every pointer assertion in the
 * Manhattan suite into a no-op that still passes.
 */
if (typeof globalThis.PointerEvent === "undefined") {
  class TestPointerEvent extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;

    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
      this.pointerType = init.pointerType ?? "mouse";
    }
  }
  globalThis.PointerEvent = TestPointerEvent as unknown as typeof PointerEvent;
}

for (const method of ["setPointerCapture", "releasePointerCapture"] as const) {
  if (!(method in Element.prototype)) {
    Object.defineProperty(Element.prototype, method, { value: () => {}, writable: true });
  }
}
if (!("hasPointerCapture" in Element.prototype)) {
  Object.defineProperty(Element.prototype, "hasPointerCapture", { value: () => false, writable: true });
}

/**
 * One recorded canvas operation, with the state it was drawn UNDER.
 *
 * `globalAlpha`, `fillStyle`, `strokeStyle` and `lineWidth` are mutable
 * properties the painter sets between runs of marks, so reading them off the
 * context afterwards reports the last value assigned rather than the one each
 * mark was drawn with. Snapshotting them per call is the only way a test can
 * assert on the dimming, or on which points a stroke-based painter picked out.
 */
export type RecordedCanvasCall = {
  method:
    | "setTransform" | "clearRect" | "fillRect"
    | "save" | "restore" | "beginPath" | "rect" | "clip"
    | "arc" | "moveTo" | "lineTo" | "closePath"
    | "fill" | "stroke" | "setLineDash"
    | "strokeRect" | "fillText" | "strokeText";
  args: readonly number[];
  globalAlpha: number;
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  /* Present only on `fillText` / `strokeText`, with the text state it was drawn
     under. Optional and absent from every other call, so an existing assertion
     on a whole recorded call is unaffected. */
  text?: string;
  font?: string;
  textAlign?: string;
  textBaseline?: string;
};

export type RecordingCanvasContext = {
  readonly calls: readonly RecordedCanvasCall[];
  globalAlpha: number;
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
};

/**
 * jsdom ships no canvas backend, so `getContext("2d")` returns null (and logs
 * "Not implemented: HTMLCanvasElement.prototype.getContext"). Every painter in
 * this repo opens with `if (!canvas || !context) return`, so without this stub
 * `manhattan-canvas.tsx`'s `paint` callback takes that early exit and
 * `paintDensityLayer` -- ~59,000 tiles, the main visual of the phenotype page
 * -- never runs in any test. The suite ignores the errors and passes anyway,
 * which is how a test named for the aggregated layer came to prove nothing
 * about it. This records what the painter asked for instead of rasterising it.
 *
 * A truthy context is not free, though, so the stub is bounded twice over:
 *
 * ONLY A MOUNTED CANVAS GETS ONE. Painters draw into a canvas React has put in
 * the document, while the export path measures and rasterises with scratch
 * canvases it creates and never appends
 * (`createBrowserProvenanceMeasurementSession` in `svg-export.ts`,
 * `defaultBrowser`'s `createCanvas` in `canvas-export.ts`). That code is
 * written against the null jsdom hands it: `canvasWidth` degrades to the
 * documented `NaN` width, and `renderCanvasPng` raises "A Canvas2D context is
 * required for PNG export". Handing either a truthy object does not improve
 * it -- the null check passes and a `TypeError` for the method the recorder
 * does not have lands instead, at `measureText` and at `drawImage`.
 *
 * THE IMPLEMENTED SURFACE IS EXACTLY the union of `DensityContext` in
 * `manhattan-density-layer.ts` and `ScatterContext` in
 * `regional-page/scatter.ts`, and reading any other member throws by name,
 * which is every method call, since a
 * call reads the method first. Anything a future painter reaches for that is
 * not below is still absent by design: the first test to render it is told to
 * widen the recorder here instead of reading `undefined is not a function` as a
 * bug in the painter.
 *
 * Widened once, for the variant landscape painter (`variant-page/landscape-draw`),
 * which is the first to draw text: `strokeRect`, `fillText`, `strokeText`, a
 * deterministic `measureText` (6 px per character, so label layout is testable
 * without a font) and the `font` / `textAlign` / `textBaseline` state.
 */
class RecordingContext2D implements RecordingCanvasContext {
  readonly calls: RecordedCanvasCall[] = [];
  globalAlpha = 1;
  fillStyle = "#000000";
  strokeStyle = "#000000";
  lineWidth = 1;
  font = "10px sans-serif";
  textAlign = "start";
  textBaseline = "alphabetic";

  private record(method: RecordedCanvasCall["method"], args: readonly number[], text?: string) {
    this.calls.push({
      method,
      args,
      globalAlpha: this.globalAlpha,
      fillStyle: this.fillStyle,
      strokeStyle: this.strokeStyle,
      lineWidth: this.lineWidth,
      ...(text === undefined ? {} : {
        text, font: this.font, textAlign: this.textAlign, textBaseline: this.textBaseline,
      }),
    });
  }

  setTransform(...args: number[]) { this.record("setTransform", args); }
  clearRect(...args: number[]) { this.record("clearRect", args); }
  fillRect(...args: number[]) { this.record("fillRect", args); }
  strokeRect(...args: number[]) { this.record("strokeRect", args); }
  fillText(text: string, x: number, y: number) { this.record("fillText", [x, y], text); }
  strokeText(text: string, x: number, y: number) { this.record("strokeText", [x, y], text); }
  /* A measurement, not a drawing operation, so it is not recorded. */
  measureText(text: string) { return { width: text.length * 6 }; }
  rect(...args: number[]) { this.record("rect", args); }
  moveTo(...args: number[]) { this.record("moveTo", args); }
  lineTo(...args: number[]) { this.record("lineTo", args); }
  save() { this.record("save", []); }
  restore() { this.record("restore", []); }
  beginPath() { this.record("beginPath", []); }
  closePath() { this.record("closePath", []); }
  clip() { this.record("clip", []); }
  fill() { this.record("fill", []); }
  stroke() { this.record("stroke", []); }

  /* Spelled out rather than variadic because the real `arc` ends in an optional
     BOOLEAN. It is recorded as 1/0 to keep `args` numeric, and only when the
     caller actually passed it, so `args.length` still reports the call made. */
  arc(
    x: number, y: number, radius: number,
    startAngle: number, endAngle: number, counterclockwise?: boolean,
  ) {
    this.record("arc", counterclockwise === undefined
      ? [x, y, radius, startAngle, endAngle]
      : [x, y, radius, startAngle, endAngle, counterclockwise ? 1 : 0]);
  }

  /* Copied, not aliased: painters reuse one dash array across calls, and a
     recording that followed the caller's later mutations would report the last
     pattern for every earlier call. */
  setLineDash(segments: number[]) { this.record("setLineDash", [...segments]); }
}

/* Reads that are not canvas API at all: `then`, were the context ever resolved
   through a promise, and the seven probes `@vitest/pretty-format` and its
   plugins make on any object they serialise (measured against the installed
   version). Throwing for these would replace a failing assertion's diff with an
   error about the printer's own bookkeeping. */
const NON_CANVAS_PROBES: ReadonlySet<string> = new Set([
  "then", "toJSON", "$$typeof", "nodeType", "tagName", "hasAttribute",
  "@@__IMMUTABLE_ITERABLE__@@", "@@__IMMUTABLE_RECORD__@@",
]);

function createRecordingContext(): RecordingContext2D {
  return new Proxy(new RecordingContext2D(), {
    get(context, property, receiver) {
      if (typeof property === "string" && !(property in context) && !NON_CANVAS_PROBES.has(property)) {
        throw new Error(
          `The recording 2D context has no "${property}" -- add it to test/setup-vitest.ts`,
        );
      }
      return Reflect.get(context, property, receiver);
    },
  });
}

/* One context per canvas, as a real element gives: `getContext("2d")` called
   twice on the same canvas must return the same object, or a test reading the
   recording would get an empty one. */
const recordingContexts = new WeakMap<HTMLCanvasElement, RecordingContext2D>();

Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
  value(this: HTMLCanvasElement, contextId: string) {
    if (contextId !== "2d" || !this.isConnected) return null;
    let context = recordingContexts.get(this);
    if (!context) {
      context = createRecordingContext();
      recordingContexts.set(this, context);
    }
    return context;
  },
  writable: true,
  configurable: true,
});
