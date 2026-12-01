import { describe, expect, it } from "vitest";
import { LOCI_CAP, leadLocus, loadLoci } from "@/features/phenotype-page/server";
import { buildStrata } from "@/features/phenotype-page/strata";
import { GENOME_WIDE_SIG } from "@/lib/constants";
import { SAMPLE_ANCESTRY_IDS as ANCESTRIES, SAMPLE_LOOKUP } from "@/lib/ancestry-fixtures";
import { getCatalog } from "@/lib/pheweb/catalog";
import { getTraitSeries } from "@/lib/pheweb/queries";

/**
 * The phenotype page draws one fact from several places (tiles, the table, the
 * inspector). These pin that they cannot disagree on the shipped release, which
 * is where each of these has gone wrong.
 */
const catalog = getCatalog();
const traits = [...new Set(catalog.series.map((series) => series.trait))];

describe("phenotype page on the real release", () => {
  it("has every series to check", () => {
    expect(catalog.series.length).toBeGreaterThan(0);
  });

  it("lists as many candidate loci as the summary counts, up to the cap", () => {
    for (const series of catalog.series) {
      const loci = loadLoci(series.trait, series.ancestry);
      expect(loci.length, `${series.trait}/${series.ancestry}`).toBe(Math.min(LOCI_CAP, series.secondaryNumPeaks));
    }
  });

  it("counts genome-wide loci the same way in the tile as in the table", () => {
    for (const series of catalog.series) {
      if (series.secondaryNumPeaks > LOCI_CAP) continue; // the table holds only the strongest rows
      const loci = loadLoci(series.trait, series.ancestry);
      const significant = loci.filter((locus) => locus.p <= GENOME_WIDE_SIG).length;
      expect(significant, `${series.trait}/${series.ancestry}`).toBe(series.numPeaks);
    }
  });

  it("never reports fewer candidate loci than genome-wide ones, which the candidate count includes", () => {
    for (const series of catalog.series) {
      expect(series.secondaryNumPeaks, `${series.trait}/${series.ancestry}`).toBeGreaterThanOrEqual(series.numPeaks);
    }
  });

  it("names ONE strongest locus per stratum: the table's first row, wherever the summary's best disagrees", () => {
    for (const trait of traits) {
      const series = getTraitSeries(trait);
      const strata = buildStrata(series, (ancestry) => leadLocus(trait, ancestry), SAMPLE_LOOKUP);
      for (const stratum of strata) {
        const row = series.find((candidate) => candidate.ancestry === stratum.ancestry);
        if (!row?.best) continue;
        const first = loadLoci(trait, stratum.ancestry)[0];
        expect(stratum.lead?.id, `${trait}/${stratum.ancestry}`).toBe(first.id);
        // A disagreement with the summary is only ever a tie on the p-value (fan32_whr/srilanka is one).
        expect(first.p, `${trait}/${stratum.ancestry}`).toBe(row.best.pval);
      }
    }
  });

  it("gives the lead its effect size even where the summary could not join one", () => {
    for (const trait of traits) {
      const strata = buildStrata(getTraitSeries(trait), (ancestry) => leadLocus(trait, ancestry), SAMPLE_LOOKUP);
      for (const stratum of strata) {
        if (stratum.status === "ok") expect(stratum.lead?.beta, `${trait}/${stratum.ancestry}`).not.toBeNull();
      }
    }
  });

  it("makes four cells for every phenotype, in the data's own order, whichever strata exist", () => {
    for (const trait of traits) {
      const strata = buildStrata(getTraitSeries(trait), () => null, SAMPLE_LOOKUP);
      expect(strata.map((stratum) => stratum.ancestry)).toEqual([...ANCESTRIES]);
    }
  });

  it("marks a p-value of exactly 0 as at-the-floor, and never as a number", () => {
    const loci = catalog.series.flatMap((series) => loadLoci(series.trait, series.ancestry));
    const zero = loci.filter((locus) => locus.p === 0);
    expect(zero.length).toBeGreaterThan(0); // HbA1c / All-mega is one
    for (const locus of zero) {
      expect(locus.atFloor).toBe(true);
      expect(Number.isFinite(locus.q)).toBe(true);
      expect(locus.q).toBe(323);
    }
  });
});
