import { AXIS_BREAK_Q, AXIS_BREAK_TRIGGER_Q } from "@/features/visualizations-next/axis-break";
import { formatQ, niceStep } from "@/features/visualizations-next/plot-ticks";

/* Re-exported: `manhattan-model.ts` imports both from here, and the piecewise
   tick builder below is the only thing about them that is Manhattan-specific. */
export { formatQ, niceStep };

/**
 * The −log10(p) scale, as data rather than as a closure.
 *
 * `buildManhattanModel` used to hold this as a pair of captured closures, which
 * meant the mapping existed only on the server: every y on the model -- point
 * geometry, tick stops, and the 16 bits per density cell in `density-codec.ts`
 * -- arrived on the client as a bare pixel with no way back to a p-value.
 *
 * That is what made the plot static. A y-zoom, a cursor readout, or a tick set
 * regenerated for a zoomed window all need q ↔ y in the browser, and a closure
 * cannot cross the RSC boundary. Seven numbers can.
 *
 * The descriptor is the SINGLE definition: `buildManhattanModel` projects
 * through `yOfQ` too, so the server and the client cannot drift.
 */
export type ManhattanScale = {
  /** Whether the upper segment is compressed. Mirrors the old `scale.active`. */
  active: boolean;
  /** Frame edges, carried so the descriptor is self-contained. */
  top: number;
  bottom: number;
  /** Where the compressed segment starts, in pixels. Only meaningful when active. */
  breakY: number;
  /** Half the unpainted band at the break, in pixels. */
  gap: number;
  /** Where the compressed segment starts, in q. */
  breakQ: number;
  /** The q at the top of the frame. */
  maxQ: number;
};

const clamp = (value: number, low: number, high: number): number =>
  value < low ? low : value > high ? high : value;

export function buildManhattanScale(
  frame: { top: number; bottom: number },
  maximumQ: number,
): ManhattanScale {
  return {
    active: maximumQ > AXIS_BREAK_TRIGGER_Q,
    top: frame.top,
    bottom: frame.bottom,
    breakY: frame.top + (frame.bottom - frame.top) * 0.32,
    gap: 8,
    breakQ: AXIS_BREAK_Q,
    maxQ: maximumQ,
  };
}

/** q → base-model pixel. Byte-for-byte the arithmetic the old `qScale` used. */
export function yOfQ(scale: ManhattanScale, q: number): number {
  const bounded = clamp(q, 0, scale.maxQ);
  if (!scale.active) {
    return scale.bottom - (bounded / scale.maxQ) * (scale.bottom - scale.top);
  }
  if (bounded <= scale.breakQ) {
    return scale.bottom - (bounded / scale.breakQ) * (scale.bottom - scale.breakY - scale.gap);
  }
  const upperFraction = (bounded - scale.breakQ) / (scale.maxQ - scale.breakQ);
  return scale.breakY - scale.gap - upperFraction * (scale.breakY - scale.gap - scale.top);
}

/**
 * base-model pixel → q. The exact inverse of `yOfQ` on both segments.
 *
 * A y inside the break band -- the 2 × `gap` pixels that carry no q at all --
 * resolves to the nearer segment's endpoint rather than to a fabricated
 * intermediate value, because there is no q there to report.
 */
export function qOfY(scale: ManhattanScale, y: number): number {
  const bounded = clamp(y, scale.top, scale.bottom);
  if (!scale.active) {
    return ((scale.bottom - bounded) / (scale.bottom - scale.top)) * scale.maxQ;
  }
  const lowerTop = scale.breakY + scale.gap;
  const upperBottom = scale.breakY - scale.gap;
  if (bounded >= lowerTop) {
    return ((scale.bottom - bounded) / (scale.bottom - lowerTop)) * scale.breakQ;
  }
  if (bounded <= upperBottom) {
    const upperFraction = (upperBottom - bounded) / (upperBottom - scale.top);
    return scale.breakQ + upperFraction * (scale.maxQ - scale.breakQ);
  }
  /* Inside the break band. Both segments meet at `breakQ` -- the lower one ends
     there and the upper one starts there -- so the nearer endpoint is the same
     number either way, and there is no interpolation to choose between. */
  return scale.breakQ;
}

