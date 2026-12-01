import { locusFromBest, type Locus } from "@/features/phenotype-page/locus";
import type { Ancestry, AncestryLookup } from "@/lib/ancestry";
import type { PhewebSeries } from "@/lib/pheweb/catalog";

/**
 * - `ok`: analysed, and it returned an association.
 * - `null`: analysed, but the release carries no association result for it.
 * - `missing`: never run for this phenotype in this release.
 *
 * The last two are both missing evidence rather than a negative finding, but
 * they are different facts, so the page words them differently.
 */
export type StratumStatus = "ok" | "null" | "missing";

export type Stratum = Readonly<{
  ancestry: Ancestry;
  /** How the release names, colours and flags this ancestry, so what draws a stratum needs no lookup of its own. */
  label: string;
  color: string;
  pooled: boolean;
  status: StratumStatus;
  /** Rows in the series file. Null when the release did not supply a count. */
  tested: number | null;
  /** Source-reported participant counts, distinct from the variant count. */
  numSamples?: number | null;
  numCases?: number | null;
  numControls?: number | null;
  /** Loci at p <= 5e-8, as PheWeb counts them. */
  genomeWide: number;
  /** Loci at p <= 1e-6 (genome-wide ones included), as PheWeb counts them. */
  candidate: number;
  candidateSupplied?: boolean;
  /** Median-quantile lambda_GC; NOT the 0.01-quantile `gc_lambda_hundred`. */
  lambda: number | null;
  /** The strongest locus of this stratum, from the same list the table uses. */
  lead: Locus | null;
}>;

/**
 * One entry per ancestry of the release, in the registry's order, whether or not
 * this phenotype has the stratum, so the tiles and the comparison table always
 * have a cell for every ancestry.
 *
 * `leadFor` supplies the strongest locus. It is a seam, not a convenience: the
 * summary's `best` and the top-hits order can name different variants when two
 * p-values tie (fan32_whr / srilanka does), and the page must show ONE
 * strongest locus everywhere. The server passes the top-hits head; this module
 * falls back to the summary's `best` only when that list is empty.
 */
export function buildStrata(
  series: readonly PhewebSeries[],
  leadFor: (ancestry: Ancestry) => Locus | null,
  ancestries: AncestryLookup,
): Stratum[] {
  return ancestries.list.map(({ id: ancestry, label, color, pooled }): Stratum => {
    const found = series.find((row) => row.ancestry === ancestry);
    if (!found) {
      return { ancestry, label, color, pooled, status: "missing", tested: null, genomeWide: 0, candidate: 0, lambda: null, lead: null };
    }
    const lead = leadFor(ancestry) ?? (found.best ? locusFromBest(found.best, found.bestEffect) : null);
    return {
      ancestry,
      label,
      color,
      pooled,
      status: found.best === null ? "null" : "ok",
      tested: found.numVariantsTested,
      numSamples: found.numSamples ?? null,
      numCases: found.numCases ?? null,
      numControls: found.numControls ?? null,
      genomeWide: found.numPeaks,
      candidate: found.secondaryNumPeaks,
      ...(found.candidateCountSupplied === false ? { candidateSupplied: false } : {}),
      lambda: found.lambdaGC,
      lead,
    };
  });
}

/** A `?ancestry=` the page could not show, and why. */
export type UnhonouredAncestry = Readonly<{
  requested: Ancestry;
  /**
   * `missing`: never analysed for this phenotype. `no_association`: analysed,
   * but the release carries no association result for it.
   */
  reason: "missing" | "no_association";
}>;

export type AncestryPick = Readonly<{ selected: Ancestry; unhonoured: UnhonouredAncestry | null }>;

/**
 * Which stratum the page shows.
 *
 * The requested one, but only when it exists AND returned an association: a
 * stratum with none has no plot or loci to show, and landing on it would put a
 * disabled-looking tile in the "Viewing" state over an empty plot. Otherwise the
 * first analysed stratum that has an association (the registry's order, which is
 * how the catalog lists a trait's series), and failing that the first analysed one. The same rule picks the default when nothing was
 * requested, so a phenotype whose first stratum came back empty opens on one
 * that did not.
 *
 * `unhonoured` is set whenever a stratum was requested and a different one is
 * shown, so the page can say so instead of presenting another stratum's result
 * as the one asked for. It is null when the requested stratum is the one shown,
 * even if that stratum is empty because every analysed stratum is.
 *
 * `series` must not be empty: the page answers "not found" before it asks.
 */
export function pickAncestry(series: readonly PhewebSeries[], requested: Ancestry | null): AncestryPick {
  const first = series[0];
  if (!first) throw new RangeError("pickAncestry needs at least one analysed stratum");
  const asked = requested === null ? undefined : series.find((row) => row.ancestry === requested);
  if (asked && asked.best !== null) return { selected: asked.ancestry, unhonoured: null };
  const selected = (series.find((row) => row.best !== null) ?? first).ancestry;
  if (requested === null || requested === selected) return { selected, unhonoured: null };
  return { selected, unhonoured: { requested, reason: asked ? "no_association" : "missing" } };
}

/** The notice for a request `pickAncestry` did not honour; `shown` is the stratum the page fell back to. */
export function unhonouredNotice(unhonoured: UnhonouredAncestry, shown: Ancestry, ancestries: AncestryLookup): string {
  const asked = ancestries.label(unhonoured.requested);
  const instead = ancestries.label(shown);
  return unhonoured.reason === "missing"
    ? `No ${asked} result exists for this phenotype in this release. Showing ${instead} instead.`
    : `${asked} was analyzed for this phenotype but returned no association. Showing ${instead} instead.`;
}

export function missingEvidenceText(status: StratumStatus): string {
  return status === "missing" ? "Not analyzed in this release" : status === "null" ? "No association returned" : "No candidate loci";
}
