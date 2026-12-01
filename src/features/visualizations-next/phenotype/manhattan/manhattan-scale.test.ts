import { describe, expect, it } from "vitest";
import { P_VALUE_FLOOR_Q } from "@/features/visualizations-next/phenotype/manhattan/contracts";
import {
  P_VALUE_FLOOR_TICK_LABEL,
  buildManhattanScale,
  formatFloorTickLabel,
  ticksForScale,
} from "@/features/visualizations-next/phenotype/manhattan/manhattan-scale";

const frame = { top: 28, bottom: 400 };
const ticks = (maxQ: number, upperStops?: number) => ticksForScale(buildManhattanScale(frame, maxQ), upperStops);
const stops = (maxQ: number, upperStops?: number) => ticks(maxQ, upperStops).map((tick) => tick.q);

/**
 * The y-axis stops of the Manhattan and regional plots. Each case below is a fault this
 * function has had: a compressed segment with one gridline across it, a ceiling with a stop
 * stacked on it, and two labels 0.001 apart.
 */
describe("ticksForScale", () => {
  it("ticks a linear axis on round numbers", () => {
    expect(stops(8)).toEqual([0, 2, 4, 6, 8]);
    expect(stops(12.3)).toEqual([0, 5, 10]);
  });

  it("ticks the two segments of a compressed axis independently on round multiples, not as one gridline across the top", () => {
    expect(stops(300)).toEqual([0, 5, 10, 15, 20, 100, 200, 300]);
    expect(stops(131.8)).toEqual([0, 5, 10, 15, 20, 50, 100, 131.8]);
    expect(stops(100)).toEqual([0, 5, 10, 15, 20, 40, 60, 80, 100]);
  });

  it("labels the ceiling, and drops a stop that would sit on top of it", () => {
    expect(stops(323)).toEqual([0, 5, 10, 15, 20, 100, 200, 323]);
    expect(stops(40.001)).toEqual([0, 5, 10, 15, 20, 30, 40.001]);
    expect(ticks(40.001).at(-1)?.label).toBe("40");
  });

  it("keeps the ceiling tick when continuous maximumQ would round up at the 7th decimal place", () => {
    for (const [maxQ, expectedLabel] of [
      [-Math.log10(1.5e-261), "261"],
      [40.1234567, "40"],
      [150.9999999, "151"],
    ] as const) {
      for (const upperStops of [4, 3]) {
        const list = ticks(maxQ, upperStops);
        expect(list.at(-1)?.q).toBe(maxQ);
        expect(list.at(-1)?.label).toBe(expectedLabel);
      }
    }
  });

  it("aims for as many stops in the compressed segment as it is asked for", () => {
    expect(stops(323, 3)).toEqual([0, 5, 10, 15, 20, 200, 323]);
    expect(stops(323, 4)).toEqual(stops(323));
  });

  it("puts every stop on the scale, higher values higher up", () => {
    for (const maxQ of [8, 40.001, 100, 323]) {
      const ys = ticks(maxQ).map((tick) => tick.y);
      expect(ys.every(Number.isFinite)).toBe(true);
      expect([...ys].sort((a, b) => b - a)).toEqual(ys);
    }
  });
});

describe("formatFloorTickLabel", () => {
  it("formats the IEEE-754 floor stop as >308 and preserves every finite stop below it", () => {
    expect(P_VALUE_FLOOR_TICK_LABEL).toBe(">308");
    expect(formatFloorTickLabel({ q: P_VALUE_FLOOR_Q, label: "323" }, P_VALUE_FLOOR_Q)).toBe(P_VALUE_FLOOR_TICK_LABEL);
    expect(formatFloorTickLabel({ q: P_VALUE_FLOOR_Q - 1e-7, label: "323" }, P_VALUE_FLOOR_Q)).toBe(">308");
    expect(formatFloorTickLabel({ q: 305.4, label: "305" }, P_VALUE_FLOOR_Q)).toBe("305");
    expect(formatFloorTickLabel({ q: 300, label: "300" }, P_VALUE_FLOOR_Q)).toBe("300");
    expect(formatFloorTickLabel({ q: 261, label: "261" }, P_VALUE_FLOOR_Q)).toBe("261");
    expect(formatFloorTickLabel({ q: 0, label: "0" }, P_VALUE_FLOOR_Q)).toBe("0");

    const floorLabels = ticks(P_VALUE_FLOOR_Q).map((tick) => formatFloorTickLabel(tick, P_VALUE_FLOOR_Q));
    expect(floorLabels).toEqual(["0", "5", "10", "15", "20", "100", "200", ">308"]);
  });
});
