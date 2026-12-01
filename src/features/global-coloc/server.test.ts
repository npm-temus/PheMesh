import { describe, expect, it, vi } from "vitest";
import { LOCAL_DATASET, getDataset, type Dataset } from "@/lib/datasets";
import { mlogpFromZ } from "@/lib/genomics/normal-math";
import type { LocalDatasetMetadata } from "@/lib/pheweb/local-dataset";
import type { PublicAssociation } from "@/lib/pheweb/public-model";
import type { SeriesRow } from "@/lib/pheweb/tabix";
import {
  COLOC_POSTERIOR_CONDITIONING,
  buildColocJsonDocument,
  buildColocMirrorSvgMarkup,
  buildColocTsvDocument,
} from "./coloc-export";
import { parseColocSearchParams, type ParsedColocQuery } from "./contracts";
import { runGlobalColoc, type GlobalColocDeps } from "./server";

function makeAssoc(patch: Partial<PublicAssociation> & { pos: number; beta: number; se: number }): PublicAssociation {
  const z = Math.abs(patch.beta / patch.se);
  const mlogp = patch.mlogp ?? mlogpFromZ(z);
  const pval = patch.pval !== undefined ? patch.pval : mlogp >= 323 ? 0 : Math.pow(10, -mlogp);
  return {
    phenocode: "T2D",
    label: "Type 2 diabetes",
    category: "Endocrine",
    chrom: "10",
    ref: "C",
    alt: "T",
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
    cases: 50_000,
    controls: 350_000,
    peaks: null,
    peak: false,
    ...patch,
  };
}

function makeRegionSnps(count = 60, leadBeta = 0.50, secondaryBeta = 0.01): PublicAssociation[] {
  return Array.from({ length: count }, (_, idx) => {
    const pos = 112_998_590 + idx * 500;
    const beta = idx === 0 ? leadBeta : idx === 1 ? secondaryBeta : 0.008;
    return makeAssoc({ pos, beta, se: 0.02, rsid: idx === 0 ? "rs7903146" : undefined } as Partial<PublicAssociation> & {
      pos: number;
      beta: number;
      se: number;
    });
  });
}

function baseQuery(overrides: Partial<ParsedColocQuery> = {}): ParsedColocQuery {
  return {
    dataset1: "finngen-r13",
    trait1: "T2D",
    dataset2: "tpmi",
    trait2: "250.2",
    chrom: "10",
    pos: 112_998_590,
    build: "GRCh38",
    windowKb: 500,
    allowHla: false,
    allowOverlap: false,
    includeLd: true,
    ...overrides,
  };
}

describe("parseColocSearchParams", () => {
  it("parses allowOverlap=1 / true / false with fail-closed default false", () => {
    const base = "dataset1=finngen-r13&trait1=T2D&dataset2=tpmi&trait2=250.2&chrom=10&pos=112998590";
    const def = parseColocSearchParams(new URLSearchParams(base));
    expect(def.ok).toBe(true);
    if (def.ok) expect(def.query.allowOverlap).toBe(false);

    const one = parseColocSearchParams(new URLSearchParams(`${base}&allowOverlap=1`));
    expect(one.ok).toBe(true);
    if (one.ok) expect(one.query.allowOverlap).toBe(true);

    const yes = parseColocSearchParams(new URLSearchParams(`${base}&allowOverlap=true`));
    expect(yes.ok).toBe(true);
    if (yes.ok) expect(yes.query.allowOverlap).toBe(true);

    const withAlleles = parseColocSearchParams(new URLSearchParams(`${base}&ref=c&alt=t`));
    expect(withAlleles.ok).toBe(true);
    if (withAlleles.ok) {
      expect(withAlleles.query.ref).toBe("C");
      expect(withAlleles.query.alt).toBe("T");
    }

    const badAlleles = parseColocSearchParams(new URLSearchParams(`${base}&ref=C&alt=C`));
    expect(badAlleles.ok).toBe(true);
    if (badAlleles.ok) {
      expect(badAlleles.query.ref).toBeUndefined();
      expect(badAlleles.query.alt).toBeUndefined();
    }
  });
});

