import { type Ancestry } from "@/lib/constants";
import { SAMPLE_ANCESTRY_IDS as ANCESTRIES } from "@/lib/ancestry-fixtures";
import type { PhewasStat, PhewasTraitRow, PhewasVariantInfo } from "@/lib/pheweb/phewas";

export const phewasTestVariant: PhewasVariantInfo = {
  variant_id: "11:5226943:C:T", chrom: "11", pos: 5226943, ref: "C", alt: "T",
  gene_name: null, consequence: null, rsids: [],
};

export function phewasTestRows(count = 1_000): PhewasTraitRow[] {
  return Array.from({ length: count }, (_, index) => ({
    trait: `trait-${index.toString().padStart(4, "0")}`,
    trait_label: `Phenotype ${index.toString().padStart(4, "0")}`,
    category: index < count * 0.8 ? "Anthropometry" : "Clinical Chemistry",
    gene_name: null, consequence: null, num_ancestries_tested: 4,
    stats: Object.fromEntries(ANCESTRIES.map((ancestry) => [ancestry, {
      pval: index === 600 ? 1e-12 : 0.4,
      beta: index % 2 ? -0.03 : 0.05,
      se: 0.01, af: null, maf: null, num_samples: null,
    }])) as Record<Ancestry, PhewasStat>,
  }));
}
