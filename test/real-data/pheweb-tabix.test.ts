import { describe, expect, it } from "vitest";

import { parseDecodedVariantId } from "@/lib/variants";
import { getCatalog } from "@/lib/pheweb/catalog";
import { seriesRegion, seriesVariant, variantPhewas } from "@/lib/pheweb/tabix";

const HBB = parseDecodedVariantId("11:5226943:C:T")!;

describe("tabix reads over the real BGZF files", () => {
  it("finds one variant in one series", async () => {
    const row = await seriesVariant("dlab27_hba1c_percent", "bangladesh", HBB);
    expect(row).not.toBeNull();
    expect(row!.variantId).toBe("11:5226943:C:T");
    expect(row!.rsids).toContain("rs33950507");
    expect(row!.nearestGenes).toContain("HBB");
    expect(row!.pval).toBe(0);
    // The source header contains AF but no MAF column: preserve its value and
    // keep an absent statistic missing rather than deriving a second one.
    expect(row!.af).toBeCloseTo(0.115, 6);
    expect(row!.maf).toBeNull();
  });

  it("returns null for a series that never tested the variant", async () => {
    const absent = parseDecodedVariantId("11:5226943:C:G")!;
    expect(await seriesVariant("dlab27_hba1c_percent", "bangladesh", absent)).toBeNull();
  });

  it("returns null for an unknown trait rather than throwing", async () => {
    expect(await seriesVariant("not_a_trait", "bangladesh", HBB)).toBeNull();
  });

  it("reads a 500 kb region", async () => {
    const rows = await seriesRegion("dlab27_hba1c_percent", "bangladesh", "11", 5_000_000, 5_500_000);
    expect(rows).not.toBeNull();
    // Independently counted with a hand-written linear-index reader: 863.
    expect(rows!).toHaveLength(863);
    for (const row of rows!) {
      expect(row.pos).toBeGreaterThanOrEqual(5_000_000);
      expect(row.pos).toBeLessThanOrEqual(5_500_000);
    }
  });

  it("keeps a region sorted by position", async () => {
    const rows = (await seriesRegion("dlab27_hba1c_percent", "bangladesh", "11", 5_000_000, 5_500_000))!;
    for (let i = 1; i < rows.length; i += 1) {
      expect(rows[i].pos).toBeGreaterThanOrEqual(rows[i - 1].pos);
    }
  });
});

describe("PheWAS from the matrix, in one seek", () => {
  it("returns every series that tested the variant", async () => {
    const hit = await variantPhewas(HBB);
    expect(hit).not.toBeNull();
    expect(hit!.variantId).toBe("11:5226943:C:T");
    expect(hit!.rsids).toContain("rs33950507");
    expect(hit!.cells.length).toBeGreaterThan(0);
    // 40 series in the matrix, split between tested and untested.
    expect(hit!.cells.length + hit!.untestedPhenocodes.length).toBe(40);
  });

  it("distinguishes 'not tested here' from 'tested, null'", async () => {
    const hit = (await variantPhewas(HBB))!;
    // An untested stratum is an EMPTY cell in the matrix, never a zero. If this
    // ever became 0 rows untested while cells stayed at 40, the empty-string
    // encoding would have been misread as a p-value of 0 — the strongest
    // possible result — for every stratum that did not test the variant.
    for (const cell of hit.cells) {
      expect(cell.pval).toBeGreaterThanOrEqual(0);
      expect(cell.pval).toBeLessThanOrEqual(1);
    }
    expect(new Set(hit.untestedPhenocodes).size).toBe(hit.untestedPhenocodes.length);
  });

  it("agrees on every matrix statistic with an independent lookup in each series file", async () => {
    const hit = (await variantPhewas(HBB))!;
    expect(hit.cells.length).toBeGreaterThan(0);
    const catalog = getCatalog();
    for (const cell of hit.cells) {
      const series = catalog.byPhenocode.get(cell.phenocode)!;
      const row = await seriesVariant(series.trait, series.ancestry, HBB);
      expect(row, cell.phenocode).not.toBeNull();
      expect(row, cell.phenocode).toMatchObject({
        pval: cell.pval, beta: cell.beta, se: cell.se, af: cell.af, maf: cell.maf,
      });
    }
  }, 30_000);

  it("returns null for a variant not in the matrix", async () => {
    expect(await variantPhewas(parseDecodedVariantId("11:5226943:C:G")!)).toBeNull();
  });
});

