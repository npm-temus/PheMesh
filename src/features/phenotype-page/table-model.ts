import type { Locus } from "@/features/phenotype-page/locus";

export const PAGE_SIZES = [10, 25, 50] as const;
export type PageSize = (typeof PAGE_SIZES)[number];

export const SORT_KEYS = ["pval", "gene", "af"] as const;
export type SortKey = (typeof SORT_KEYS)[number];

export const SORT_LABEL: Record<SortKey, string> = {
  pval: "P-value",
  gene: "Gene A-Z",
  af: "Highest AF",
};

export type TableFilter = Readonly<{ query: string; sort: SortKey }>;
export const EMPTY_FILTER: TableFilter = { query: "", sort: "pval" };

export function isSortKey(value: string): value is SortKey {
  return (SORT_KEYS as readonly string[]).includes(value);
}

export function isPageSize(value: number): value is PageSize {
  return (PAGE_SIZES as readonly number[]).includes(value);
}

function matchesNeedle(locus: Locus, needle: string): boolean {
  if (locus.id.toLowerCase().includes(needle)) return true;
  for (let i = 0; i < locus.rsids.length; i += 1) {
    if (locus.rsids[i].toLowerCase().includes(needle)) return true;
  }
  for (let i = 0; i < locus.genes.length; i += 1) {
    if (locus.genes[i].toLowerCase().includes(needle)) return true;
  }
  return false;
}

/**
 * One collator, pinned to English: a bare `localeCompare` follows the reader's
 * browser locale, so the same table would list genes in a different order for
 * a Swedish and an English reader. `numeric` puts ADCY2 before ADCY10, and
 * `base` ignores case and accents so such genes tie and keep the release's order.
 */
const GENE_COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** True when rows carry MAF without source AF (e.g. PheWeb 1 datasets like MGI-BioVU). */
export function isMafOnlyLoci(loci: readonly Pick<Locus, "af" | "maf">[]): boolean {
  return loci.some((locus) => locus.maf != null) && loci.every((locus) => locus.af == null);
}

/**
 * The rows the table shows. `Array.prototype.sort` is stable, so loci that tie
 * keep the release's own order: two equal p-values never swap between renders.
 * Frequency sorting falls back to MAF when source AF is absent; missing values
 * sort last rather than as zero, because zero is a real value.
 */
export function filterAndSort(loci: readonly Locus[], filter: TableFilter): Locus[] {
  const needle = filter.query.trim().toLowerCase();
  const rows = needle === "" ? loci.slice() : loci.filter((locus) => matchesNeedle(locus, needle));
  if (filter.sort === "gene") {
    const keyed = rows.map((locus) => ({
      locus,
      key: locus.genes.length === 0 ? "" : locus.genes.length === 1 ? locus.genes[0] : locus.genes.join(),
    }));
    keyed.sort((a, b) => {
      if (a.key === "" && b.key === "") return 0;
      if (a.key === "") return 1;
      if (b.key === "") return -1;
      return GENE_COLLATOR.compare(a.key, b.key);
    });
    for (let i = 0; i < keyed.length; i += 1) {
      rows[i] = keyed[i].locus;
    }
  } else if (filter.sort === "af") {
    rows.sort((a, b) => (b.af ?? b.maf ?? -1) - (a.af ?? a.maf ?? -1));
  } else {
    rows.sort((a, b) => a.p - b.p);
  }
  return rows;
}

export type Page = Readonly<{
  page: number;
  pages: number;
  start: number;
  rows: readonly Locus[];
}>;

export function paginate(rows: readonly Locus[], page: number, size: number): Page {
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(Math.max(1, page), pages);
  const start = (current - 1) * size;
  return { page: current, pages, start, rows: rows.slice(start, start + size) };
}
