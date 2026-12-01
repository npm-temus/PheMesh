import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/variants/coloc/route";
import { parseColocSearchParams } from "@/features/global-coloc/contracts";
import { runGlobalColoc } from "@/features/global-coloc/server";
import { recordSourceReceipt } from "@/lib/pheweb/provenance";
import type { PublicAssociation } from "@/lib/pheweb/public-model";
import { mlogpFromZ } from "@/lib/genomics/normal-math";

function makeAssocRow(patch: Partial<PublicAssociation> & { chrom: string; pos: number; ref: string; alt: string; beta: number; se: number }): PublicAssociation {
  const z = Math.abs(patch.beta / patch.se);
  const mlogp = patch.mlogp ?? mlogpFromZ(z);
  const pval = patch.pval !== undefined ? patch.pval : mlogp >= 323 ? 0 : Math.pow(10, -mlogp);
  return {
    phenocode: null,
    label: null,
    category: null,
    rsids: null,
    genes: null,
    pval,
    mlogp,
    consequence: null,
    numSignificantInPeak: null,
    lambdaHundred: null,
    oddsRatio: null,
    af: 0.25,
    maf: 0.25,
    samples: null,
    cases: null,
    controls: null,
    peaks: null,
    peak: false,
    ...patch,
  };
}

function padBackgroundSnps(
  baseRows: readonly PublicAssociation[],
  startPos: number,
  extraCount = 50,
): PublicAssociation[] {
  const out = [...baseRows];
  for (let i = 0; i < extraCount; i += 1) {
    out.push(
      makeAssocRow({
        chrom: "10",
        pos: startPos + i * 20,
        ref: "A",
        alt: "G",
        beta: 0.005 * ((i % 3) - 1),
        se: 0.04,
        af: 0.2,
      }),
    );
  }
  return out;
}

