import type { DatasetAncestryGroup } from "@/lib/datasets";
import type { GenomeBuild } from "@/lib/genomics/genome-build";
import styles from "./global-search.module.css";

/** Badge classes shared by the directory (client) and the search results table (server). */
export function buildBadgeClass(build: GenomeBuild | null): string {
  if (build === "GRCh38") return `${styles.build} ${styles.build38}`;
  if (build === "GRCh37") return `${styles.build} ${styles.build37}`;
  return `${styles.build} ${styles.buildUnknown}`;
}

export function ancestryDotClass(ancestry: DatasetAncestryGroup): string {
  switch (ancestry) {
    case "East Asian":
      return styles.dotEastAsian;
    case "European":
      return styles.dotEuropean;
    case "African":
    case "South Asian":
    case "Admixed American":
    case "Multi-ancestry":
      return styles.dotMultiAncestry;
    case "Middle Eastern":
      return styles.dotMiddleEastern;
    default:
      return styles.dotNeutral;
  }
}