describe("the series reader cache is bounded", () => {
  /**
   * `MAX_SERIES_READERS` in `tabix.ts`. Nothing else in the suite reaches the
   * eviction branch: every other case here resolves to the one phenocode
   * `B_dlab27_hba1c_percent`, so the map never grows past a single entry and the
   * `while (cache.size > MAX_SERIES_READERS)` loop never runs.
   *
   * It is worth a test rather than left to review, because a reader permanently
   * retains its decompressed `.tbi` -- 2,703,901 bytes on this drop -- and the
   * map used to be unbounded. That is ~103 MB across these 40 series but ~103 GB
   * at the 10,000 x 4 target, and a regression that evicted the NEWEST entry
   * instead of the oldest would still return a usable reader from every call,
   * so it would pass every other assertion in this file while thrashing.
   */
  const CAP = 8;

  const readers = () =>
    (globalThis as unknown as Record<symbol, { series: Map<string, unknown> } | undefined>)[
      Symbol.for("pheweb.tabix")
    ]?.series;

  it("evicts least-recently-used past the cap, and does so transparently", async () => {
    const picks = getCatalog().series.filter((s) => s.best !== null).slice(0, CAP + 1);
    expect(picks).toHaveLength(CAP + 1);
    expect(new Set(picks.map((s) => s.phenocode)).size).toBe(CAP + 1);

    const read = (s: (typeof picks)[number]) =>
      seriesRegion(s.trait, s.ancestry, s.best!.chrom, s.best!.pos - 500, s.best!.pos + 500);

    const first = picks[0];
    const firstRows = await read(first);
    expect(firstRows).not.toBeNull();
    expect(firstRows!.length).toBeGreaterThan(0);

    let peak = 0;
    for (const series of picks.slice(1)) {
      await read(series);
      peak = Math.max(peak, readers()?.size ?? 0);
    }

    // The cap is reached (so this is not passing vacuously) and never exceeded.
    expect(peak).toBe(CAP);
    // The OLDEST reader went, not the newest: `first` was used least recently.
    expect([...(readers()?.keys() ?? [])]).not.toContain(first.phenocode);
    expect([...(readers()?.keys() ?? [])]).toContain(picks[CAP].phenocode);

    // Eviction is invisible to a caller: the reader is simply rebuilt.
    expect(await read(first)).toEqual(firstRows);
  });

  /**
   * The eviction test above cannot see the recency refresh: it only ever walks
   * forward through distinct series, so insertion order and use order agree and
   * a cache that never reordered on a hit would pass it. This is the case that
   * separates an LRU from a plain insertion-order queue, and without it a reader
   * being actively re-read is evicted while eight it has finished with survive.
   */
  it("a re-read rescues a reader from the next eviction", async () => {
    const picks = getCatalog().series.filter((s) => s.best !== null).slice(0, CAP + 2);
    expect(picks).toHaveLength(CAP + 2);

    const read = (s: (typeof picks)[number]) =>
      seriesRegion(s.trait, s.ancestry, s.best!.chrom, s.best!.pos - 500, s.best!.pos + 500);

    // Fill the cache to exactly the cap, so its contents are these CAP series in
    // this order regardless of what earlier tests in this file left behind.
    for (const series of picks.slice(0, CAP)) await read(series);
    expect(readers()?.size).toBe(CAP);

    const [rescued, sacrificed] = picks;
    await read(rescued); // a HIT -- must move it to the back of the queue
    await read(picks[CAP]); // a MISS -- forces exactly one eviction

    const resident = [...(readers()?.keys() ?? [])];
    expect(resident).toContain(rescued.phenocode);
    expect(resident).not.toContain(sacrificed.phenocode);
  });
});
