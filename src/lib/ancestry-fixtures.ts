import { createAncestryLookup, type AncestryInfo } from "@/lib/ancestry";

/**
 * Strata for tests. The app itself carries no list of strata (a release
 * declares them), so a test that needs some says which release it is imitating.
 */

/**
 * The sample release: the four strata `data/pheno-list.json` declares, presented
 * the way `data/ancestries.json` presents them. Order matters (the pooled
 * stratum first, as the sample's file lists it), and so do the label "Sri Lanka"
 * and the pooled flag.
 */
export const SAMPLE_ANCESTRIES: readonly AncestryInfo[] = [
  { id: "all-mega", label: "All-mega", color: "#9467bd", pooled: true },
  { id: "bangladesh", label: "Bangladesh", color: "#2d5da1", pooled: false },
  { id: "pakistan", label: "Pakistan", color: "#e07b39", pooled: false },
  { id: "srilanka", label: "Sri Lanka", color: "#2ca02c", pooled: false },
];

export const SAMPLE_ANCESTRY_IDS: readonly string[] = SAMPLE_ANCESTRIES.map((info) => info.id);
export const SAMPLE_LOOKUP = createAncestryLookup(SAMPLE_ANCESTRIES);

/**
 * A release that shares nothing with the sample: three populations and a
 * pooled trans-ethnic stratum listed last. For tests that must prove a page
 * follows the data rather than the sample.
 */
export const SECOND_RELEASE_ANCESTRIES: readonly AncestryInfo[] = [
  { id: "chinese", label: "Chinese", color: "#0f8b8d", pooled: false },
  { id: "malay", label: "Malay", color: "#8c564b", pooled: false },
  { id: "indian", label: "Indian", color: "#b83280", pooled: false },
  { id: "trans", label: "Trans-ethnic", color: "#5b6b7a", pooled: true },
];
export const SECOND_RELEASE_LOOKUP = createAncestryLookup(SECOND_RELEASE_ANCESTRIES);
