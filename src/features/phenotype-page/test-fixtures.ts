import { qOf, type Locus } from "@/features/phenotype-page/locus";
import type { Stratum } from "@/features/phenotype-page/strata";
import { SAMPLE_ANCESTRIES } from "@/lib/ancestry-fixtures";

/** A locus with sensible defaults; override only what a test is about. */
export function locus(overrides: Partial<Locus> & Pick<Locus, "id" | "p">): Locus {
  const [chrom = "1", pos = "100", ref = "A", alt = "C"] = overrides.id.split(":");
  return {
    chrom,
    pos: Number(pos),
    ref,
    alt,
    rsids: [],
    genes: [],
    q: qOf(overrides.p),
    atFloor: overrides.p <= 0,
    beta: 0.1,
    se: 0.01,
    af: 0.2,
    maf: 0.2,
    sig: 1,
    isLocus: true,
    ...overrides,
  };
}

export const LOCI: readonly Locus[] = [
  locus({ id: "5:154176115:A:T", p: 1.09e-19, genes: ["POC5"], rsids: ["rs1"], maf: 0.019, af: 0.981, beta: -0.1377, se: 0.0147, sig: 2 }),
  locus({ id: "16:52927104:C:G", p: 5.22e-16, genes: ["ADIPOQ"], rsids: ["rs2"], maf: 0.421, af: 0.421 }),
  locus({ id: "11:117649835:A:G", p: 5e-9, genes: ["APOA5", "ZPR1"], maf: 0.162, af: 0.162 }),
  locus({ id: "19:41046952:A:AC", p: 4e-7, genes: ["POMC"], maf: null, af: null, beta: null, se: null }),
];

export function strata(overrides: Partial<Record<string, Partial<Stratum>>> = {}): Stratum[] {
  return SAMPLE_ANCESTRIES.map(({ id: ancestry, label, color, pooled }): Stratum => ({
    ancestry,
    label,
    color,
    pooled,
    status: "ok",
    tested: 1_000_000,
    genomeWide: 3,
    candidate: LOCI.length,
    lambda: 1,
    lead: LOCI[0],
    ...overrides[ancestry],
  }));
}
