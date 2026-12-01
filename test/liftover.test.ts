import { describe, expect, it } from "vitest";
import {
  liftoverVariant,
  liftoverVariantWithIndices,
  parseChainIndex,
} from "../src/lib/genomics/liftover";

describe("GRCh38 <-> GRCh37 reciprocal UCSC chain liftover", () => {
  it("lifts canonical human GWAS loci reciprocally between GRCh38 and GRCh37", () => {
    const pairs = [
      {
        label: "rs7903146 (TCF7L2)",
        grch38: { chrom: "10", pos: 112998590, ref: "C", alt: "T" },
        grch37: { chrom: "10", pos: 114758349, ref: "C", alt: "T" },
      },
      {
        label: "rs671 (ALDH2)",
        grch38: { chrom: "12", pos: 111803962, ref: "G", alt: "A" },
        grch37: { chrom: "12", pos: 112241766, ref: "G", alt: "A" },
      },
      {
        label: "rs429358 (APOE)",
        grch38: { chrom: "19", pos: 44908684, ref: "T", alt: "C" },
        grch37: { chrom: "19", pos: 45411941, ref: "T", alt: "C" },
      },
      {
        label: "rs738409 (PNPLA3)",
        grch38: { chrom: "22", pos: 43928847, ref: "C", alt: "G" },
        grch37: { chrom: "22", pos: 44324727, ref: "C", alt: "G" },
      },
    ] as const;

    for (const pair of pairs) {
      const to37 = liftoverVariant(pair.grch38, "GRCh38", "GRCh37");
      expect(to37, `${pair.label} GRCh38->GRCh37`).toEqual({
        ok: true,
        fromBuild: "GRCh38",
        toBuild: "GRCh37",
        sourceVariant: pair.grch38,
        liftedVariant: pair.grch37,
        strand: "+",
        chain: "hg38ToHg19.primary",
      });

      const to38 = liftoverVariant(pair.grch37, "GRCh37", "GRCh38");
      expect(to38, `${pair.label} GRCh37->GRCh38`).toEqual({
        ok: true,
        fromBuild: "GRCh37",
        toBuild: "GRCh38",
        sourceVariant: pair.grch37,
        liftedVariant: pair.grch38,
        strand: "+",
        chain: "hg19ToHg38.primary",
      });
    }
  });

  it("fails closed on unmapped telomeric coordinates and same-build requests", () => {
    expect(liftoverVariant({ chrom: "1", pos: 1, ref: "A", alt: "G" }, "GRCh38", "GRCh37")).toMatchObject({
      ok: false,
      reason: "unmapped",
    });
    expect(liftoverVariant({ chrom: "10", pos: 112998590, ref: "C", alt: "T" }, "GRCh38", "GRCh38")).toEqual({
      ok: false,
      fromBuild: "GRCh38",
      toBuild: "GRCh38",
      reason: "same_build",
    });
  });

  it("handles minus-strand SNV complementation and fails closed on minus-strand indels, alignment gaps, and non-reciprocal mappings", () => {
    // 100-bp inverted block: target chr1:[100,200) + -> query chr1:[300,400) - on qSize=1000
    // Target pos 101 (start0=100) maps to query forward [1000-301, 1000-300) = [699, 700) -> 1-based pos 700.
    // Reverse chain maps chr1:[699,700) + -> chr1:[100,101) via - strand:
    // on reverse chain, t=[600,700) + -> q=[800,900) - on qSize=1000:
    // tStart0=699 -> offset=99 -> qFwdEnd0=1000-(800+99)=101 -> qFwdStart0=100.
    const fwdMinus = parseChainIndex(
      "chain 5000 chr1 1000 + 100 200 chr1 1000 - 300 400 1\n100\n\n",
    );
    const revMinus = parseChainIndex(
      "chain 5000 chr1 1000 + 600 700 chr1 1000 - 800 900 1\n100\n\n",
    );
    const snvMinus = liftoverVariantWithIndices(
      { chrom: "1", pos: 101, ref: "C", alt: "T" },
      "GRCh38",
      "GRCh37",
      fwdMinus,
      revMinus,
      "hg38ToHg19.primary",
    );
    expect(snvMinus).toEqual({
      ok: true,
      fromBuild: "GRCh38",
      toBuild: "GRCh37",
      sourceVariant: { chrom: "1", pos: 101, ref: "C", alt: "T" },
      liftedVariant: { chrom: "1", pos: 700, ref: "G", alt: "A" },
      strand: "-",
      chain: "hg38ToHg19.primary",
    });

    // Indel on minus strand must fail closed (VCF left-alignment anchor shifts).
    const indelMinus = liftoverVariantWithIndices(
      { chrom: "1", pos: 101, ref: "CA", alt: "C" },
      "GRCh38",
      "GRCh37",
      fwdMinus,
      revMinus,
      "hg38ToHg19.primary",
    );
    expect(indelMinus).toMatchObject({ ok: false, reason: "minus_strand_indel_unsupported" });

    // Non-reciprocal mapping (reverse chain maps elsewhere) must fail closed.
    const badRev = parseChainIndex(
      "chain 5000 chr1 1000 + 600 700 chr1 1000 - 700 800 1\n100\n\n",
    );
    expect(
      liftoverVariantWithIndices(
        { chrom: "1", pos: 101, ref: "C", alt: "T" },
        "GRCh38",
        "GRCh37",
        fwdMinus,
        badRev,
        "hg38ToHg19.primary",
      ),
    ).toMatchObject({ ok: false, reason: "non_reciprocal" });

    // Indel spanning a chain block gap must fail closed.
    const gappedFwd = parseChainIndex(
      "chain 5000 chr1 1000 + 100 112 chr1 1000 + 200 212 1\n5\t2\t2\n5\n\n",
    );
    const gappedRev = parseChainIndex(
      "chain 5000 chr1 1000 + 200 212 chr1 1000 + 100 112 1\n5\t2\t2\n5\n\n",
    );
    expect(
      liftoverVariantWithIndices(
        { chrom: "1", pos: 105, ref: "ACG", alt: "A" },
        "GRCh38",
        "GRCh37",
        gappedFwd,
        gappedRev,
        "hg38ToHg19.primary",
      ),
    ).toMatchObject({ ok: false, reason: "unmapped" });
  });
});