export type ManhattanTick = { q: number; y: number; label: string };

/**
 * Display label for the IEEE-754 double-precision underflow floor stop (`q = 323`).
 * Uses `>308` rather than `>300` because IEEE-754 normal doubles remain exact down
 * to `SMALLEST_NORMAL ≈ 2.225e-308` (`−log10(p) ≈ 307.65`), so valid variants in
 * `(2.225e-308, 1e-300)` (e.g. `q = 305.4`) never plot below a `>300` ceiling label.
 */
export const P_VALUE_FLOOR_TICK_LABEL = ">308";

/**
 * Format a −log10(p) axis tick for display, replacing the float64 underflow floor
 * stop (`q >= floorQ`) with `>308` while preserving every true numeric stop verbatim.
 */
export function formatFloorTickLabel(
  tick: Pick<ManhattanTick, "q" | "label">,
  floorQ: number,
): string {
  return tick.q >= floorQ - 1e-6 ? P_VALUE_FLOOR_TICK_LABEL : tick.label;
}

/**
 * Labelled stops for the y-axis, in the same piecewise space the points use.
 *
 * When the axis is compressed the two segments are ticked independently --
 * evenly spaced stops below the break, a coarser set above it -- because a
 * single linear ramp would place every stop above 20 in the top third and
 * imply a continuous scale the plot does not have.
 *
 * `upperStops` is how many stops the compressed segment aims for: four for the
 * Manhattan, three for the regional plot, which has always drawn it that way.
 */
export function ticksForScale(scale: ManhattanScale, upperStops = 4): ManhattanTick[] {
  const maximumQ = scale.maxQ;
  const lowerMax = scale.active ? Math.min(AXIS_BREAK_Q, maximumQ) : maximumQ;
  const stops: number[] = [];

  const lowerStep = niceStep(lowerMax, 4);
  const lowerCount = Math.floor(lowerMax / lowerStep + 1e-9);
  for (let index = 0; index <= lowerCount; index += 1) stops.push(index * lowerStep);

  let upperStep = lowerStep;
  if (scale.active && maximumQ > AXIS_BREAK_Q) {
    /* Target several stops, not two. `niceStep` rounds its step UP to the next
       1/2/5, so a target of 2 made `floor(span / step)` collapse to a single
       stop across the entire compressed segment: at maximumQ = 300 the whole
       span from 20 to 300 carried one gridline at 220, and at 100 it carried one
       at 70. A peak at 100 and a peak at 300 were indistinguishable. */
    upperStep = niceStep(maximumQ - AXIS_BREAK_Q, upperStops);
    /* Align compressed-segment stops to clean multiples of `upperStep` (e.g. 100, 200
       rather than 120, 220) while skipping any stop tucked too close to `AXIS_BREAK_Q`. */
    const firstUpper = (Math.floor(AXIS_BREAK_Q / upperStep + 1e-9) + 1) * upperStep;
    for (let stop = firstUpper; stop < maximumQ - 1e-9; stop += upperStep) {
      if (stop - AXIS_BREAK_Q < upperStep * 0.4) continue;
      stops.push(stop);
    }
    /* Anchor the ceiling. On a compressed axis the top cannot be inferred from
       the spacing the way a linear axis allows, so leaving the maximum
       unlabelled is what made the segment unreadable rather than merely coarse.
       Drop any stop within half a step of it: without this, maximumQ = 323 puts
       320 and 323 on top of each other, and 40.001 puts two labels 0.001 apart. */
    for (let index = stops.length - 1; index >= 0; index -= 1) {
      const stop = stops[index];
      if (stop > AXIS_BREAK_Q && Math.abs(maximumQ - stop) < upperStep * 0.5) stops.splice(index, 1);
    }
    stops.push(maximumQ);
  }

  const step = Math.min(lowerStep, upperStep);
  const seen = new Set<number>();
  const ticks: ManhattanTick[] = [];
  for (const raw of stops) {
    /* Keep the ceiling stop exact: rounding an arbitrary −log10(p) to 1e-6 can
       push it up by 5e-7, past the `maximumQ + 1e-9` guard below, silently
       dropping the top label right after splicing out the stop beneath it. */
    const q = raw === maximumQ ? maximumQ : Math.round(raw * 1e6) / 1e6;
    if (!Number.isFinite(q) || q < 0 || q > maximumQ + 1e-9 || seen.has(q)) continue;
    const y = yOfQ(scale, q);
    if (!Number.isFinite(y)) continue;
    seen.add(q);
    ticks.push({ q, y, label: formatQ(q, step) });
  }
  return ticks;
}

