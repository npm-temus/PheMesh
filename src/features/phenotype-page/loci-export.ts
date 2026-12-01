import type { GenomeBuild } from "@/lib/genomics/genome-build";
import { locusLabel, type Locus } from "@/features/phenotype-page/locus";
import { CANDIDATE_TEXT, GENOME_WIDE_TEXT } from "@/features/phenotype-page/answer";
import { assertDelimitedColumns, encodeDelimitedRecord, sanitizeDelimitedRecord, type DelimitedCell } from "@/features/visualizations-next/export/delimited";
import { announceVisualizationExport } from "@/features/visualizations-next/export/export-announcements";
import { safeFilenameSegment } from "@/features/visualizations-next/export/filename";
import { GENOME_WIDE_SIG, PEAK_PVAL_THRESHOLD, type Ancestry } from "@/lib/constants";
import type { ReleaseKind, SourceReceipt } from "@/lib/pheweb/provenance";

export type LociExportFormat = "csv" | "tsv" | "json";

export type LociExportContext = Readonly<{
  genomeBuild: GenomeBuild;
  trait: string;
  ancestry: Ancestry;
  releaseId: string;
  datasetId: string;
  snapshotId: string;
  releaseKind: ReleaseKind;
  scope: "source_rows" | "exact_eligible_rows";
  sources: readonly SourceReceipt[];
  cap: number;
  /** Candidate loci in the release, which may exceed the rows supplied (the cap). */
  total: number;
}>;

const HEADER = [
  "variant_id", "chrom", "pos", "ref", "alt", "rsids", "nearest_genes", "ancestry",
  "pval", "pval_at_floor", "beta", "se", "af", "maf", "sig_in_locus",
  "consequence", "case_af", "control_af",
] as const;

/** The encoder throws on NaN and Infinity, which would turn a download click into an error; no value is a blank cell. */
const finite = (value: number | null): number | null => (value !== null && Number.isFinite(value) ? value : null);

function rowOf(locus: Locus, ancestry: Ancestry): Record<(typeof HEADER)[number], DelimitedCell> {
  return {
    variant_id: locus.id,
    chrom: locus.chrom,
    pos: finite(locus.pos),
    ref: locus.ref,
    alt: locus.alt,
    rsids: locus.rsids.join(";"),
    nearest_genes: locus.genes.join(";"),
    ancestry,
    pval: finite(locus.p),
    pval_at_floor: locus.atFloor,
    beta: finite(locus.beta),
    se: finite(locus.se),
    af: finite(locus.af),
    maf: finite(locus.maf),
    sig_in_locus: finite(locus.sig),
    consequence: locus.consequence ?? null,
    case_af: finite(locus.caseAf ?? null),
    control_af: finite(locus.controlAf ?? null),
  };
}

function lociExportMeta(loci: readonly Locus[], context: LociExportContext) {
  const traitPart = safeFilenameSegment(context.trait, "trait", 96);
  const ancestryPart = safeFilenameSegment(context.ancestry, "stratum", 48);
  const stem = `${traitPart}-${ancestryPart}-candidate-loci`;
  const provenance = {
    dataset_id: context.datasetId,
    release_id: context.releaseId,
    release_kind: context.releaseKind,
    snapshot_id: context.snapshotId,
    genome_build: context.genomeBuild,
    trait: context.trait,
    export_scope: context.scope,
    completeness: loci.length < context.total ? "capped" : "complete_supplied_list",
    total_candidate_loci: context.total,
    rows_supplied: loci.length,
    genome_wide_threshold: GENOME_WIDE_SIG,
    candidate_threshold: PEAK_PVAL_THRESHOLD,
  };
  const manifest = {
    schema_version: "candidate-loci-export-v2",
    ...provenance,
    sources: context.sources,
    cap: context.cap,
    ancestry: context.ancestry,
    thresholds: { genome_wide: GENOME_WIDE_SIG, candidate: PEAK_PVAL_THRESHOLD },
  };
  return { stem, provenance, manifest };
}

