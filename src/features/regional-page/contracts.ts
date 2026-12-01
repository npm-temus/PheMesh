import { P_VALUE_FLOOR, type ProvenanceMetadata } from "@/features/visualizations-next/contracts";
import type { RegionWindow } from "@/features/visualizations-next/region/contracts";
import { GENOME_WIDE_Q, type Ancestry } from "@/lib/constants";
import type { GenomeBuild } from "@/lib/genomics/genome-build";

export type { RegionWindow };

/**
 * One association row on the wire, and in the plot.
 *
 * A tuple, not an object: a 500 kb window can carry thousands of them and the
 * keys would be most of the payload. The chromosome is the window's, and the
 * variant id is derived (`variantIdOf`), so neither is repeated per row.
 */
export type RegionRow = readonly [
  pos: number,
  ref: string,
  alt: string,
  pval: number,
  beta: number | null,
  se: number | null,
  af: number | null,
  /** PheWeb's nearest gene, first only. */
  gene: string | null,
  rsid: string | null,
];

export const ROW_POS = 0;
export const ROW_REF = 1;
export const ROW_ALT = 2;
export const ROW_P = 3;
export const ROW_BETA = 4;
export const ROW_SE = 5;
export const ROW_AF = 6;
export const ROW_GENE = 7;
export const ROW_RSID = 8;

/** `chrom:pos:ref:alt`, the id every page of this app uses for a variant. */
export function variantIdOf(chrom: string, row: RegionRow): string {
  return `${chrom}:${row[ROW_POS]}:${row[ROW_REF]}:${row[ROW_ALT]}`;
}

/** The within-window key of a variant; the chromosome is the window's. */
export function rowKey(pos: number, ref: string, alt: string): string {
  return `${pos}:${ref}:${alt}`;
}

/** The within-window key of a row. */
export function keyOfRow(row: RegionRow): string {
  return rowKey(row[ROW_POS], row[ROW_REF], row[ROW_ALT]);
}

/* ------------------------------------------------------------------ LD */

/**
 * The 1000 Genomes super-populations the LocusZoom LD server offers, in the order
 * the old PheWeb page's population menu listed them, with ALL its default as it
 * is here. LD is population-specific, so the entry to choose is the one that fits the
 * cohort (for the sample release, which is South Asian, that is SAS); the plot always
 * says which population its colours come from.
 */
export const LD_POPULATIONS = ["ALL", "AFR", "AMR", "EAS", "EUR", "SAS"] as const;
export type LdPopulation = (typeof LD_POPULATIONS)[number];
export const DEFAULT_LD_POPULATION: LdPopulation = "ALL";

export const LD_POPULATION_LABEL: Record<LdPopulation, string> = {
  SAS: "South Asian (SAS)",
  ALL: "All populations (ALL)",
  EAS: "East Asian (EAS)",
  EUR: "European (EUR)",
  AFR: "African (AFR)",
  AMR: "Admixed American (AMR)",
};

export function isLdPopulation(value: string): value is LdPopulation {
  return (LD_POPULATIONS as readonly string[]).includes(value);
}

/** Matched r² for the rows of one window: `[pos, ref, alt, r2]`. */
export type LdEntry = readonly [pos: number, ref: string, alt: string, r2: number];

export type LdFailure = "disabled" | "ref_not_in_panel" | "ref_not_in_window" | "service_unavailable";

export type RegionLdResponse =
  | Readonly<{
      status: "ready";
      /** The reference variant, `chrom:pos:ref:alt`. */
      ref: string;
      pop: LdPopulation;
      /** The reference panel the r² came from. */
      panel: string;
      genomeBuild?: GenomeBuild;
      source?: string;
      entries: readonly LdEntry[];
      /** Rows of the window that found an r² / rows in the window. */
      matched: number;
      total: number;
    }>
  | Readonly<{ status: "unavailable"; ref: string; pop: LdPopulation; reason: LdFailure }>;

/* ------------------------------------------------------------- association */

export type RegionRowsResponse = Readonly<{
  status: "ready" | "empty";
  trait: string;
  ancestry: Ancestry;
  window: RegionWindow;
  count: number;
  rows: readonly RegionRow[];
  /** Distinct non-empty source association test labels supplied by rows in this window (e.g. ADD, ADD-CONDTL). */
  sourceTests?: readonly string[];
  releaseId: string;
  snapshotId?: string;
  releaseKind?: ProvenanceMetadata["releaseKind"];
  sources?: ProvenanceMetadata["sources"];
}>;

/* ------------------------------------------------------------------ context */

export type RegionGene = Readonly<{
  id: string | null;
  name: string;
  /** GENCODE biotype (`protein_coding`, `lncRNA`, ...); null when only the span is known. */
  type: string | null;
  start: number;
  end: number;
  /** Null when only the span is known (the local gene list has no strand). */
  strand: "+" | "-" | null;
  /** The first transcript's exons, as LocusZoom draws them; empty when only the span is known. */
  exons: ReadonlyArray<readonly [start: number, end: number]>;
  transcriptId: string | null;
  /**
   * This app has a gene page for it. The portal's gene models are GENCODE and the
   * local gene list is not the same list, so a name on the track can have no page
   * to open; the plot offers the link only where there is one.
   */
  linked: boolean;
}>;

/** Parallel arrays, positions ascending: what the recombination curve is drawn from. */
export type RecombSeries = Readonly<{ pos: readonly number[]; rate: readonly number[] }>;

/** The best GWAS Catalog claim at one position. */
export type CatalogEntry = Readonly<{
  pos: number;
  rsid: string | null;
  trait: string;
  /** -log10(p) of that claim. */
  logP: number;
  /** How many catalog entries sit at the position. */
  count: number;
}>;

export type AnnotationFailure = "disabled" | "timeout" | "network" | "http" | "invalid";

/**
 * One layer of context and where it came from.
 *
 * `fallback` is a real answer with less in it: the gene track drawn from the
 * local gene list (names and spans, no exons or strand) when the portal's gene
 * models cannot be reached. It is its own state so the plot can say so, rather
 * than drawing a coarser track under the same label.
 */
export type Annotation<T> =
  | Readonly<{ status: "ok"; source: string; genomeBuild?: "GRCh37" | "GRCh38"; resourceVersion?: string | null; value: T }>
  | Readonly<{ status: "fallback"; source: string; note: string; value: T }>
  | Readonly<{ status: "unavailable"; reason: AnnotationFailure }>;

/**
 * One gene's model from the portal, for a page that has no plot to carry it (a gene no
 * phenotype is associated with). `absent` is an answer -- the portal has no gene of that
 * name -- and `unavailable` is not one.
 */
export type GeneModelOutcome =
  | Readonly<{ status: "ok"; gene: RegionGene; source: string; genomeBuild?: GenomeBuild }>
  | Readonly<{ status: "absent" }>
  | Readonly<{ status: "unavailable"; reason: AnnotationFailure }>;

export type RegionContext = Readonly<{
  /** What the annotations cover, which is wider than the view so a pan does not refetch. */
  window: RegionWindow;
  genes: Annotation<readonly RegionGene[]>;
  recomb: Annotation<RecombSeries>;
  catalog: Annotation<readonly CatalogEntry[]>;
}>;

/** `-log10(0.05 / 1e6)`, the threshold LocusZoom draws; it is the app's genome-wide 5e-8. */
export const GENOME_WIDE_LOGP = GENOME_WIDE_Q;
/** A p of zero is plotted here, as everywhere else in the app. */
export const P_FLOOR_Q = P_VALUE_FLOOR.negLog10;
