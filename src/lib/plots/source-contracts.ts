import type { PublicBin } from "@/lib/pheweb/public-model";
import type { AfFilterPresetId, AfBand } from "@/lib/association-filters/presets";
import type { VariantClass } from "@/lib/association-filters/variant-class";
import type { ConsequenceCategory } from "@/lib/consequences";
export type ManhattanSourcePoint = {
  sourceTest?: string | null;
  numSamples?: number | null;
  /** Record identity is association-level on v2 and locus-level on v1. */
  recordId: string;
  associationId: string | null;
  chrom: string;
  pos: number;
  ref: string;
  alt: string;
  variantId: string;
  rsids: readonly string[];
  pval: number;
  q: number;
  geneName: string | null;
  /** Every one of PheWeb's nearest genes by position, in the source's order; `geneName` is the first. Empty when it names none. */
  nearestGenes: readonly string[];
  consequence: string | null;
  isPeak: boolean;
  significantInPeak: number | null;
  /** The source row's own estimate, or null when it supplied none: never a zero standing in for "not reported". */
  beta: number | null;
  se: number | null;
  af: number | null;
  maf: number | null;
};
export type ManhattanSourceDensityBin = {
  chrom: string;
  start: number;
  end: number;
  qMin: number;
  qMax: number;
  count: number;
};
export type ManhattanSourceDto = {
  /* One artifact generation exists, so there is one record unit. Kept as a named
   field rather than inlined: it is rendered in provenance and export metadata,
   and a future generation would change it. */
  recordUnit: "association_records";
  releaseId: string;
  genomeBuild: string;
  cohort?: string;
  /** Public summaries carry ranges without density counts. */
  summaryBins?: readonly PublicBin[];
  trait: string;
  ancestry: string;
  chromosomes: readonly {
    name: string;
    length: number;
  }[];
  parameters: {
    peakAlgorithmVersion: string;
    positionBinBp: number;
    qBuckets: readonly {
      min: number;
      max: number;
      width: number;
      includeMax: boolean;
    }[];
  };
  counts: {
    testedVariants: number;
    binnedVariants: number;
    displayedPeaks: number;
    displayedUnbinned: number;
    representatives: number;
    secondaryRepresentatives: number;
    genomeWideRepresentatives: number;
  };
  peaks: readonly ManhattanSourcePoint[];
  unbinned: readonly ManhattanSourcePoint[];
  densityBins: readonly ManhattanSourceDensityBin[];
};
export type QqSourcePoint = {
  associationId: string | null;
  rank: number;
  pval: number;
  expectedQ: number;
  observedQ: number;
  lowerQ: number;
  upperQ: number;
};
export type QqSourceStratum = {
  min: number;
  max: number;
  includeMax: boolean;
  count: number;
  points: readonly QqSourcePoint[];
};
export type QqSourceDto = {
  /* One artifact generation exists, so there is one record unit. Kept as a named
   field rather than inlined: it is rendered in provenance and export metadata,
   and a future generation would change it. */
  recordUnit: "association_records";
  releaseId: string;
  genomeBuild: string;
  trait: string;
  ancestry: string;
  confidence: number;
  algorithmVersion: string;
  counts: {
    testedVariants: number;
    autosomalVariants: number;
  };
  lambda: {
    computed: number | null;
    reported: number | null;
    medianAutosomalPValue: number | null;
  };
  overall: {
    count: number;
    points: readonly QqSourcePoint[];
  };
  strata: readonly QqSourceStratum[];
};
export type FilteredCounts = {
  sourceVariants: number;
  eligibleVariants: number;
  excludedVariants: number;
  eligibleDistinctLoci: number;
  snvVariants: number;
  indelVariants: number;
  otherVariants: number;
  sourceNullAfVariants: number;
  eligibleNullAfVariants: number;
};
export type FilteredSelection = {
  frequencyBasis: "source_af";
  /** Counts refer to individually reported summary points, not all tested variants. */
  publicSummary?: boolean;
  preset: AfFilterPresetId;
  variantClass: VariantClass;
  consequenceCategory: ConsequenceCategory;
  consequenceAvailable: boolean;
  afBand: {
    id: AfBand;
    min: number | null;
    max: number | null;
    includeMax: boolean | null;
  };
  nullAfPolicy: "included" | "excluded";
  counts: FilteredCounts;
};
export type FilteredManhattanSourceDto = {
  manhattan: ManhattanSourceDto;
  filter: FilteredSelection;
  algorithmVersion: string;
};