/** Separate provenance manifest for delimited loci exports, matching the embedded JSON metadata. */
export function buildLociProvenanceExport(
  loci: readonly Locus[],
  context: LociExportContext,
): { filename: string; mime: string; text: string } {
  const { stem, manifest } = lociExportMeta(loci, context);
  return {
    filename: `${stem}.metadata.json`,
    mime: "application/json",
    text: JSON.stringify(manifest, null, 2),
  };
}

export type SaveableFile = Readonly<
  | { filename: string; mime: string; text: string; chunks?: readonly Uint8Array[] }
  | { filename: string; mime: string; text?: string; chunks: readonly Uint8Array[] }
>;

/**
 * The candidate-loci file for download. Always the complete list the page holds,
 * in the release's own order, whatever the search box and sort say: the file is
 * the data, and a reader who searched for one gene has not asked for a file with
 * one row. JSON also records the release and thresholds so the file is citable
 * on its own; the delimited forms carry provenance columns and a JSON manifest.
 *
 * The delimited forms are written by the same encoder as the site's other
 * exports, not a local one: a gene or allele that starts with = + - @ would
 * otherwise run as a formula when the file is opened in a spreadsheet, and a
 * negative beta must stay a number rather than be quoted as if it were text.
 * That encoder ends every line with CRLF, the last one included.
 */
export function buildLociExport(
  format: LociExportFormat,
  loci: readonly Locus[],
  context: LociExportContext,
): {
  filename: string;
  mime: string;
  text: string;
  chunks?: readonly Uint8Array[];
  metadataFile?: { filename: string; mime: string; text: string };
} {
  const { stem, provenance, manifest } = lociExportMeta(loci, context);
  if (format === "json") {
    const body = {
      ...manifest,
      release: context.releaseId,
      note: `Candidate loci reach p <= ${CANDIDATE_TEXT}; genome-wide loci reach p <= ${GENOME_WIDE_TEXT}. A pval of 0 (or subnormal below 2.225e-308) indicates p-value underflow (< 1e-308), marked by pval_at_floor.`,
      rows: loci.map((locus) => {
        const row = rowOf(locus, context.ancestry);
        return { label: locusLabel(locus), ...Object.fromEntries(HEADER.map((key) => [key, row[key]])) };
      }),
    };
    return { filename: `${stem}.json`, mime: "application/json", text: JSON.stringify(body, null, 1) };
  }
  const delimiter = format === "csv" ? "," : "\t";
  assertDelimitedColumns(HEADER);
  const sanitizedProvenance = sanitizeDelimitedRecord(provenance);
  const columns = [...HEADER, ...Object.keys(provenance)];
  const records: Uint8Array[] = new Array(loci.length + 1);
  records[0] = encodeDelimitedRecord(columns, null, delimiter);
  for (let index = 0; index < loci.length; index += 1) {
    records[index + 1] = encodeDelimitedRecord(
      columns,
      sanitizeDelimitedRecord(rowOf(loci[index], context.ancestry)),
      delimiter,
      sanitizedProvenance,
    );
  }
  let decodedText: string | undefined;
  return {
    filename: `${stem}.${format}`,
    mime: format === "csv" ? "text/csv" : "text/tab-separated-values",
    chunks: records,
    get text() {
      if (decodedText === undefined) {
        // ignoreBOM keeps a leading U+FEFF in a cell instead of silently dropping it.
        const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
        decodedText = records.map((record) => decoder.decode(record)).join("");
      }
      return decodedText;
    },
    metadataFile: buildLociProvenanceExport(loci, context),
  };
}

/** Hands a file to the browser's download and announces completion to assistive technology. Browser-only. */
export function saveFile(file: SaveableFile): void {
  const parts: BlobPart[] = file.chunks ? (file.chunks as unknown as BlobPart[]) : [file.text ?? ""];
  const url = URL.createObjectURL(new Blob(parts, { type: `${file.mime};charset=utf-8` }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = file.filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  announceVisualizationExport(`Export complete: ${file.filename.trim() || "file"}.`, document);
}
