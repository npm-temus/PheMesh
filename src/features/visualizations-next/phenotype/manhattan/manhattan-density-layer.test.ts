import { describe, expect, it } from "vitest";
import {
  buildDensityLayerFromPacked,
  paintDensityLayer,
} from "@/features/visualizations-next/phenotype/manhattan/manhattan-density-layer";
import { manhattanFixtureSource } from "@/features/visualizations-next/phenotype/manhattan/manhattan-fixture";
import { buildManhattanModel } from "@/features/visualizations-next/phenotype/manhattan/manhattan-model";
import { fullViewport, projectViewport } from "@/features/visualizations-next/plot-viewport";

describe("manhattan-density-layer optimizations", () => {
  const chromosomes = [
    { name: "1", length: 248_956_422 },
    { name: "2", length: 242_193_529 },
    { name: "3", length: 198_295_559 },
    { name: "4", length: 190_214_555 },
  ];
  const densityBins = chromosomes.flatMap(({ name }, chromIdx) =>
    Array.from({ length: 12 }, (_, step) => ({
      chrom: name,
      start: step * 3_000_000,
      end: (step + 1) * 3_000_000,
      qMin: step * 0.05,
      qMax: (step + 1) * 0.05,
      count: ((chromIdx * 17 + step * 31) % 200) + 1,
    })),
  );
  const model = buildManhattanModel(
    manhattanFixtureSource({
      chromosomes,
      peaks: [
        { chrom: "1", pos: 12_000_000, pval: 1e-9, q: 9, isPeak: true, geneName: "ALPHA", variantId: "1:12000000:A:G" },
      ],
      densityBins,
    }),
    { focus: null },
  );

  it("applies inline remapAlpha before counting sort and handles empty payloads cleanly", () => {
    const empty = buildDensityLayerFromPacked("", model.bands, model.scale, model.parameters);
    expect(empty.count).toBe(0);
    expect(empty.order).toHaveLength(0);

    const remapped = buildDensityLayerFromPacked(
      model.densityPacked,
      model.bands,
      model.scale,
      model.parameters,
      (bandIndex, rawAlpha) => (bandIndex % 2 === 0 ? Math.min(255, 180 + (rawAlpha >> 2)) : Math.min(255, 128 + (rawAlpha >> 2))),
    );
    const baseline = buildDensityLayerFromPacked(model.densityPacked, model.bands, model.scale, model.parameters);
    for (let i = 0; i < remapped.count; i += 1) {
      const expected = remapped.band[i] % 2 === 0
        ? Math.min(255, 180 + (baseline.alpha[i] >> 2))
        : Math.min(255, 128 + (baseline.alpha[i] >> 2));
      expect(remapped.alpha[i]).toBe(expected);
    }
  });

  it("only reassigns context.fillStyle when the resolved color actually changes (2 parses across alternating bands)", () => {
    const layer = buildDensityLayerFromPacked(model.densityPacked, model.bands, model.scale, model.parameters);
    let fillStyleWrites = 0;
    let alphaWrites = 0;
    let fillStyleValue = "";
    let alphaValue = 1;
    const context = {
      setTransform: () => {},
      clearRect: () => {},
      save: () => {},
      restore: () => {},
      beginPath: () => {},
      rect: () => {},
      clip: () => {},
      fillRect: () => {},
      get fillStyle() {
        return fillStyleValue;
      },
      set fillStyle(value: string) {
        fillStyleWrites += 1;
        fillStyleValue = value;
      },
      get globalAlpha() {
        return alphaValue;
      },
      set globalAlpha(value: number) {
        alphaWrites += 1;
        alphaValue = value;
      },
    };

    const frame = model.frame;
    const painted = paintDensityLayer(context, layer, {
      width: frame.width,
      height: frame.height,
      devicePixelRatio: 1,
      projection: projectViewport(fullViewport(frame), frame),
      cull: fullViewport(frame),
      clip: { left: frame.left, right: frame.right, top: frame.top, bottom: frame.bottom },
    });
    expect(painted).toBe(layer.count);
    // 4 alternating chromosomes share 2 distinct colors -> exactly 2 fillStyle sets!
    expect(fillStyleWrites).toBe(2);
    expect(alphaWrites).toBeLessThanOrEqual(layer.count);
  });

  it("rejects truncated and mismatched packed payloads with TypeError", () => {
    expect(() => buildDensityLayerFromPacked("AAAA", model.bands, model.scale, model.parameters)).toThrow(TypeError);
  });
});
