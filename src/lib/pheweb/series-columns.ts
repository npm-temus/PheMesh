/** Optional numeric statistics supplied by PheWeb2's association schema. */
export const EXTRA_ASSOCIATION_FIELDS = ["or", "case_af", "control_af", "ac", "r2", "tstat"] as const;
export type ExtraAssociationField = typeof EXTRA_ASSOCIATION_FIELDS[number];

/** Resolve column positions once, including legacy names used by PheWeb files. */
export function seriesColumns(header: string) {
  const names = header.trim().replace(/^#/, "").split("\t");
  const index = (name: string, alias?: string) => {
    const found = names.indexOf(name);
    return found >= 0 || !alias ? found : names.indexOf(alias);
  };
  const columns = {
    chrom: index("chrom"), pos: index("pos"), ref: index("ref"), alt: index("alt"),
    rsids: index("rsids"), nearestGenes: index("nearest_genes", "genes"),
    pval: index("pval"), beta: index("beta"), se: index("sebeta", "se"),
    af: index("af"), maf: index("maf"), consequence: index("consequence"), geneName: index("gene_name"),
    numSamples: index("num_samples"), nSamples: index("n_samples"),
    sourceTest: index("test"), impQuality: index("imp_quality"),
    extraStats: EXTRA_ASSOCIATION_FIELDS.map(field => ({ field, index: index(field) })).filter(column => column.index >= 0),
  };
  for (const name of ["chrom", "pos", "ref", "alt", "pval"] as const) {
    if (columns[name] < 0) throw new TypeError("Series header is missing " + name);
  }
  return columns;
}

export type SeriesColumns = ReturnType<typeof seriesColumns>;

/**
 * PheWeb's comma-joined list fields (`rsids`, `nearest_genes`, gene-alias `canonicals_comma`): parts are
 * trimmed and empty parts dropped, so `""` or a missing field is no labels rather than `[""]`.
 */
export function splitLabels(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  const parts: string[] = [];
  for (const piece of raw.split(",")) {
    const trimmed = piece.trim();
    if (trimmed.length > 0) parts.push(trimmed);
  }
  return parts;
}
