/**
 * Axis-stop arithmetic, shared by the plots that label a numeric axis.
 *
 * Extracted from `manhattan-scale.ts` when the QQ plot needed the same
 * round-number stepping. The Manhattan keeps its own `ticksForWindow` because
 * its axis is PIECEWISE -- a compressed upper segment has to be ticked
 * separately from the lower one -- while the QQ's is a plain linear ramp on
 * both axes. Only the arithmetic they genuinely share lives here.
 */

/** A 1/2/5 × 10^n step, so tick labels are round numbers at any data range. */
export function niceStep(span: number, targetCount: number): number {
  if (!Number.isFinite(span) || span <= 0) return 1;
  const raw = span / Math.max(1, targetCount);
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const normalized = raw / magnitude;
  const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return step * magnitude;
}

/** Label a stop with just enough decimals for the step it sits on. */
export function formatQ(q: number, step: number): string {
  if (step >= 1) return String(Math.round(q));
  const decimals = Math.min(6, Math.max(0, Math.ceil(-Math.log10(step))));
  return q.toFixed(decimals);
}

export type LinearTick = { value: number; label: string };

/**
 * Round-number stops inside [low, high].
 *
 * The QQ plot used to divide its domain into a fixed six and print each stop to
 * one decimal, which is only readable when the domain happens to be a multiple
 * of five: a domain of 33.5 produced 0.0, 6.7, 13.4, 20.1, 26.8, 33.5. Stops a
 * reader cannot hold in their head are stops they cannot use to read a point's
 * value off the chart.
 */
export function linearTicks(low: number, high: number, targetCount = 6): LinearTick[] {
  const from = Math.min(low, high);
  const to = Math.max(low, high);
  if (!(to > from) || !Number.isFinite(from) || !Number.isFinite(to)) return [];

  /* CLOSEST 1/2/5 step, not `niceStep`'s. `niceStep` always rounds the step UP
     to the next 1/2/5, which is right where a step must not undershoot but
     wrong for labelling a window: a span of 33.5 asking for six stops gets a
     step of 10 and yields four. Trying the candidates and keeping the one whose
     tick count lands nearest the target gives a step of 5 and seven stops. */
  const span = to - from;
  const magnitude = 10 ** Math.floor(Math.log10(span / Math.max(1, targetCount)));
  let step = magnitude;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const scale of [1, 2, 5, 10, 20]) {
    const candidate = magnitude * scale;
    const count = Math.floor(to / candidate + 1e-9) - Math.ceil(from / candidate - 1e-9) + 1;
    if (count < 2) continue;
    const distance = Math.abs(count - targetCount);
    if (distance < bestDistance) {
      bestDistance = distance;
      step = candidate;
    }
  }

  const first = Math.ceil(from / step - 1e-9);
  const last = Math.floor(to / step + 1e-9);
  const ticks: LinearTick[] = [];
  for (let index = first; index <= last; index += 1) {
    /* `+ 0` normalises the negative zero `Math.ceil(-1e-9)` produces at the
       origin, which is invisible in a label but not in a comparison. */
    const value = Math.round(index * step * 1e6) / 1e6 + 0;
    ticks.push({ value, label: formatQ(value, step) });
  }
  return ticks;
}
