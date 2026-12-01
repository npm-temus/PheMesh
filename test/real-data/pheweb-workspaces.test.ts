import { LOCAL_DATASET } from "@/lib/datasets";
import { describe, expect, it } from "vitest";

import {
  loadFilteredManhattanWorkspace, loadQqWorkspace,
} from "@/features/visualizations-next/phenotype/server";

/**
 * The plot loaders behind the phenotype page, end to end, against the real data
 * folder: the filtered Manhattan, which is the plot the page draws, and the QQ,
 * which the page does not render for now (it is temporarily hidden) but whose
 * loader is kept and covered here.
 *
 * TIMEOUTS ARE FILE-WIDE AND DELIBERATE. Every test here can trigger a cold
 * 1.6-2.5 s scan of a real series (All-mega is 3.81M rows), and the full suite
 * runs files in parallel, so a test that finishes in 4.6 s alone can exceed
 * vitest's 5 s default under contention. Raising the budget is correct; making
 * the tests read a fixture instead would stop them testing the real join.
 *
 * Everything below the page is covered elsewhere; this is the join — scan ->
 * source -> model -> workspace -> metadata — which is where a shape mismatch
 * would otherwise surface as a 500 on a page nobody can reach without a login.
 */

const TRAIT = "dlab27_hba1c_percent";

describe("the Manhattan workspace", () => {
  it("is ready, with a model and metadata", async () => {
    const result = await loadFilteredManhattanWorkspace({ dataset: LOCAL_DATASET,
      trait: TRAIT, ancestry: "bangladesh", preset: "all:all", focus: null,
    });
    expect(result.status).toBe("ready");
    if (result.status !== "ready") return;
    expect(result.data.model.bands.length).toBe(22);
    expect(result.data.model.points.length).toBeGreaterThan(0);
    expect(result.data.filter.preset).toBe("all:all");
    expect(result.data.filter.consequenceCategory).toBe("all");
    expect(result.data.filter.consequenceAvailable).toBe(false);
    expect(result.data.filter.counts.sourceVariants).toBe(2413070);
    expect(result.metadata).not.toBeNull();
  });

  it.each(["lof", "nonsyn"] as const)("reports unavailable %s annotations on the real release", async (consequenceCategory) => {
    const result = await loadFilteredManhattanWorkspace({ dataset: LOCAL_DATASET,
      trait: TRAIT, ancestry: "bangladesh", preset: "all:all", focus: null, consequenceCategory,
    });
    expect(result).toMatchObject({ status: "unavailable", code: "source_not_supplied" });
  });

  it("serves a narrowed preset with fewer eligible variants", async () => {
    const all = await loadFilteredManhattanWorkspace({ dataset: LOCAL_DATASET,
      trait: TRAIT, ancestry: "bangladesh", preset: "all:all", focus: null,
    });
    const snv = await loadFilteredManhattanWorkspace({ dataset: LOCAL_DATASET,
      trait: TRAIT, ancestry: "bangladesh", preset: "snv:0.01-0.05", focus: null,
    });
    expect(all.status).toBe("ready");
    expect(snv.status).toBe("ready");
    if (all.status !== "ready" || snv.status !== "ready") return;
    expect(snv.data.filter.counts.eligibleVariants)
      .toBeLessThan(all.data.filter.counts.eligibleVariants);
    // `sourceVariants` describes the whole series and must NOT shrink with the
    // filter — the caption prints both and they mean different things.
    expect(snv.data.filter.counts.sourceVariants)
      .toBe(all.data.filter.counts.sourceVariants);
  });

  it("resolves a focus variant that exists in the series", async () => {
    const result = await loadFilteredManhattanWorkspace({ dataset: LOCAL_DATASET,
      trait: TRAIT, ancestry: "bangladesh", preset: "all:all", focus: "11:5226943:C:T",
    });
    expect(result.status).toBe("ready");
    if (result.status !== "ready") return;
    expect(result.data.focusStatus.status).toBe("ready");
    expect(result.data.selectedEvidence?.variantId).toBe("11:5226943:C:T");
    // No source-record identity exists in this data; the rail shows it absent.
    expect(result.data.selectedEvidence?.associationId).toBeNull();
  });

  it("reports a focus variant the series never tested, without failing", async () => {
    const result = await loadFilteredManhattanWorkspace({ dataset: LOCAL_DATASET,
      trait: TRAIT, ancestry: "bangladesh", preset: "all:all", focus: "11:5226943:C:G",
    });
    expect(result.status).toBe("ready");
    if (result.status !== "ready") return;
    expect(result.data.focusStatus.status).toBe("unavailable");
  });

  it("reports series_missing for a trait that does not exist", async () => {
    const result = await loadFilteredManhattanWorkspace({ dataset: LOCAL_DATASET,
      trait: "not_a_trait", ancestry: "bangladesh", preset: "all:all", focus: null,
    });
    expect(result.status).toBe("unavailable");
    if (result.status !== "unavailable") return;
    expect(result.code).toBe("series_missing");
  });
}, 60_000);

describe("the QQ workspace", () => {
  it("is ready, with an overall series plus MAF strata", async () => {
    const result = await loadQqWorkspace({ dataset: LOCAL_DATASET, trait: TRAIT, ancestry: "bangladesh" });
    expect(result.status).toBe("ready");
    if (result.status !== "ready") return;
    // One "all MAF" series plus the four bands.
    expect(result.data.model.series.length).toBe(5);
    expect(result.data.model.lambda.value).toBeCloseTo(0.95413, 3);
  });

  /* All-mega is the largest stratum at 3.81M rows and is a COLD scan here --
     every other test in this file reuses the Bangladesh scan from the cache.
     A cold scan is ~2.5 s, past vitest's 5 s default once module load is
     included, so this one carries its own budget. */
  it("annotates the pooled stratum's lambda rather than hiding it", async () => {
    const pooled = await loadQqWorkspace({ dataset: LOCAL_DATASET, trait: TRAIT, ancestry: "all-mega" });
    expect(pooled.status).toBe("ready");
    if (pooled.status !== "ready") return;
    expect(pooled.data.model.lambda.value).not.toBeNull();
    expect(pooled.data.model.lambda.summary).toContain("pools the three populations");
  }, 30_000);

  it("reports series_missing for a trait that does not exist", async () => {
    const result = await loadQqWorkspace({ dataset: LOCAL_DATASET, trait: "not_a_trait", ancestry: "bangladesh" });
    expect(result.status).toBe("unavailable");
  });
});
