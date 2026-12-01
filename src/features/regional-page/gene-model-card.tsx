import type { GeneModelOutcome, RegionGene } from "@/features/regional-page/contracts";
import { PORTAL_SOURCE_LABEL } from "@/features/regional-page/sources";
import { formatCount } from "@/features/variant-page/format";
import { GENOME_BUILD } from "@/lib/constants";

const BRAND = "#584199";

const GENE_TYPES: Readonly<Record<string, string>> = {
  protein_coding: "protein coding",
  lncRNA: "long non-coding RNA",
  miRNA: "microRNA",
  snRNA: "small nuclear RNA",
  snoRNA: "small nucleolar RNA",
  rRNA: "ribosomal RNA",
};
const geneType = (type: string | null): string => (type === null ? "not stated" : GENE_TYPES[type] ?? type.replaceAll("_", " "));
const strandText = (strand: RegionGene["strand"]): string =>
  strand === "+" ? "+ (forward)" : strand === "-" ? "− (reverse)" : "not stated";

/**
 * One transcript drawn along the gene: exons as boxes on an intron line whose chevrons point the
 * way the gene is read. Exons are all one colour because the portal does not say which parts are
 * coding, and a gene whose exons are not known is drawn as its line alone.
 */
function GeneStructure({ gene }: { gene: RegionGene }) {
  const width = 640;
  const height = 58;
  const pad = 10;
  const mid = 24;
  const span = Math.max(1, gene.end - gene.start);
  const x = (position: number): number => pad + ((Math.min(gene.end, Math.max(gene.start, position)) - gene.start) / span) * (width - 2 * pad);
  const direction = gene.strand === "-" ? -1 : 1;
  const chevrons: number[] = [];
  for (let at = pad + 22; at < width - pad - 8; at += 34) chevrons.push(at);
  const exonCount = gene.exons.length;
  const label = `${gene.name}, ${exonCount > 0 ? `${exonCount} ${exonCount === 1 ? "exon" : "exons"}` : "exons not known"}, ${gene.strand === "-" ? "reverse" : gene.strand === "+" ? "forward" : "unknown"} strand, ${formatCount(gene.start)} to ${formatCount(gene.end)}`;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Gene structure: ${label}`} className="mt-4 block h-auto w-full max-w-[640px]">
      <line x1={pad} x2={width - pad} y1={mid} y2={mid} stroke={BRAND} strokeWidth="1.5" />
      {gene.strand !== null
        ? chevrons.map((at) => (
            <path
              key={at}
              data-chevron=""
              d={`M${at - direction * 3} ${mid - 3.5}L${at + direction * 3} ${mid}L${at - direction * 3} ${mid + 3.5}`}
              fill="none"
              stroke={BRAND}
              strokeWidth="1.5"
            />
          ))
        : null}
      {gene.exons.map(([start, end], index) => (
        <rect key={`${start}-${end}-${index}`} data-exon="" x={x(start)} y={mid - 8} width={Math.max(1.5, x(end) - x(start))} height="16" rx="1" fill={BRAND} />
      ))}
      <text x={pad} y={height - 8} fontSize="11" fill="currentColor">{formatCount(gene.start)}</text>
      <text x={width - pad} y={height - 8} fontSize="11" textAnchor="end" fill="currentColor">{formatCount(gene.end)}</text>
    </svg>
  );
}

const shell = "min-w-0 rounded-[6px] border border-[#e2e4e8] bg-white px-4 py-3.5";

/**
 * The gene's model, for the gene page that has no regional plot (the plot's own gene track is
 * where it shows otherwise). It comes from the LocusZoom portal, the same source the old PheWeb
 * page drew its gene track from, because this deployment's data holds only each gene's name and
 * span. Nothing here is alarming when it is missing: a switched-off layer or a gene the portal
 * cannot serve says nothing, and an unreachable portal says so once, plainly.
 */
export function GeneModelCard({ name, outcome }: { name: string; outcome: GeneModelOutcome }) {
  if (outcome.status === "unavailable") {
    if (outcome.reason === "disabled" || outcome.reason === "invalid") return null;
    return (
      <section aria-labelledby="gene-model-heading" className={shell}>
        <h2 id="gene-model-heading" className="text-base font-bold leading-[1.3]">Gene model</h2>
        <p className="mt-1.5 text-[13px] leading-[1.55] text-muted-foreground">The {PORTAL_SOURCE_LABEL} could not be reached, so no gene model is shown for {name}.</p>
      </section>
    );
  }
  if (outcome.status === "absent") {
    return (
      <section aria-labelledby="gene-model-heading" className={shell}>
        <h2 id="gene-model-heading" className="text-base font-bold leading-[1.3]">Gene model</h2>
        <p className="mt-1.5 text-[13px] leading-[1.55] text-muted-foreground">The {PORTAL_SOURCE_LABEL} has no gene model for {name}.</p>
      </section>
    );
  }
  const displayBuild = outcome.genomeBuild ?? GENOME_BUILD;
  const { gene } = outcome;
  const facts: ReadonlyArray<Readonly<{ label: string; value: string; mono?: boolean }>> = [
    { label: "Gene type", value: geneType(gene.type) },
    { label: "Strand", value: strandText(gene.strand) },
    { label: "Ensembl gene ID", value: gene.id ?? "not stated", mono: true },
    { label: "Transcript shown", value: gene.transcriptId ?? "none; the gene's span only", mono: gene.transcriptId !== null },
    { label: "Exons", value: gene.exons.length > 0 ? String(gene.exons.length) : "not stated" },
    { label: "Span in this model", value: `${formatCount(gene.start)}-${formatCount(gene.end)} (${formatCount(gene.end - gene.start + 1)} bp)` },
  ];
  return (
    <section aria-labelledby="gene-model-heading" className={shell}>
      <h2 id="gene-model-heading" className="text-base font-bold leading-[1.3]">Gene model</h2>
      <p className="mt-[3px] text-xs leading-[1.55] text-muted-foreground">
        From the {outcome.source}, {displayBuild}. One transcript is drawn: the first the portal lists, as in the regional plot.
      </p>
      <GeneStructure gene={gene} />
      {/* Six facts: 2 x 3 on a phone, 3 x 2 from a tablet up. `auto-fit` columns made it 5 + 1 at desktop width, a lone tile under a blank row. */}
      <dl className="m-0 mt-4 grid grid-cols-2 gap-2.5 text-sm sm:grid-cols-3">
        {facts.map((fact) => (
          <div key={fact.label} className="min-w-0 rounded-[6px] border border-[#e2e4e8] bg-white px-3 py-2.5">
            <dt className="text-[11px] text-muted-foreground">{fact.label}</dt>
            <dd className={`m-0 mt-1.5 break-words font-semibold ${fact.mono ? "font-mono text-[13px]" : ""}`}>{fact.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
