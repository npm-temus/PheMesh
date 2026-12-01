import { describe, expect, it } from "vitest";
import { buildPhewasExactFamily, yAxisForMaximum } from "@/features/visualizations-next/phewas/view-model";
import { variantPhewasSource } from "@/lib/pheweb/phewas";

describe("the PheWAS family on the real release", () => {
  it("holds all 30 supplied results for 11:5489252:T:C", async () => {
    const source = await variantPhewasSource("11", 5489252, "T", "C");
    expect(source.status).toBe("ready");
    if (source.status !== "ready") return;
    const family = buildPhewasExactFamily(source.rows, source.ancestries.map((info) => info.id));

    expect(family.hypotheses).toHaveLength(30);
    // Pakistan supplied nothing for this variant, so it has no panel.
    expect(family.panels.map((panel) => panel.ancestry)).toEqual(["all-mega", "bangladesh", "srilanka"]);
    for (const panel of family.panels) {
      expect(panel.hypotheses).toHaveLength(10);
      expect(panel.denominator).toBe(10);
      expect(panel.threshold).toBe(0.05 / 10);
    }
    // The axis the plot draws for this variant: broken at 20, so its strongest hit does not flatten everything else.
    const tallest = Math.max(
      2,
      ...family.hypotheses.map((hypothesis) => hypothesis.q),
      ...family.panels.flatMap((panel) => panel.threshold === null ? [] : [-Math.log10(panel.threshold)]),
    );
    expect(yAxisForMaximum(tallest)).toEqual({ maximumQ: 153, ticks: [0, 5, 10, 15, 20, 153], breakQ: 20 });
  });
});