describe("runGlobalColoc fail-closed overlap blocking, local metadata checks, and signed LD wiring", () => {
  it("blocks UKB-clique and same-dataset overlaps fail-closed before hitting upstream portals (no PP_H4 or jointCs computed)", async () => {
    const publicRegion = vi.fn(async () => makeRegionSnps());
    const publicPhenotypes = vi.fn(async () => []);
    const portalLd = vi.fn(async () => ({ status: "empty" as const }));
    const deps: GlobalColocDeps = { publicRegion, publicPhenotypes, portalLd };

    // 1. EstBB-UKBB NMR + UKB TOPMed overlap in UK Biobank clique.
    const ukbBlocked = await runGlobalColoc(
      baseQuery({ dataset1: "estbb-ukb-nmr", trait1: "ApoB", dataset2: "ukb-topmed", trait2: "272.1" }),
      { deps },
    );
    expect(ukbBlocked.status).toBe("blocked_overlap");
    expect(ukbBlocked.coloc?.status).toBe("blocked_overlap");
    expect(ukbBlocked.coloc?.verdict).toBe("blocked_overlap");
    expect(ukbBlocked.coloc?.blockCode).toBe("OVERLAP_FORBIDDEN");
    expect(ukbBlocked.coloc?.posteriors).toBeNull();
    expect(ukbBlocked.coloc?.jointCs).toEqual([]);
    expect(ukbBlocked.coloc?.flags).toContain("OVERLAP_FORBIDDEN");
    expect(ukbBlocked.overlaps.length).toBeGreaterThan(0);
    expect(publicRegion).not.toHaveBeenCalled();

    // 2. Same biobank (FinnGen R13 vs FinnGen R13) also blocks fail-closed.
    const sameBlocked = await runGlobalColoc(
      baseQuery({ dataset1: "finngen-r13", trait1: "T2D", dataset2: "finngen-r13", trait2: "I9_CHD" }),
      { deps },
    );
    expect(sameBlocked.status).toBe("blocked_overlap");
    expect(sameBlocked.coloc?.blockCode).toBe("OVERLAP_FORBIDDEN");
    expect(sameBlocked.overlaps[0]?.id).toBe("same-dataset");
    expect(publicRegion).not.toHaveBeenCalled();
  });

  it("blocks trait-aware post-fetch overlaps (BBJ cross-biobank meta-analysis) fail-closed before running coloc.abf", async () => {
    const rows = makeRegionSnps(60);
    const deps: GlobalColocDeps = {
      publicPhenotypes: vi.fn(async (ds: Dataset) => {
        if (ds.id === "bbj") {
          return [
            makeAssoc({
              pos: 112_998_590,
              beta: 0.3,
              se: 0.02,
              phenocode: "T2D_BBJ_UKB_FG",
              label: "Type 2 diabetes (BBJ + UKB + FinnGen meta-analysis)",
              category: "ICD10 E",
            }),
          ];
        }
        return [makeAssoc({ pos: 112_998_590, beta: 0.3, se: 0.02, phenocode: "T2D", label: "Type 2 diabetes" })];
      }),
      publicRegion: vi.fn(async () => rows),
      portalLd: vi.fn(async () => ({ status: "empty" as const })),
      liftoverVariant: vi.fn((v, fromBuild, toBuild) => ({
        ok: true as const,
        fromBuild,
        toBuild,
        sourceVariant: v,
        liftedVariant: { chrom: v.chrom, pos: v.pos, ref: v.ref, alt: v.alt },
        strand: "+" as const,
        chain: fromBuild === "GRCh38" ? ("hg38ToHg19.primary" as const) : ("hg19ToHg38.primary" as const),
      })),
    };

    const res = await runGlobalColoc(
      baseQuery({ dataset1: "finngen-r13", trait1: "T2D", dataset2: "bbj", trait2: "T2D_BBJ_UKB_FG" }),
      { deps },
    );
    expect(res.status).toBe("blocked_overlap");
    expect(res.coloc?.verdict).toBe("blocked_overlap");
    expect(res.coloc?.blockCode).toBe("OVERLAP_FORBIDDEN");
    expect(res.coloc?.posteriors).toBeNull();
    expect(res.coloc?.jointCs).toEqual([]);
  });

  it("allows diagnostic overlap override when allowOverlap=true and stamps OVERLAP_OVERRIDE_ACTIVE", async () => {
    const rows = makeRegionSnps(60, 0.35, 0.01);
    const deps: GlobalColocDeps = {
      publicPhenotypes: vi.fn(async (ds: Dataset) => [
        makeAssoc({
          pos: 112_998_590,
          beta: 0.35,
          se: 0.02,
          phenocode: ds.id === "ukb-topmed" ? "250.2" : "T2D",
          cases: 30_000,
          controls: 300_000,
        }),
      ]),
      publicRegion: vi.fn(async () => rows),
      portalLd: vi.fn(async () => ({ status: "empty" as const })),
    };

    const res = await runGlobalColoc(
      baseQuery({
        dataset1: "finngen-r13",
        trait1: "T2D",
        dataset2: "finngen-mvp-ukbb",
        trait2: "T2D",
        allowOverlap: true,
      }),
      { deps },
    );
    expect(res.status).toBe("ok");
    expect(res.coloc?.posteriors?.ppH4).toBeGreaterThan(0.95);
    expect(res.coloc?.flags).toContain("OVERLAP_OVERRIDE_ACTIVE");
    expect(res.overlaps.length).toBeGreaterThan(0);
  });

  it("blocks undeclared local datasets fail-closed with OVERLAP_FORBIDDEN (allowing allowOverlap override with LOCAL_OVERLAP_UNVERIFIED), clears when declaredDisjointPublic=true, and blocks conflicting overlapGroups", async () => {
    const snps = makeRegionSnps(60, 0.35, 0.01);
    const localSeriesRows: SeriesRow[] = snps.map((s) => ({
      variantId: `${s.chrom}:${s.pos}:${s.ref}:${s.alt}`,
      chrom: s.chrom!,
      pos: s.pos!,
      ref: s.ref!,
      alt: s.alt!,
      rsids: [],
      nearestGenes: [],
      consequence: null,
      pval: s.pval!,
      beta: s.beta,
      se: s.se,
      af: s.af,
      maf: s.maf,
    }));

    const baseDeps = (localDataset: Dataset): GlobalColocDeps => ({
      getLocalDataset: () => localDataset,
      getCatalog: () => ({
        releaseId: "local-r1",
        releaseKind: "full",
        traits: [],
        ancestries: [],
        series: [
          {
            trait: "t2d",
            traitLabel: "Type 2 diabetes",
            phenocode: "t2d",
            category: "Endocrine",
            ancestry: "all",
            numCases: 10_000,
            numControls: 90_000,
            numSamples: 100_000,
            topHitPval: 1e-30,
            hasRegions: true,
            hasManhattan: true,
            hasQq: true,
          },
        ],
      }) as unknown as ReturnType<NonNullable<GlobalColocDeps["getCatalog"]>>,
      seriesRegion: vi.fn(async () => localSeriesRows),
      publicPhenotypes: vi.fn(async () => [
        makeAssoc({ pos: 112_998_590, beta: 0.35, se: 0.02, phenocode: "T2D", cases: 50_000, controls: 350_000 }),
      ]),
      publicRegion: vi.fn(async () => snps),
      portalLd: vi.fn(async () => ({ status: "empty" as const })),
    });

    // 1. Default local dataset (binaryEffectScale confirmed, no declaredDisjointPublic / overlapGroups):
    //    MUST fail closed with OVERLAP_FORBIDDEN; allowOverlap: true overrides and stamps both flags.
    const unverifiedLocal: Dataset = {
      ...LOCAL_DATASET,
      binaryEffectScale: "log_odds",
      ancestryGroup: "South Asian",
    };
    const resUnverifiedBlocked = await runGlobalColoc(
      baseQuery({ dataset1: "local", trait1: "t2d", dataset2: "finngen-r13", trait2: "T2D" }),
      { deps: baseDeps(unverifiedLocal) },
    );
    expect(resUnverifiedBlocked.status).toBe("blocked_overlap");
    expect(resUnverifiedBlocked.coloc?.blockCode).toBe("OVERLAP_FORBIDDEN");
    expect(resUnverifiedBlocked.coloc?.posteriors).toBeNull();

    const resUnverifiedOverride = await runGlobalColoc(
      baseQuery({ dataset1: "local", trait1: "t2d", dataset2: "finngen-r13", trait2: "T2D", allowOverlap: true }),
      { deps: baseDeps(unverifiedLocal) },
    );
    expect(resUnverifiedOverride.status).toBe("ok");
    expect(resUnverifiedOverride.coloc?.flags).toContain("LOCAL_OVERLAP_UNVERIFIED");
    expect(resUnverifiedOverride.coloc?.flags).toContain("OVERLAP_OVERRIDE_ACTIVE");

    // 2. Local dataset declaring declaredDisjointPublic: true -> runs cleanly with NO LOCAL_OVERLAP_UNVERIFIED!
    const disjointLocal = {
      ...unverifiedLocal,
      declaredDisjointPublic: true,
    } as unknown as Dataset;
    const resDisjoint = await runGlobalColoc(
      baseQuery({ dataset1: "local", trait1: "t2d", dataset2: "finngen-r13", trait2: "T2D" }),
      { deps: baseDeps(disjointLocal) },
    );
    expect(resDisjoint.status).toBe("ok");
    expect(resDisjoint.coloc?.flags).not.toContain("LOCAL_OVERLAP_UNVERIFIED");

    // 3. Local dataset declaring overlapGroups: ["finngen"] paired with finngen-r13 -> blocks fail-closed!
    const overlappingLocal = {
      ...unverifiedLocal,
      overlapGroups: ["finngen"],
    } as unknown as Dataset;
    const resBlocked = await runGlobalColoc(
      baseQuery({ dataset1: "local", trait1: "t2d", dataset2: "finngen-r13", trait2: "T2D" }),
      { deps: baseDeps(overlappingLocal) },
    );
    expect(resBlocked.status).toBe("blocked_overlap");
    expect(resBlocked.coloc?.blockCode).toBe("OVERLAP_FORBIDDEN");
    expect(resBlocked.coloc?.posteriors).toBeNull();
  });

  it("wires allele-aligned signed r from portalLd into coloc.abf to unmask opposite-sign secondary signals and exports conditional PIP metadata", async () => {
    // Cohort 1 (FinnGen): lead at 112998590 has Z = +25 (beta = +0.50, se = 0.02);
    // secondary at 112999090 has Z = -3.0 (beta = -0.06, se = 0.02) and panel signed r = +0.25 (r^2 = 0.0625).
    const c1Snps = makeRegionSnps(60, 0.50, -0.06);
    const c2Snps = makeRegionSnps(60, 0.48, 0.01);

    const deps: GlobalColocDeps = {
      getDataset,
      publicPhenotypes: vi.fn(async (ds: Dataset) => [
        makeAssoc({
          pos: 112_998_590,
          beta: 0.48,
          se: 0.02,
          phenocode: ds.id === "finngen-r13" ? "T2D" : "250.2",
          cases: 40_000,
          controls: 300_000,
        }),
      ]),
      publicRegion: vi.fn(async (ds: Dataset) => (ds.id === "finngen-r13" ? c1Snps : c2Snps)),
      portalLd: vi.fn(async ({ pop }) => ({
        status: "ok" as const,
        value: {
          panel: "1000G-FRZ09",
          columns: {
            variant1: "10:112998590_C/T",
            variant2: ["10:112998590_C/T", "10:112999090_C/T"],
            position2: [112_998_590, 112_999_090],
            correlation: [1, pop === "EUR" ? 0.0625 : 0.01],
            signedR: [1, pop === "EUR" ? 0.25 : 0.1],
            metric: "r" as const,
          },
        },
      })),
    };

    const res = await runGlobalColoc(baseQuery(), { deps });
    expect(res.status).toBe("ok");
    expect(res.coloc?.flags).toContain("MULTI_SIGNAL_WARNING");
    expect(res.coloc?.multiSignalWarnings[0]).toMatchObject({
      cohort: 1,
      secondaryPos: 112_999_090,
      rToLead: 0.25,
      usedSignedLd: true,
    });

    // Verify coloc-export TSV, JSON, and SVG carry explicit conditional PIP P(SNP | H4) & MULTI_SIGNAL_WARNING metadata.
    const tsv = buildColocTsvDocument(res);
    expect(tsv).toContain("posterior_conditioning");
    expect(tsv).toContain(COLOC_POSTERIOR_CONDITIONING);

    const jsonDoc = JSON.parse(buildColocJsonDocument(res, null));
    expect(jsonDoc.modelAssumption).toBe("single_shared_causal_variant_conditional");
    expect(jsonDoc.posteriorConditioning).toBe(COLOC_POSTERIOR_CONDITIONING);

    const svg = buildColocMirrorSvgMarkup(res);
    expect(svg).toContain("P(SNP|H4)");
    expect(svg).toContain("MULTI_SIGNAL_WARNING");
  });

  it("anchors 1000G LD on the true unclamped peak instead of the leftmost tied pval=1e-300 SNP and includes gene track in SVG export", async () => {
    const centerPos = 112_998_590;
    const clampedRows: PublicAssociation[] = Array.from({ length: 60 }, (_, idx) => {
      const pos = 112_800_000 + idx * 5_000;
      // Put a weaker pval=1e-300 variant on the far left (idx = 0, Z = 40) and the true peak near center (idx = 40, Z = 75).
      const isLeftCapped = idx === 0;
      const isTruePeak = idx === 40;
      const beta = isTruePeak ? 0.75 : isLeftCapped ? 0.40 : 0.01;
      const se = 0.01;
      return makeAssoc({
        pos,
        beta,
        se,
        pval: isTruePeak || isLeftCapped ? 1e-300 : undefined,
        mlogp: isTruePeak || isLeftCapped ? null : undefined,
        samples: 599_249,
        cases: null,
        controls: null,
      });
    });
    const peakPos = 112_800_000 + 40 * 5_000;

    const ldQueries: (readonly string[])[] = [];
    const deps: GlobalColocDeps = {
      getDataset,
      publicPhenotypes: vi.fn(async (ds: Dataset) => [
        makeAssoc({
          pos: peakPos,
          beta: 0.75,
          se: 0.01,
          phenocode: ds.id === "tpmi" ? "LDL-C" : "L_LDL_C",
          samples: ds.id === "tpmi" ? 100_000 : 599_249,
          cases: ds.id === "tpmi" ? 100_000 : null,
          controls: ds.id === "tpmi" ? 0 : null,
        }),
      ]),
      publicRegion: vi.fn(async () => clampedRows),
      portalLd: vi.fn(async ({ panelVariants }) => {
        ldQueries.push(panelVariants);
        return {
          status: "ok" as const,
          value: {
            panel: "1000G-FRZ09",
            columns: {
              variant1: `10:${peakPos}_C/T`,
              variant2: [`10:${peakPos}_C/T`, `10:${peakPos + 5_000}_C/T`],
              position2: [peakPos, peakPos + 5_000],
              correlation: [1, 0.85],
              signedR: [1, 0.922],
              metric: "r" as const,
            },
          },
        };
      }),
      portalGenes: vi.fn(async () => ({
        status: "ok" as const,
        value: [
          {
            id: "ENSG00000148737",
            name: "TCF7L2",
            type: "protein_coding",
            start: 112_950_000,
            end: 113_160_000,
            strand: "+" as const,
            exons: [
              [112_950_000, 112_955_000] as const,
              [113_140_000, 113_160_000] as const,
            ],
            transcriptId: "ENST00000369397",
            linked: false,
          },
        ],
      })),
    };

    const res = await runGlobalColoc(
      baseQuery({
        dataset1: "tpmi",
        trait1: "LDL-C",
        dataset2: "estbb-ukb-nmr",
        trait2: "L_LDL_C",
        pos: centerPos,
      }),
      { deps },
    );

    expect(res.status).toBe("ok");
    // LD server must have been queried with the true central peak, NOT the leftmost tied 1e-300 SNP at 112,800,000.
    expect(ldQueries.length).toBe(2);
    for (const variants of ldQueries) {
      expect(variants[0]).toBe(`10:${peakPos}_C/T`);
    }
    expect(res.cohort2.ldRefVariantId).toBe(`10:${peakPos}:C:T`);
    expect(res.coloc?.pvalClampedRecovered?.cohort2).toBe(2);
    expect(res.genes?.map((g) => g.name)).toEqual(["TCF7L2"]);

    const svg = buildColocMirrorSvgMarkup(res);
    expect(svg).toContain("TCF7L2");
    expect(svg).toContain("Wald-recovered");
    expect(svg).toContain("Chromosome 10 position (Mb");
    expect(svg).toContain("Cohort lead");
    expect(svg).toContain("No LD");
    expect(svg).toContain("LocusCompare (Aligned Signed Z)");
    expect(svg).toContain("H4/(H3+H4)=");
    expect(svg).toContain("β1·β2&gt;0 concordant");

    const tsv = buildColocTsvDocument(res);
    expect(tsv).toContain("pip1\tpip2");
    expect(tsv).toContain("r2_1");
    expect(tsv).toContain("r2_2");
  });

  it("overlaps speculative 1000G LD with publicRegion when ref/alt match the lead, slices canonical 500 kb fetches for 250 kb windows, and compacts single-cohort CS arrays", async () => {
    const centerPos = 112_998_590;
    // Place 60 SNPs inside ±125 kb (250 kb window) plus 20 SNPs outside ±125 kb (inside ±250 kb).
    const insideSnps = Array.from({ length: 60 }, (_, idx) =>
      makeAssoc({ pos: centerPos + idx * 500, beta: idx === 0 ? 0.45 : 0.01, se: 0.02 }),
    );
    const outsideSnps = Array.from({ length: 20 }, (_, idx) =>
      makeAssoc({ pos: centerPos + 160_000 + idx * 1_000, beta: 0.02, se: 0.02 }),
    );
    const all500KbSnps = [...insideSnps, ...outsideSnps];

    let releaseRegion: (() => void) | null = null;
    const regionGate = new Promise<void>((resolve) => {
      releaseRegion = resolve;
    });
    let ldCalledBeforeRegionResolved = 0;
    let regionResolved = false;
    const regionWindows: { start: number; end: number }[] = [];
    const geneWindows: { start: number; end: number }[] = [];

    const portalLd = vi.fn(async () => {
      if (!regionResolved) ldCalledBeforeRegionResolved += 1;
      return {
        status: "ok" as const,
        value: {
          panel: "1000G-FRZ09",
          columns: {
            variant1: `10:${centerPos}_C/T`,
            variant2: [`10:${centerPos}_C/T`, `10:${centerPos + 500}_C/T`],
            position2: [centerPos, centerPos + 500],
            correlation: [1, 0.8],
            signedR: [1, 0.894],
            metric: "r" as const,
          },
        },
      };
    });

    const publicRegion = vi.fn(async (_ds: Dataset, _trait: string, win: { start: number; end: number }) => {
      regionWindows.push({ start: win.start, end: win.end });
      await regionGate;
      regionResolved = true;
      return all500KbSnps;
    });

    const portalGenes = vi.fn(async (win: { start: number; end: number }) => {
      geneWindows.push({ start: win.start, end: win.end });
      return {
        status: "ok" as const,
        value: [
          {
            id: "G1",
            name: "TCF7L2",
            type: "protein_coding",
            start: centerPos - 20_000,
            end: centerPos + 20_000,
            strand: "+" as const,
            exons: [],
            transcriptId: null,
            linked: false,
          },
          {
            id: "G2",
            name: "FAR_OUTSIDE",
            type: "protein_coding",
            start: centerPos + 200_000,
            end: centerPos + 220_000,
            strand: "+" as const,
            exons: [],
            transcriptId: null,
            linked: false,
          },
        ],
      };
    });

    const deps: GlobalColocDeps = {
      getDataset,
      publicPhenotypes: vi.fn(async (ds: Dataset) => [
        makeAssoc({
          pos: centerPos,
          beta: 0.45,
          se: 0.02,
          phenocode: ds.id === "finngen-r13" ? "T2D" : "250.2",
          cases: 40_000,
          controls: 300_000,
        }),
      ]),
      publicRegion,
      portalLd,
      portalGenes,
    };

    const runPromise = runGlobalColoc(
      baseQuery({ pos: centerPos, ref: "C", alt: "T", windowKb: 250 }),
      { deps },
    );

    // Give microtasks a tick so speculative LD launches before the region response arrives.
    await Promise.resolve();
    await Promise.resolve();
    expect(ldCalledBeforeRegionResolved).toBe(2);
    releaseRegion!();

    const res = await runPromise;
    expect(res.status).toBe("ok");
    // Reused the speculative LD promises instead of issuing a second round of portalLd calls.
    expect(portalLd).toHaveBeenCalledTimes(2);
    // Upstream biobanks were queried for the canonical 500 kb window for cross-window cache sharing.
    for (const w of regionWindows) {
      expect(w.end - w.start).toBe(500_000);
    }
    // Requested 250 kb window sliced out the 20 SNPs outside ±125 kb.
    expect(res.coloc?.harmonization.cohort1ValidSnps).toBe(60);
    expect(res.coloc?.harmonization.intersectionSnps).toBe(60);
    expect(res.cohort1.fetchedWindow).not.toBeNull();
    expect(res.cohort1.fetchedWindow!.end - res.cohort1.fetchedWindow!.start).toBe(250_000);
    // Gene fetch used the 100 kb snapped canonical grid and filtered genes to the 250 kb target window.
    expect(geneWindows[0]?.start % 100_000).toBe(0);
    expect(geneWindows[0]?.end % 100_000).toBe(0);
    expect(res.genes?.map((g) => g.name)).toEqual(["TCF7L2"]);
    // Single-cohort CS wire payloads omit redundant full SNP lists while preserving summary metrics.
    expect(res.coloc?.cohort1Cs?.csSize).toBeGreaterThanOrEqual(1);
    expect(res.coloc?.cohort1Cs?.snps).toEqual([]);
    expect(res.coloc?.cohort2Cs?.snps).toEqual([]);

    // snapshotId must be invariant to whether the optional LD-prefetch ref/alt hint was passed.
    const resWithoutHint = await runGlobalColoc(
      baseQuery({ pos: centerPos, windowKb: 250 }),
      { deps },
    );
    expect(res.snapshotId).toBe(resWithoutHint.snapshotId);
  });

  it("resolves PheWeb 2 slugified strata via publicStrata so publicRegion starts before publicPhenotypes resolves", async () => {
    const centerPos = 112_998_590;
    const rows = makeRegionSnps(60, 0.35, 0.01);
    let releaseCatalog: (() => void) | null = null;
    const catalogGate = new Promise<void>((resolve) => {
      releaseCatalog = resolve;
    });
    let regionStartedBeforeCatalog = false;
    let catalogDone = false;

    const deps: GlobalColocDeps = {
      getDataset,
      publicStrata: vi.fn(async () => [
        { id: "all-combined", label: "All ancestries", color: "#584199", pooled: false, sourceCode: "all.combined" },
      ]),
      publicPhenotypes: vi.fn(async (ds: Dataset) => {
        if (ds.id === "clsa") {
          await catalogGate;
          catalogDone = true;
        }
        return [
          makeAssoc({
            pos: centerPos,
            beta: 0.35,
            se: 0.02,
            phenocode: ds.id === "clsa" ? "T2D" : "250.2",
            cases: 5_000,
            controls: 20_000,
          }),
        ];
      }),
      publicRegion: vi.fn(async (ds: Dataset, _trait: string, _win, stratum?: string) => {
        if (ds.id === "clsa") {
          expect(stratum).toBe("all.combined");
          if (!catalogDone) regionStartedBeforeCatalog = true;
        }
        return rows;
      }),
      portalLd: vi.fn(async () => ({ status: "empty" as const })),
    };

    const runPromise = runGlobalColoc(
      baseQuery({ dataset1: "clsa", trait1: "T2D", stratum1: "all-combined", dataset2: "tpmi", trait2: "250.2" }),
      { deps },
    );

    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(regionStartedBeforeCatalog).toBe(true);
    releaseCatalog!();

    const res = await runPromise;
    expect(res.cohort1.stratum).toBe("all.combined");
    expect(res.status).toBe("ok");
  });

  it("parses allowPvalTruncated and forwards it through runGlobalColoc, and blocks local HELIOS self-overlap", async () => {
    const base = "dataset1=helios-sg&trait1=GCST90557882&dataset2=estbb-ukb-nmr&trait2=Sphingomyelins&chrom=20&pos=12994500";
    const parsedDefault = parseColocSearchParams(new URLSearchParams(base));
    expect(parsedDefault.ok).toBe(true);
    if (parsedDefault.ok) expect(parsedDefault.query.allowPvalTruncated).toBeUndefined();

    const parsedOverride = parseColocSearchParams(new URLSearchParams(`${base}&allowPvalTruncated=true`));
    expect(parsedOverride.ok).toBe(true);
    if (parsedOverride.ok) expect(parsedOverride.query.allowPvalTruncated).toBe(true);

    const truncatedRows = Array.from({ length: 60 }, (_, idx) => {
      const pval = idx === 0 ? 1e-22 : 0.002 + (idx / 60) * 0.045;
      return makeAssoc({
        chrom: "20",
        pos: 12_980_000 + idx * 500,
        beta: idx === 0 ? 0.35 : 0.04,
        se: 0.02,
        pval,
        mlogp: -Math.log10(pval),
        af: 0.25,
        cases: null,
        controls: null,
        samples: 8_234,
        phenocode: "GCST90557882",
      });
    });
    const fullRows = Array.from({ length: 60 }, (_, idx) => {
      const pval = idx === 0 ? 1e-28 : 0.1 + (idx / 60) * 0.89;
      return makeAssoc({
        chrom: "20",
        pos: 12_980_000 + idx * 500,
        beta: idx === 0 ? 0.32 : 0.01,
        se: 0.015,
        pval,
        mlogp: -Math.log10(pval),
        af: 0.25,
        cases: null,
        controls: null,
        samples: 599_249,
        phenocode: "Sphingomyelins",
      });
    });

    const deps: GlobalColocDeps = {
      getDataset,
      getLocalDataset: () => ({
        ...LOCAL_DATASET,
        name: "HELIOS Singapore Metabolomics (SG10K)",
        shortName: "HELIOS SG10K",
        identityStatus: "confirmed",
        genomeBuild: "GRCh38",
        ancestryGroup: "Multi-ancestry",
        overlapGroups: ["helios-sg"],
      } as LocalDatasetMetadata),
      publicPhenotypes: vi.fn(async () => [
        makeAssoc({
          pos: 12_980_000,
          beta: 0.32,
          se: 0.015,
          cases: null,
          controls: null,
          samples: 599_249,
          phenocode: "Sphingomyelins",
        }),
      ]),
      publicRegion: vi.fn(async (ds: Dataset) => (ds.id === "helios-sg" ? truncatedRows : fullRows)),
      portalLd: vi.fn(async () => ({ status: "empty" as const })),
    };

    const blockedSelf = await runGlobalColoc(
      baseQuery({
        dataset1: "local",
        trait1: "GCST90557882",
        dataset2: "helios-sg",
        trait2: "GCST90557882",
        chrom: "20",
        pos: 12_994_500,
      }),
      { deps },
    );
    expect(blockedSelf.status).toBe("blocked_overlap");
    expect(blockedSelf.coloc?.blockCode).toBe("OVERLAP_FORBIDDEN");

    const blockedTrunc = await runGlobalColoc(
      baseQuery({
        dataset1: "helios-sg",
        trait1: "GCST90557882",
        dataset2: "estbb-ukb-nmr",
        trait2: "Sphingomyelins",
        chrom: "20",
        pos: 12_994_500,
      }),
      { deps },
    );
    expect(blockedTrunc.status).toBe("blocked");
    expect(blockedTrunc.coloc?.blockCode).toBe("PVAL_TRUNCATED_SUMMARY_STATS");

    const allowedTrunc = await runGlobalColoc(
      baseQuery({
        dataset1: "helios-sg",
        trait1: "GCST90557882",
        dataset2: "estbb-ukb-nmr",
        trait2: "Sphingomyelins",
        chrom: "20",
        pos: 12_994_500,
        allowPvalTruncated: true,
      }),
      { deps },
    );
    expect(allowedTrunc.status).toBe("ok");
    expect(allowedTrunc.coloc?.flags).toContain("PVAL_TRUNCATED_SUMMARY_STATS");
  });

  it("parses and forwards configurable minCsCoverage (0.50..0.95) across contracts and runGlobalColoc", async () => {
    const { parseColocSearchParams } = await import("./contracts");
    const valid = parseColocSearchParams(
      new URLSearchParams({
        dataset1: "finngen-r13",
        trait1: "T2D",
        dataset2: "bbj",
        trait2: "T2D",
        chrom: "10",
        pos: "112998590",
        minCsCoverage: "0.60",
      }),
    );
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.query.minCsCoverage).toBe(0.6);
    }

    const tooLow = parseColocSearchParams(
      new URLSearchParams({
        dataset1: "finngen-r13",
        trait1: "T2D",
        dataset2: "bbj",
        trait2: "T2D",
        chrom: "10",
        pos: "112998590",
        minCsCoverage: "0.40",
      }),
    );
    expect(tooLow.ok).toBe(false);

    const tooHigh = parseColocSearchParams(
      new URLSearchParams({
        dataset1: "finngen-r13",
        trait1: "T2D",
        dataset2: "bbj",
        trait2: "T2D",
        chrom: "10",
        pos: "112998590",
        minCsCoverage: "0.99",
      }),
    );
    expect(tooHigh.ok).toBe(false);

    // Four tied lead peaks (~0.25 PIP each); dropping one peak from c2 reduces c1 retained CS mass to ~0.75:
    // blocked by default minCsCoverage=0.80, passes when configured to minCsCoverage=0.60.
    const c1 = makeRegionSnps(60, 0.35, 0.01).map((s, idx) => (idx < 4 ? { ...s, beta: 0.35 } : s));
    const c2Trimmed = c1.filter((_, idx) => idx !== 3);
    const deps: GlobalColocDeps = {
      getDataset,
      publicPhenotypes: vi.fn(async () => [
        makeAssoc({ pos: 112_998_590, beta: 0.35, se: 0.02, phenocode: "T2D", cases: 50_000, controls: 350_000 }),
      ]),
      publicRegion: vi.fn(async (ds: Dataset) => (ds.id === "finngen-r13" ? c1 : c2Trimmed)),
      portalLd: vi.fn(async () => ({ status: "empty" as const })),
    };

    const gated80 = await runGlobalColoc(baseQuery(), { deps });
    const relaxed60 = await runGlobalColoc(baseQuery({ minCsCoverage: 0.6 }), { deps });
    expect(gated80.coloc?.cohort1Cs?.retainedFraction).toBeGreaterThan(0.6);
    expect(gated80.coloc?.cohort1Cs?.retainedFraction).toBeLessThan(0.8);
    expect(gated80.status).toBe("coverage_gate_failed");
    expect(relaxed60.status).toBe("ok");
  });
});
