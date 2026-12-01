export function buildLegacyGeneRegionRedirect(_series: string, gene: string): string {
  const trimmed = gene.trim();
  if (!trimmed || trimmed === "." || trimmed === ".." || /[\u0000-\u001f\u007f]/.test(gene)) {
    throw new TypeError("gene must be a non-empty safe path segment");
  }
  return `/gene/${encodeURIComponent(trimmed)}`;
}
