/** A ref holding a queued `requestAnimationFrame` id, or 0 for none. */
export type FrameSlot = { current: number };

/**
 * Run `flush` on the next animation frame unless one is already queued in `slot`; without
 * `requestAnimationFrame` it runs synchronously. The id is stored AFTER the call returns: a real rAF
 * returns before its callback runs, so `flush` -- which zeroes the slot -- never sees a stale id, and a
 * synchronous stub (qq-chart.test.tsx) must return 0 for the same reason.
 */
export function requestFrame(slot: FrameSlot, flush: () => void): void {
  if (slot.current) return;
  slot.current = typeof requestAnimationFrame === "function" ? requestAnimationFrame(flush) : (flush(), 0);
}

/** Cancel the frame queued in `slot`, if any, and mark the slot empty. */
export function cancelFrame(slot: FrameSlot): void {
  if (slot.current && typeof cancelAnimationFrame === "function") cancelAnimationFrame(slot.current);
  slot.current = 0;
}
