import { EXTRA_ASSOCIATION_FIELDS } from "./series-columns";

/** PheWeb matrices name each association column `<field>@<phenocode>`. */
export function matrixColumns(header: string) {
  const names = header.trim().replace(/^#/, "").split("\t");
  const positions = new Map(names.map((name, index) => [name, index]));
  if (positions.size !== names.length) throw new TypeError("Matrix header contains duplicate columns");
  const index = (name: string, alias?: string) => positions.get(name)
    ?? (alias ? positions.get(alias) : undefined) ?? -1;
  for (const name of names) {
    const separator = name.indexOf("@");
    if (separator < 0) continue;
    const phenocode = name.slice(separator + 1);
    if (!phenocode || !positions.has(`pval@${phenocode}`)) {
      throw new TypeError(`Matrix header is missing a p-value column for ${phenocode || "unnamed series"}`);
    }
  }
  const columns = {
    chrom: index("chrom"), pos: index("pos"), ref: index("ref"), alt: index("alt"),
    rsids: index("rsids"), nearestGenes: index("nearest_genes", "genes"),
    geneName: index("gene_name"), consequence: index("consequence"),
    numSamples: index("num_samples"), nSamples: index("n_samples"),
    sourceTest: index("test"), impQuality: index("imp_quality"),
  };
  for (const name of ["chrom", "pos", "ref", "alt"] as const) {
    if (columns[name] < 0) throw new TypeError("Matrix header is missing " + name);
  }
  // Optional annotations and statistics change both the variant prefix width
  // and the width of each series. Resolve every field independently.
  const series = names.flatMap((name, pval) => {
    if (!name.startsWith("pval@")) return [];
    const phenocode = name.slice("pval@".length);
    return [{
      phenocode, pval,
      beta: index(`beta@${phenocode}`),
      se: index(`sebeta@${phenocode}`, `se@${phenocode}`),
      af: index(`af@${phenocode}`),
      maf: index(`maf@${phenocode}`),
      numSamples: index(`num_samples@${phenocode}`),
      nSamples: index(`n_samples@${phenocode}`),
      sourceTest: index(`test@${phenocode}`),
      impQuality: index(`imp_quality@${phenocode}`),
      extraStats: EXTRA_ASSOCIATION_FIELDS.map(field => ({ field, index: index(`${field}@${phenocode}`, field) }))
        .filter(column => column.index >= 0),
    }];
  });
  if (!series.length) throw new TypeError("Matrix header has no p-value columns");
  return { ...columns, series, length: names.length };
}

export type MatrixColumns = ReturnType<typeof matrixColumns>;
