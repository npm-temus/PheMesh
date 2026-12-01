import type { CapabilityIssue } from "@/features/visualizations-next/contracts";
import type { Ancestry } from "@/lib/constants";

export type GeneLocusState = Readonly<{
  trait: string | null;
  ancestry: Ancestry | null;
  focus: string | null;
}>;

/** Coordinates from the catalog are useful context, but are not a gene model. */
export type CoarseGeneAnnotation = Readonly<{
  gene_name: string;
  gene_id: string | null;
  chrom: string;
  start_pos: number;
  end_pos: number;
}>;

export type GeneLocusAssociationRow = Readonly<{
  trait: string;
  trait_label: string | null;
  ancestry: Ancestry;
  best_pval: number;
  /* NULLABLE now. `best_phenos_for_each_gene` names no variant; a lead is
     joined from top_hits only where that gene has one, which is 1,014 of
     19,405 genes. Consumers degrade instead of throwing -- `canonicalRowVariant`
     used to throw on a missing id, which killed the whole table rather than one
     column. */
  best_variant_id: string | null;
  beta: number | null;
  se: number | null;
  af: number | null;
  /* Always null: the drop carries no VEP annotation. Retained in the shape so
     the table renders it as explicitly absent. */
  consequence: string | null;
}>;

export type GeneLocusAssociationSourceState =
  | Readonly<{ status: "ready"; rows: readonly GeneLocusAssociationRow[] }>
  | Readonly<{ status: "empty" }>
  | Readonly<{
      status: "issue";
      issue: CapabilityIssue;
      exactRowLimit: number | null;
    }>;
