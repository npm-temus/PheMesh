import { LOCAL_DATASET } from "@/lib/datasets";
import { describe, expect, it } from "vitest";
import { decodeVariantPayload } from "@/features/variant-page/dataset";
import { buildFamilyView } from "@/features/variant-page/family";
import { loadVariantPage } from "@/features/variant-page/server";
import { buildPhewasExactFamily } from "@/features/visualizations-next/phewas/view-model";
import { variantPhewasSource } from "@/lib/pheweb/phewas";
import { SAMPLE_ANCESTRY_IDS as ANCESTRIES } from "@/lib/ancestry-fixtures";

/**
 * The variant page works from typed columns, not from the view-model the
 * server-side export routes use. They must still agree on every scientific
 * number, or the page and the file it offers to download would disagree about
 * what is significant. Checked on the real release, for a variant the existing
 * PheWAS suite already pins: 10 phenotypes, three ancestries (Pakistan has no
 * result), 30 supplied results.
 */
const VARIANT = { chrom: "11", pos: 5489252, ref: "T", alt: "C" } as const;

async function load() {
  const source = await variantPhewasSource(VARIANT.chrom, VARIANT.pos, VARIANT.ref, VARIANT.alt);
  if (source.status !== "ready") throw new Error("expected the real variant to be ready");
  const result = await loadVariantPage(LOCAL_DATASET, VARIANT);
  if (result.status !== "ready") throw new Error("expected ready");
  const decoded = decodeVariantPayload(result.data.payload);
  return { source, result, view: buildFamilyView(decoded.rows, decoded.ancestries) };
}

describe("variant page on the real release", () => {
  it("loads 11:5489252:T:C as a validated payload", async () => {
    const result = await loadVariantPage(LOCAL_DATASET, VARIANT);
    expect(result.status).toBe("ready");
    if (result.status !== "ready") return;
    expect(result.data.variant.variant_id).toBe("11:5489252:T:C");
    expect(result.data.release.releaseId).toMatch(/\S/);
    expect(result.data.payload.traits).toHaveLength(10);
    // Tiny at today's scale; the wire-format ceiling at 10,000 traits is tested separately.
    expect(JSON.stringify(result.data.payload).length).toBeLessThan(10_000);
  });

  it("reports an unknown variant as not found", async () => {
    expect((await loadVariantPage(LOCAL_DATASET, { chrom: "11", pos: 1, ref: "A", alt: "T" })).status).toBe("not_found");
  });

  it("agrees with the rows themselves on denominators, thresholds, significance and numbers", async () => {
    const { source, view } = await load();

    for (const [slot, ancestry] of ANCESTRIES.entries()) {
      // Counted straight from the source rows, not from the code under test.
      const supplied = source.rows.filter((row) => row.stats[ancestry].pval !== null);
      const threshold = supplied.length > 0 ? 0.05 / supplied.length : null;
      const summary = view.summaries[slot];
      expect(summary.tested).toBe(supplied.length);
      expect(summary.threshold).toBe(threshold);
      if (threshold === null) {
        // An ancestry that supplied nothing has no panel and no column of data.
        expect(view.panelOf[slot]).toBe(-1);
        continue;
      }
      const j = view.panelOf[slot];
      expect(view.panels[j].denominator).toBe(supplied.length);
      expect(summary.significant).toBe(supplied.filter((row) => row.stats[ancestry].pval! < threshold).length);
      for (const row of supplied) {
        const stat = row.stats[ancestry];
        const t = view.indexOfCode.get(row.trait);
        expect(t, `${row.trait} is in the family`).toBeDefined();
        expect(view.label[t!]).toBe(row.trait_label?.trim() || row.trait);
        expect(view.cols[j].p[t!]).toBe(stat.pval);
        expect(view.cols[j].q[t!]).toBeCloseTo(stat.pval! <= 0 ? 323 : Math.min(323, -Math.log10(stat.pval!)), 9);
        expect(Number.isNaN(view.cols[j].beta[t!])).toBe(stat.beta === null);
      }
    }
  });

  it("is the family the export route builds, panel for panel", async () => {
    const { source, view } = await load();
    const exact = buildPhewasExactFamily(source.rows, source.ancestries.map((info) => info.id));
    expect(view.n).toBe(exact.activeRows.length);
    expect(view.panels.map((p) => p.ancestry)).toEqual(exact.panels.map((p) => p.ancestry));
    expect(view.panels.map((p) => p.denominator)).toEqual(exact.panels.map((p) => p.denominator));
    expect(view.panels.map((p) => p.threshold)).toEqual(exact.panels.map((p) => p.threshold));
    exact.activeRows.forEach((row, t) => expect(view.code[t]).toBe(row.trait));
  });

  it("calls a phenotype significant exactly when some ancestry's own family does", async () => {
    const { source, view } = await load();
    const passing = new Set<string>();
    for (const ancestry of ANCESTRIES) {
      const supplied = source.rows.filter((row) => row.stats[ancestry].pval !== null);
      for (const row of supplied) if (row.stats[ancestry].pval! < 0.05 / supplied.length) passing.add(row.trait);
    }
    expect(new Set(Array.from(view.sigByX, (t) => view.code[t]))).toEqual(passing);
    expect(passing.size).toBeGreaterThan(0);
  });

  it("gives Pakistan no column, as it supplies nothing for this variant", async () => {
    const { view } = await load();
    expect(view.panels.some((panel) => panel.ancestry === "pakistan")).toBe(false);
    expect(view.summaries[ANCESTRIES.indexOf("pakistan")].tested).toBe(0);
    expect(view.panels.map((panel) => panel.ancestry)).toEqual(["all-mega", "bangladesh", "srilanka"]);
  });
});