/**
 * Labelled stops for a q window.
 *
 * `ticksForScale` ticks the FULL range and the two segments of a
 * compressed axis independently. This ticks an arbitrary [qLow, qHigh] window,
 * which is what a y-zoom needs: at 40× the model's four whole-range stops would
 * leave a zoomed view with one gridline or none.
 *
 * Both live here rather than one calling the other because they answer
 * different questions -- "label this axis" versus "label this window" -- and
 * collapsing them is what produced the single-gridline compressed segment the
 * model's own comment documents.
 */
export function ticksForWindow(
  scale: ManhattanScale,
  qLow: number,
  qHigh: number,
  targetCount = 6,
): ManhattanTick[] {
  const low = Math.max(0, Math.min(qLow, qHigh));
  const high = Math.min(scale.maxQ, Math.max(qLow, qHigh));
  if (!(high > low)) return [];
  const step = niceStep(high - low, targetCount);
  const first = Math.ceil(low / step - 1e-9);
  const last = Math.floor(high / step + 1e-9);
  const ticks: ManhattanTick[] = [];
  for (let index = first; index <= last; index += 1) {
    const raw = index * step;
    if (raw < -1e-9 || raw > scale.maxQ + 1e-9) continue;
    const q = Math.round(raw * 1e6) / 1e6;
    ticks.push({ q, y: yOfQ(scale, Math.min(scale.maxQ, q)), label: formatQ(q, step) });
  }
  return ticks;
}

/**
 * The ticks a y-axis can label without collisions, in input order.
 *
 * A tick closer than `minGapPx` (measured in `screenY` pixels) to the last kept
 * one is dropped -- except the ceiling stop above a compressed axis's break
 * (the last tick, or the one at `maxQ`), which always survives: it replaces the
 * previous kept tick when that one is also above the break, and is appended
 * otherwise. A tick at q = 0 is never dropped. `visible` filters on the screen
 * y first; a tick it rejects does not count for spacing.
 */
export function thinTicks(
  ticks: readonly ManhattanTick[],
  scale: ManhattanScale,
  minGapPx: number,
  screenY: (tick: ManhattanTick) => number = (tick) => tick.y,
  visible: (y: number) => boolean = () => true,
): ManhattanTick[] {
  const kept: ManhattanTick[] = [];
  let lastY = Infinity;
  for (let index = 0; index < ticks.length; index += 1) {
    const tick = ticks[index];
    const y = screenY(tick);
    if (!visible(y)) continue;
    const isCeiling =
      scale.active &&
      tick.q > scale.breakQ &&
      (index === ticks.length - 1 || Math.abs(tick.q - scale.maxQ) <= 1e-5);
    if (tick.q !== 0 && Math.abs(lastY - y) < minGapPx) {
      if (isCeiling) {
        const previous = kept.at(-1);
        if (previous && previous.q > scale.breakQ) {
          kept[kept.length - 1] = tick;
        } else {
          kept.push(tick);
        }
        lastY = y;
      }
      continue;
    }
    lastY = y;
    kept.push(tick);
  }
  return kept;
}
