import "server-only";

import { ancestryHref } from "@/features/phenotype-page/links";
import { locusFromHit, type Locus } from "@/features/phenotype-page/locus";
import type { RelatedLink } from "@/features/phenotype-page/about-section";
import type { Ancestry } from "@/lib/constants";
import { getRelatedTraits, getTraitTopLoci } from "@/lib/pheweb/queries";

/** Most loci the page lists. Two series exceed it (Body Height 269, Muscle Mass 201), and say so. */
export const LOCI_CAP = 200;

export type TraitLoci = Readonly<{
  /** The selected stratum's candidate loci, strongest first. */
  loci: Locus[];
  /** The strongest locus of any stratum, from the same list the table uses; null when it has none. */
  leadFor(ancestry: Ancestry): Locus | null;
}>;

/**
 * The strongest candidate loci of the selected stratum, strongest first, as the
 * table and the inspector both read them, plus each stratum's lead for the
 * tiles. One list feeds all of them, so the page cannot name one variant
 * "strongest" in a tile and show another in the first row.
 *
 * One pass over the top hits for the whole trait: the page used to filter the
 * full array once per stratum per request (the selected stratum's list, then a
 * lead for each of the others).
 */
export function loadTraitLoci(trait: string, selectedAncestry: Ancestry): TraitLoci {
  const hits = getTraitTopLoci(trait, LOCI_CAP);
  const loci = (hits.get(selectedAncestry) ?? []).map(locusFromHit);
  return {
    loci,
    leadFor(ancestry) {
      // The selected stratum's lead IS the head of its own list, not a second Locus built from the same hit.
      if (ancestry === selectedAncestry) return loci[0] ?? null;
      const head = hits.get(ancestry)?.[0];
      return head ? locusFromHit(head) : null;
    },
  };
}

/* The two below are one-stratum entry points on the same code, for callers that
   want one stratum; the page reads every stratum at once through `loadTraitLoci`. */

export function loadLoci(trait: string, ancestry: Ancestry): Locus[] {
  return loadTraitLoci(trait, ancestry).loci;
}

export function leadLocus(trait: string, ancestry: Ancestry): Locus | null {
  return loadTraitLoci(trait, ancestry).leadFor(ancestry);
}

export function relatedLinks(trait: string, ancestry: Ancestry): RelatedLink[] {
  return getRelatedTraits(trait, ancestry).map((row) => ({
    label: row.traitLabel,
    href: ancestryHref(row.trait, ancestry, new URLSearchParams()),
  }));
}