describe("federated 500 kb cross-build coloc.abf server & API route", () => {
  it("validates query parameters strictly and rejects invalid requests with HTTP 400 / 404 and no-store headers", async () => {
    expect(parseColocSearchParams(new URLSearchParams("")).ok).toBe(false);
    expect(
      parseColocSearchParams(
        new URLSearchParams("dataset1=finngen-r13&trait1=E4_DM2&dataset2=bbj&trait2=T2D&chrom=10&pos=112998590&windowKb=800"),
      ).ok,
    ).toBe(false);

    const badReq = new NextRequest("http://localhost:3000/api/variants/coloc?dataset1=finngen-r13");
    const badRes = await GET(badReq);
    expect(badRes.status).toBe(400);
    expect(badRes.headers.get("cache-control")).toBe("private, no-store");

    const unknownReq = new NextRequest(
      "http://localhost:3000/api/variants/coloc?dataset1=nonexistent&trait1=T2D&dataset2=bbj&trait2=T2D&chrom=10&pos=112998590",
    );
    const unknownRes = await GET(unknownReq);
    expect(unknownRes.status).toBe(404);
    expect(unknownRes.headers.get("cache-control")).toBe("private, no-store");
  });

  it("executes live cross-build GRCh38 (FinnGen R13) <-> GRCh37 (BBJ) coloc with bundled UCSC liftover, provenance receipts, and LD multi-signal checks", async () => {
    // TCF7L2 rs7903146: GRCh38 10:112998590 <-> GRCh37 10:114758349 (+1,759,759 bp offset on this block).
    const offset = 114_758_349 - 112_998_590;
    const grch38Positions = [112_998_590, 112_998_690, 112_998_790, 112_998_890, 112_999_590];

    const finngenRows = padBackgroundSnps(
      [
        makeAssocRow({ chrom: "10", pos: grch38Positions[0], ref: "C", alt: "T", beta: 0.28, se: 0.04, af: 0.22, rsids: "rs7903146" }),
        makeAssocRow({ chrom: "10", pos: grch38Positions[1], ref: "G", alt: "A", beta: 0.278, se: 0.04, af: 0.22 }),
        makeAssocRow({ chrom: "10", pos: grch38Positions[2], ref: "C", alt: "T", beta: 0.276, se: 0.04, af: 0.22 }),
        makeAssocRow({ chrom: "10", pos: grch38Positions[3], ref: "A", alt: "G", beta: 0.02, se: 0.04, af: 0.20 }),
        makeAssocRow({ chrom: "10", pos: grch38Positions[4], ref: "G", alt: "C", beta: 0.01, se: 0.04, af: 0.15 }),
      ],
      113_000_000,
    );
    const bbjRows = padBackgroundSnps(
      [
        // Swapped REF/ALT at rs7903146 on GRCh37 + distinct EAS LD block (112998890 tags lead in EAS, not 112998690/790).
        makeAssocRow({ chrom: "10", pos: grch38Positions[0] + offset, ref: "T", alt: "C", beta: -0.28, se: 0.04, af: 0.96, rsids: "rs7903146" }),
        makeAssocRow({ chrom: "10", pos: grch38Positions[1] + offset, ref: "G", alt: "A", beta: 0.02, se: 0.04, af: 0.04 }),
        makeAssocRow({ chrom: "10", pos: grch38Positions[2] + offset, ref: "C", alt: "T", beta: 0.01, se: 0.04, af: 0.04 }),
        makeAssocRow({ chrom: "10", pos: grch38Positions[3] + offset, ref: "A", alt: "G", beta: 0.278, se: 0.04, af: 0.04 }),
        makeAssocRow({ chrom: "10", pos: grch38Positions[4] + offset, ref: "G", alt: "C", beta: 0.01, se: 0.04, af: 0.08 }),
      ],
      113_000_000 + offset,
    );

    const publicPhenotypesMock = vi.fn(async (dataset) => {
      recordSourceReceipt({
        sourceId: `${dataset.id}:phenos`,
        contentDigest: `digest-${dataset.id}-phenos`,
        retrievedAt: "2026-11-29T12:00:00.000Z",
        identityKind: "content",
      });
      if (dataset.id === "finngen-r13") {
        return [
          makeAssocRow({
            chrom: "10",
            pos: 1,
            ref: "A",
            alt: "C",
            beta: 0,
            se: 1,
            phenocode: "E4_DM2",
            label: "Type 2 diabetes",
            category: "Endocrine",
            cases: 72_000,
            controls: 428_000,
            samples: 500_000,
          }),
        ];
      }
      return [
        makeAssocRow({
          chrom: "10",
          pos: 1,
          ref: "A",
          alt: "C",
          beta: 0,
          se: 1,
          phenocode: "T2D",
          label: "Type 2 diabetes",
          category: "ICD10 E",
          cases: 45_383,
          controls: 132_032,
          samples: 177_415,
        }),
      ];
    });

    const publicRegionMock = vi.fn(async (dataset) => {
      recordSourceReceipt({
        sourceId: `${dataset.id}:region`,
        contentDigest: `digest-${dataset.id}-region`,
        retrievedAt: "2026-11-29T12:00:00.000Z",
        identityKind: "content",
      });
      return dataset.id === "finngen-r13" ? finngenRows : bbjRows;
    });

    const portalLdMock = vi.fn(async () => ({
      status: "empty" as const,
    }));

    const parsed = parseColocSearchParams(
      new URLSearchParams(
        "dataset1=finngen-r13&trait1=E4_DM2&dataset2=bbj&trait2=T2D&chrom=10&pos=112998590&build=GRCh38",
      ),
    );
    if (!parsed.ok) throw new Error(parsed.message);

    const res = await runGlobalColoc(parsed.query, {
      deps: {
        publicPhenotypes: publicPhenotypesMock,
        publicRegion: publicRegionMock,
        portalLd: portalLdMock,
      },
    });

    expect(res.status).toBe("ok");
    expect(res.targetBuild).toBe("GRCh38");
    expect(res.overlaps).toEqual([]);
    expect(res.cohort1.liftover).toBeNull();
    expect(res.cohort2.liftover).toMatchObject({
      fromBuild: "GRCh37",
      toBuild: "GRCh38",
      centerLiftedPos: 114_758_349,
      attemptedSnps: 55,
      liftedSnps: 55,
      unmappedSnps: 0,
    });
    expect(res.coloc!.verdict).toBe("colocalized_h4");
    expect(res.coloc!.posteriors!.ppH4).toBeGreaterThan(0.95);
    expect(res.coloc!.jointCsSize).toBe(1);
    expect(res.coloc!.jointCs[0].pos).toBe(112_998_590);
    expect(res.coloc!.csNarrowingFactor.vsMinSingleCs).toBeGreaterThanOrEqual(2);
    expect(res.sources.length).toBeGreaterThanOrEqual(4);
    expect(res.snapshotId).toMatch(/^coloc-v1-[0-9a-f]{16}$/);
  });

  it("fails closed on default HLA exclusion and ineligible trait models (KoGES SPACox survival)", async () => {
    const hlaParsed = parseColocSearchParams(
      new URLSearchParams("dataset1=finngen-r13&trait1=E4_DM2&dataset2=tpmi&trait2=250.2&chrom=6&pos=31200000"),
    );
    if (!hlaParsed.ok) throw new Error(hlaParsed.message);

    const hlaRes = await runGlobalColoc(hlaParsed.query);
    expect(hlaRes.status).toBe("blocked");
    expect(hlaRes.coloc?.blockCode).toBe("HLA_EXCLUDED_BY_DEFAULT");

    // KoGES SPACox survival trait fails closed as ineligible before running coloc.abf.
    const spacoxParsed = parseColocSearchParams(
      new URLSearchParams("dataset1=finngen-r13&trait1=E4_DM2&dataset2=koges&trait2=SPACox_DM&chrom=10&pos=112998590&includeLd=false"),
    );
    if (!spacoxParsed.ok) throw new Error(spacoxParsed.message);

    const ineligRes = await runGlobalColoc(spacoxParsed.query, {
      deps: {
        publicPhenotypes: vi.fn(async (dataset) => [
          makeAssocRow({
            chrom: "10",
            pos: 1,
            ref: "A",
            alt: "C",
            beta: 0,
            se: 1,
            phenocode: dataset.id === "finngen-r13" ? "E4_DM2" : "SPACox_DM",
            label: dataset.id === "finngen-r13" ? "Type 2 diabetes" : "Diabetes (SPACox)",
            category: dataset.id === "finngen-r13" ? "Endocrine" : "Survival Analysis",
            cases: 5083,
            controls: 67_127,
            samples: 72_210,
          }),
        ]),
        publicRegion: vi.fn(async () => [
          makeAssocRow({ chrom: "10", pos: 112_998_590, ref: "C", alt: "T", beta: 0.3, se: 0.02 }),
        ]),
        portalLd: vi.fn(async () => ({ status: "empty" as const })),
      },
    });
    expect(ineligRes.status).toBe("ineligible");
    expect(ineligRes.coloc).toBeNull();
    expect(ineligRes.cohort2.eligibility).toMatchObject({
      eligible: false,
      code: "SURVIVAL_MODEL_EXCLUDED",
    });
  });

  it("resolves PheWeb 2 hyphenated stratum slugs to dot-separated sourceCodes and enforces trait-aware overlap & unmapped-liftover CS gating", async () => {
    // 1. CLSA (PheWeb 2) receives hyphenated UI slug `all-combined` and resolves to `all.combined` before calling publicRegion.
    const clsaRegionCalls: (string | undefined)[] = [];
    const clsaSnps = padBackgroundSnps(
      [
        makeAssocRow({ chrom: "10", pos: 112_998_590, ref: "C", alt: "T", beta: 0.25, se: 0.03, af: 0.25 }),
        makeAssocRow({ chrom: "10", pos: 112_998_690, ref: "G", alt: "A", beta: 0.02, se: 0.03, af: 0.25 }),
        makeAssocRow({ chrom: "10", pos: 112_998_790, ref: "C", alt: "T", beta: 0.01, se: 0.03, af: 0.25 }),
      ],
      113_000_000,
    );
    const clsaParsed = parseColocSearchParams(
      new URLSearchParams(
        "dataset1=clsa&trait1=T2D&stratum1=all-combined&dataset2=finngen-r13&trait2=E4_DM2&chrom=10&pos=112998590&includeLd=false",
      ),
    );
    if (!clsaParsed.ok) throw new Error(clsaParsed.message);

    const clsaRes = await runGlobalColoc(clsaParsed.query, {
      deps: {
        publicPhenotypes: vi.fn(async (dataset) => [
          makeAssocRow({
            chrom: "10",
            pos: 1,
            ref: "A",
            alt: "C",
            beta: 0,
            se: 1,
            phenocode: dataset.id === "clsa" ? "T2D" : "E4_DM2",
            label: "Type 2 diabetes",
            category: "Endocrine",
            cases: 4000,
            controls: 22_000,
            samples: 26_000,
            stratum: dataset.id === "clsa" ? "all-combined" : undefined,
            stratification: dataset.id === "clsa" ? "all.combined" : undefined,
          }),
        ]),
        publicRegion: vi.fn(async (dataset, _trait, _win, stratum) => {
          if (dataset.id === "clsa") clsaRegionCalls.push(stratum);
          return clsaSnps;
        }),
        portalLd: vi.fn(async () => ({ status: "empty" as const })),
      },
    });
    expect(clsaRegionCalls).toEqual(["all.combined"]);
    expect(clsaRes.status).toBe("ok");
    expect(clsaRes.cohort1.stratum).toBe("all.combined");

    // 2. Trait-aware overlap: BBJ external-ancestry meta-analysis paired with FinnGen flags overlap,
    // while native single-cohort KoGES_DM paired with BBJ reports zero overlap.
    const bbjMetaParsed = parseColocSearchParams(
      new URLSearchParams(
        "dataset1=finngen-r13&trait1=E4_DM2&dataset2=bbj&trait2=T2D_EUR_META&chrom=10&pos=112998590&build=GRCh38&includeLd=false",
      ),
    );
    if (!bbjMetaParsed.ok) throw new Error(bbjMetaParsed.message);
    const bbjMetaRes = await runGlobalColoc(bbjMetaParsed.query, {
      deps: {
        publicPhenotypes: vi.fn(async (dataset) => [
          makeAssocRow({
            chrom: "10",
            pos: 1,
            ref: "A",
            alt: "C",
            beta: 0,
            se: 1,
            phenocode: dataset.id === "finngen-r13" ? "E4_DM2" : "T2D_EUR_META",
            label: dataset.id === "finngen-r13" ? "Type 2 diabetes" : "Type 2 diabetes (European meta-analysis)",
            category: dataset.id === "finngen-r13" ? "Endocrine" : "ICD10 E",
            cases: 50_000,
            controls: 200_000,
            samples: 250_000,
          }),
        ]),
        publicRegion: vi.fn(async () => clsaSnps),
        liftoverVariant: vi.fn((v, fromBuild, toBuild) => ({
          ok: true as const,
          fromBuild,
          toBuild,
          sourceVariant: v,
          liftedVariant: v,
          strand: "+" as const,
          chain: fromBuild === "GRCh38" ? ("hg38ToHg19.primary" as const) : ("hg19ToHg38.primary" as const),
        })),
        portalLd: vi.fn(async () => ({ status: "empty" as const })),
      },
    });
    expect(bbjMetaRes.overlaps.map((o) => o.id)).toContain("bbj-external-meta");

    const nativeKogesParsed = parseColocSearchParams(
      new URLSearchParams(
        "dataset1=koges&trait1=KoGES_DM&dataset2=bbj&trait2=T2D&chrom=10&pos=114758349&build=GRCh37&includeLd=false",
      ),
    );
    if (!nativeKogesParsed.ok) throw new Error(nativeKogesParsed.message);
    const nativeKogesRes = await runGlobalColoc(nativeKogesParsed.query, {
      deps: {
        publicPhenotypes: vi.fn(async (dataset) => [
          makeAssocRow({
            chrom: "10",
            pos: 1,
            ref: "A",
            alt: "C",
            beta: 0,
            se: 1,
            phenocode: dataset.id === "koges" ? "KoGES_DM" : "T2D",
            label: "Type 2 diabetes",
            category: dataset.id === "koges" ? "Disease" : "ICD10 E",
            cases: 8000,
            controls: 60_000,
            samples: 68_000,
          }),
        ]),
        publicRegion: vi.fn(async () => clsaSnps),
        portalLd: vi.fn(async () => ({ status: "empty" as const })),
      },
    });
    expect(nativeKogesRes.overlaps).toEqual([]);

    // 3. Unmapped liftover lead SNP on GRCh37 cohort stays in pre-intersection CS and triggers COVERAGE_GATE_FAILED.
    const unmappedParsed = parseColocSearchParams(
      new URLSearchParams(
        "dataset1=finngen-r13&trait1=E4_DM2&dataset2=bbj&trait2=T2D&chrom=10&pos=112998590&build=GRCh38&includeLd=false",
      ),
    );
    if (!unmappedParsed.ok) throw new Error(unmappedParsed.message);
    const unmappedRes = await runGlobalColoc(unmappedParsed.query, {
      deps: {
        publicPhenotypes: vi.fn(async (dataset) => [
          makeAssocRow({
            chrom: "10",
            pos: 1,
            ref: "A",
            alt: "C",
            beta: 0,
            se: 1,
            phenocode: dataset.id === "finngen-r13" ? "E4_DM2" : "T2D",
            label: "Type 2 diabetes",
            category: dataset.id === "finngen-r13" ? "Endocrine" : "ICD10 E",
            cases: 45_000,
            controls: 132_000,
            samples: 177_000,
          }),
        ]),
        publicRegion: vi.fn(async (dataset) =>
          dataset.id === "finngen-r13"
            ? clsaSnps
            : [
                // Unmapped dominant peak on GRCh37 + weak background SNPs that do lift:
                makeAssocRow({ chrom: "10", pos: 114_999_999, ref: "A", alt: "G", beta: 0.50, se: 0.03, af: 0.25 }),
                ...clsaSnps.map((r) => ({ ...r, beta: 0.01 })),
              ],
        ),
        liftoverVariant: vi.fn((v, fromBuild, toBuild) => {
          if (v.pos === 114_999_999) {
            return { ok: false as const, fromBuild, toBuild, reason: "unmapped" as const };
          }
          return {
            ok: true as const,
            fromBuild,
            toBuild,
            sourceVariant: v,
            liftedVariant: v,
            strand: "+" as const,
            chain: fromBuild === "GRCh38" ? ("hg38ToHg19.primary" as const) : ("hg19ToHg38.primary" as const),
          };
        }),
        portalLd: vi.fn(async () => ({ status: "empty" as const })),
      },
    });
    expect(unmappedRes.cohort2.liftover?.unmappedSnps).toBe(1);
    expect(unmappedRes.status).toBe("coverage_gate_failed");
    expect(unmappedRes.coloc?.flags).toContain("COVERAGE_GATE_FAILED");

    // 4. EstBB-UKBB NMR omits num_samples on wire -> server supplies documented meta_EUR N = 599,249 so sdY.est runs live.
    const nmrParsed = parseColocSearchParams(
      new URLSearchParams(
        "dataset1=estbb-ukb-nmr&trait1=ApoB&dataset2=finngen-r13&trait2=I9_CHD&chrom=1&pos=109274968&build=GRCh38&includeLd=false",
      ),
    );
    if (!nmrParsed.ok) throw new Error(nmrParsed.message);
    const nmrSnps = padBackgroundSnps(
      [
        makeAssocRow({ chrom: "1", pos: 109_274_968, ref: "G", alt: "T", beta: 0.14, se: 0.002, af: 0.22 }),
        makeAssocRow({ chrom: "1", pos: 109_275_068, ref: "C", alt: "T", beta: 0.01, se: 0.002, af: 0.25 }),
      ],
      109_276_000,
    ).map((r) => ({ ...r, chrom: "1" }));
    const nmrRes = await runGlobalColoc(nmrParsed.query, {
      deps: {
        publicPhenotypes: vi.fn(async (dataset) => [
          makeAssocRow({
            chrom: "1",
            pos: 1,
            ref: "A",
            alt: "C",
            beta: 0,
            se: 1,
            phenocode: dataset.id === "estbb-ukb-nmr" ? "ApoB" : "I9_CHD",
            label: dataset.id === "estbb-ukb-nmr" ? "Apolipoprotein B" : "Major CHD",
            category: dataset.id === "estbb-ukb-nmr" ? "Apolipoproteins" : "Circulatory",
            cases: dataset.id === "estbb-ukb-nmr" ? null : 90_714,
            controls: dataset.id === "estbb-ukb-nmr" ? null : 409_472,
            samples: null,
          }),
        ]),
        publicRegion: vi.fn(async () => nmrSnps),
        portalLd: vi.fn(async () => ({ status: "empty" as const })),
      },
    });
    expect(nmrRes.status).toBe("ok");
    expect(nmrRes.cohort1.eligibility).toMatchObject({ eligible: true, colocType: "quant", n: 599_249 });
    expect(nmrRes.coloc?.cohort1SdY).not.toBeNull();
    expect(nmrRes.overlaps).toEqual([]);
  });
});
