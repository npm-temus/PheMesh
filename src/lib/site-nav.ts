/** Header navigation: what is listed, and which item a pathname lights up. */
import {
  ALL_DATASETS_ABOUT_PATH,
  ALL_DATASETS_PATH,
  GLOBAL_VARIANT_COMPARE_PATH,
  type Dataset,
} from "./datasets";
import { datasetCapabilities } from "./dataset-capabilities";

export interface SiteNavItem {
  href: string;
  label: string;
  /**
   * Pathname prefixes that belong to this item. Listed explicitly because the
   * sections are not all under their own href: a phenotype's page is
   * `/pheno/[trait]`, which is not beneath `/phenotypes/`.
   */
  match: readonly string[];
}

const PHENOTYPES_NAV_ITEM: SiteNavItem = {
  // `/region/...` and `/compare` belong here too: their breadcrumbs sit under
  // Phenotypes.
  href: "/phenotypes",
  label: "Phenotypes",
  match: ["/phenotypes", "/pheno", "/region", "/compare"],
};
const INTERACTION_NAV_ITEM: SiteNavItem = {
  href: "/interactions",
  label: "Interactions",
  match: ["/interactions"],
};
const TOP_HITS_NAV_ITEM: SiteNavItem = {
  href: "/top-hits",
  label: "Top hits",
  match: ["/top-hits"],
};
const ABOUT_NAV_ITEM: SiteNavItem = {
  href: "/about",
  label: "About",
  match: ["/about"],
};

export const SITE_NAV_ITEMS: readonly SiteNavItem[] = [
  PHENOTYPES_NAV_ITEM,
  TOP_HITS_NAV_ITEM,
  ABOUT_NAV_ITEM,
];

/** Header navigation for the cross-biobank "All datasets" scope. */
export const ALL_DATASETS_NAV_ITEMS: readonly SiteNavItem[] = [
  {
    href: ALL_DATASETS_PATH,
    label: "Search",
    match: [ALL_DATASETS_PATH],
  },
  {
    href: GLOBAL_VARIANT_COMPARE_PATH,
    label: "Compare variant",
    match: [GLOBAL_VARIANT_COMPARE_PATH],
  },
  {
    href: ALL_DATASETS_ABOUT_PATH,
    label: "About",
    match: [ALL_DATASETS_ABOUT_PATH],
  },
];

/** Header items follow the selected study's verified capabilities. */
export function siteNavItems(dataset: Dataset): readonly SiteNavItem[] {
  const capabilities = datasetCapabilities(dataset);
  const items: SiteNavItem[] = [PHENOTYPES_NAV_ITEM];
  if (capabilities.interactions.phenotypeSummary) items.push(INTERACTION_NAV_ITEM);
  if (capabilities.topHits) items.push(TOP_HITS_NAV_ITEM);
  items.push(ABOUT_NAV_ITEM);
  return items;
}

/**
 * True for `prefix` itself or anything beneath it. The `/` boundary is what
 * keeps `/pheno` from also matching `/phenotypes`.
 */
function isWithin(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function isNavActive(pathname: string, item: SiteNavItem): boolean {
  return item.match.some((prefix) => isWithin(pathname, prefix));
}
