import zlib from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getDataset } from "@/lib/datasets";
import { withProvenanceCapture } from "./provenance";

const gwasSsfFixture = vi.hoisted(() => ({
  lines: [] as string[],
}));

vi.mock("@gmod/tabix", () => ({
  TabixIndexedFile: class {
    async getMetadata() {
      return {};
    }
    async getLines(_chrom: string, _start: number, _end: number, callback: (line: string) => void) {
      for (const line of gwasSsfFixture.lines) callback(line);
    }
    clearChunkCache() {}
  },
}));

import {
  buildGwasSsfHarmonisedUrls,
  clearGwasSsfRegionCache,
  clearGwasSsfTabixCache,
  fetchEbiGwasSsfRegion,
  gwasCatalogRangeBucket,
  isAccessionWithinRange,
  isSafeGcstAccession,
  parseGwasCatalogSampleSize,
  parseGwasCatalogStudiesPage,
  parseGwasSsfAssociationLine,
  parseGwasSsfBgzfHeader,
  parseGwasSsfMetaYaml,
  parseGwasSsfPvalAndMlogp,
  phenotypes,
  region,
  topHits,
  variant,
  type GwasSsfStudyEntry,
} from "./gwas-ssf-tabix-source";

function makeBgzfBlock(text: string): Buffer {
  const gz = zlib.gzipSync(Buffer.from(text, "utf8"));
  const total = gz.length + 8;
  const out = Buffer.alloc(total);
  gz.copy(out, 0, 0, 10);
  out[3] |= 0x04;
  out.writeUInt16LE(6, 10);
  out[12] = 66;
  out[13] = 67;
  out.writeUInt16LE(2, 14);
  out.writeUInt16LE(total - 1, 16);
  gz.copy(out, 18, 10);
  return out;
}

describe("gwas-ssf-tabix-source (EBI GWAS-SSF v1.0 Cloud Tabix)", () => {
  afterEach(() => {
    clearGwasSsfTabixCache();
    gwasSsfFixture.lines = [];
    vi.restoreAllMocks();
  });

  it("validates GCST accessions, publication range bounds, 1,000-study FTP buckets, and harmonised URLs", () => {
    expect(isSafeGcstAccession("GCST90557916")).toBe(true);
    expect(isSafeGcstAccession("GCST123456")).toBe(true);
    expect(isSafeGcstAccession("../GCST90557916")).toBe(false);
    expect(isSafeGcstAccession("gcst90557916")).toBe(false);
    expect(isSafeGcstAccession("GCST12345")).toBe(false);

    expect(isAccessionWithinRange("GCST90557814", ["GCST90557814", "GCST90557966"])).toBe(true);
    expect(isAccessionWithinRange("GCST90557966", ["GCST90557814", "GCST90557966"])).toBe(true);
    expect(isAccessionWithinRange("GCST90557813", ["GCST90557814", "GCST90557966"])).toBe(false);
    expect(isAccessionWithinRange("GCST90000001", ["GCST90557814", "GCST90557966"])).toBe(false);

    expect(gwasCatalogRangeBucket("GCST90557816")).toBe("GCST90557001-GCST90558000");
    expect(gwasCatalogRangeBucket("GCST90558000")).toBe("GCST90557001-GCST90558000");
    expect(gwasCatalogRangeBucket("GCST90558001")).toBe("GCST90558001-GCST90559000");
    expect(() => gwasCatalogRangeBucket("bad")).toThrow(/Invalid GWAS Catalog accession/);

    expect(buildGwasSsfHarmonisedUrls("https://ftp.ebi.ac.uk/", "GCST90557882")).toEqual({
      dataUrl:
        "https://ftp.ebi.ac.uk/pub/databases/gwas/summary_statistics/GCST90557001-GCST90558000/GCST90557882/harmonised/GCST90557882.h.tsv.gz",
      tbiUrl:
        "https://ftp.ebi.ac.uk/pub/databases/gwas/summary_statistics/GCST90557001-GCST90558000/GCST90557882/harmonised/GCST90557882.h.tsv.gz.tbi",
      metaUrl:
        "https://ftp.ebi.ac.uk/pub/databases/gwas/summary_statistics/GCST90557001-GCST90558000/GCST90557882/harmonised/GCST90557882.h.tsv.gz-meta.yaml",
    });
  });

  it("parses EBI -meta.yaml sidecars and GWAS Catalog REST v2 study pages without any static catalog", () => {
    const yaml = [
      "# GWAS-SSF v1.0 sidecar",
      "gwas_id: GCST90557882",
      "genome_assembly: GRCh38",
      "is_harmonised: true",
      "data_file_md5sum: 9c42aa9f10b84b1a6128588f4c4cb102",
      "trait_description:",
      "- Myristoyl dihydrosphingomyelin (d18:0/14:0) levels",
      "ontology_mapping:",
      "- EFO_0010539",
      "samples:",
      "- sample_size: 6250",
      "  sample_ancestry: East Asian",
      "- sample_size: 1984",
      "  sample_ancestry: South Asian",
      "  case_control_study: false",
    ].join("\n");

    expect(parseGwasSsfMetaYaml(yaml)).toEqual({
      gwasId: "GCST90557882",
      traitDescription: "Myristoyl dihydrosphingomyelin (d18:0/14:0) levels",
      ontologyMapping: "EFO_0010539",
      sampleSize: 8_234,
      caseControlStudy: false,
      genomeAssembly: "GRCh38",
      isHarmonised: true,
      dataFileMd5sum: "9c42aa9f10b84b1a6128588f4c4cb102",
    });

    expect(parseGwasCatalogSampleSize("6,250 East Asian, 1,984 South Asian")).toBe(8_234);
    expect(parseGwasCatalogSampleSize(null)).toBeNull();

    const parsedPage = parseGwasCatalogStudiesPage({
      page: { totalPages: 4 },
      _embedded: {
        studies: [
          {
            accession_id: "GCST90557882",
            full_summary_stats_available: true,
            disease_trait: "Myristoyl dihydrosphingomyelin levels",
            initial_sample_size: "8,234 Singaporean individuals",
            efo_traits: [{ efo_trait: "sphingomyelin measurement" }],
          },
          {
            accession_id: "GCST90557883",
            full_summary_stats_available: false,
            disease_trait: "Excluded without full summary stats",
          },
          {
            accession_id: "../bad",
            full_summary_stats_available: true,
            disease_trait: "Unsafe accession",
          },
        ],
      },
    });
    expect(parsedPage.totalPages).toBe(4);
    expect(parsedPage.studies).toEqual([
      {
        accession: "GCST90557882",
        label: "Myristoyl dihydrosphingomyelin levels",
        category: "sphingomyelin measurement",
        samples: 8_234,
      },
    ]);
  });

  it("parses GWAS-SSF p-values without IEEE-754 underflow and maps ref=other_allele, alt=effect_allele", () => {
    const extreme = parseGwasSsfPvalAndMlogp("1.2e-450", 0.9, 0.02);
    expect(extreme).not.toBeNull();
    expect(extreme!.pval).toBe(0);
    expect(extreme!.mlogp).toBeCloseTo(450 - Math.log10(1.2), 6);

    const sci218 = parseGwasSsfPvalAndMlogp("7e-218", 0.42, 0.013);
    expect(sci218).not.toBeNull();
    expect(sci218!.mlogp).toBeCloseTo(218 - Math.log10(7), 6);

    const zeroFallback = parseGwasSsfPvalAndMlogp("0", 0.8, 0.02);
    expect(zeroFallback).not.toBeNull();
    expect(zeroFallback!.pval).toBe(0);
    expect(zeroFallback!.mlogp).toBeGreaterThan(340);

    expect(parseGwasSsfPvalAndMlogp("NA", 0.1, 0.02)).toBeNull();
    expect(parseGwasSsfPvalAndMlogp("1.5", 0.1, 0.02)).toBeNull();

    const cols = parseGwasSsfBgzfHeader(
      Buffer.concat([
        makeBgzfBlock("chromosome\tbase_pair_location\teffect_allele\tother_allele"),
        makeBgzfBlock("\tbeta\tstandard_error\teffect_allele_frequency\tp_value\trsid\n20\t12994500\tT\tC\t-0.31\t0.02\t0.38\t7e-55\trs680379\n"),
      ]),
    );
    expect(cols).toEqual([
      "chromosome",
      "base_pair_location",
      "effect_allele",
      "other_allele",
      "beta",
      "standard_error",
      "effect_allele_frequency",
      "p_value",
      "rsid",
    ]);

    // Truncated BGZF fails closed.
    expect(() => parseGwasSsfBgzfHeader(makeBgzfBlock("chromosome\tbase_pair_location\n").subarray(0, 12))).toThrow();

    const colIdx = Object.fromEntries(cols.map((c, i) => [c, i]));
    const entry: GwasSsfStudyEntry = {
      accession: "GCST90557882",
      label: "Myristoyl dihydrosphingomyelin levels",
      category: "sphingomyelin measurement",
      samples: 8_234,
    };
    const row = parseGwasSsfAssociationLine(
      "20\t12994500\tT\tC\t-0.31\t0.02\t0.38\t7e-55\trs680379",
      colIdx,
      entry,
    );
    expect(row).not.toBeNull();
    expect(row!.ref).toBe("C"); // other_allele
    expect(row!.alt).toBe("T"); // effect_allele
    expect(row!.beta).toBeCloseTo(-0.31, 6);
    expect(row!.se).toBeCloseTo(0.02, 6);
    expect(row!.af).toBeCloseTo(0.38, 6);
    expect(row!.maf).toBeCloseTo(0.38, 6);
    expect(row!.mlogp).toBeCloseTo(55 - Math.log10(7), 6);
    expect(row!.rsids).toBe("rs680379");
    expect(row!.samples).toBe(8_234);

    // Chromosome 23 normalizes to X; non-positive SE is rejected.
    const chrX = parseGwasSsfAssociationLine(
      "23\t1000\tA\tG\t0.1\t0.05\t0.75\t0.045\tNA",
      colIdx,
      entry,
    );
    expect(chrX?.chrom).toBe("X");
    expect(chrX?.maf).toBeCloseTo(0.25, 6);
    expect(chrX?.rsids).toBeNull();
    expect(parseGwasSsfAssociationLine("20\t12994500\tT\tC\t-0.31\t0\t0.38\t0.01\trs1", colIdx, entry)).toBeNull();
  });

  it("loads paginated live EBI v2 phenotypes with SHA-256 provenance and rejects out-of-range/cross-origin seeks", async () => {
    const helios = getDataset("helios-sg")!;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("page=0")) {
        return new Response(
          JSON.stringify({
            page: { totalPages: 2 },
            _embedded: {
              studies: [
                {
                  accession_id: "GCST90557882",
                  full_summary_stats_available: true,
                  disease_trait: "Myristoyl dihydrosphingomyelin levels",
                  initial_sample_size: "8,234 individuals",
                  efo_traits: [{ efo_trait: "sphingomyelin measurement" }],
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("page=1")) {
        return new Response(
          JSON.stringify({
            page: { totalPages: 2 },
            _embedded: {
              studies: [
                {
                  accession_id: "GCST90557916",
                  full_summary_stats_available: true,
                  disease_trait: "Phosphatidylcholine levels",
                  initial_sample_size: "8,234 individuals",
                  efo_traits: [{ efo_trait: "phosphatidylcholine measurement" }],
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const { value: rows, receipts } = await withProvenanceCapture(() => phenotypes(helios));
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.phenocode)).toEqual(["GCST90557882", "GCST90557916"]);
    expect(rows[0].samples).toBe(8_234);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(receipts.some((r) => r.sourceId === "gwas-catalog-manifest:41469377")).toBe(true);

    // Out-of-publication-range accession is rejected for helios-sg.
    await expect(
      region(helios, "GCST90000001", { chrom: "11", start: 110_180_000, end: 110_680_000 }),
    ).rejects.toThrow(/outside .* registered publication range/i);

    // Cross-origin direct EBI fetch is blocked (SSRF guard).
    await expect(
      fetchEbiGwasSsfRegion(
        "GCST90557882",
        { chrom: "20", start: 12_744_500, end: 13_244_500 },
        { baseUrl: "https://evil.example.com" },
      ),
    ).rejects.toThrow(/restricted to https:\/\/ftp\.ebi\.ac\.uk/i);

    await expect(topHits()).rejects.toThrow(/top-hits/i);
  });

  it("returns { identity, rows } without throwing InvalidPublicData on found variant() queries and supports clearGwasSsfRegionCache()", async () => {
    const headerBlock = makeBgzfBlock(
      "chromosome\tbase_pair_location\teffect_allele\tother_allele\tbeta\tstandard_error\teffect_allele_frequency\tp_value\trsid\n",
    );
    const metaYaml = [
      "gwas_id: GCST90557882",
      "genome_assembly: GRCh38",
      "is_harmonised: true",
      "trait_description: Myristoyl dihydrosphingomyelin (d18:0/14:0)",
      "samples:",
      "- sample_size: 8234",
    ].join("\n");
    gwasSsfFixture.lines = ["20\t12994500\tT\tC\t-0.31\t0.02\t0.38\t7e-55\trs680379"];

    let headerFetchCount = 0;
    const seenHeaders: Headers[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      seenHeaders.push(new Headers(init?.headers));
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("-meta.yaml")) {
        return new Response(metaYaml, { status: 200 });
      }
      headerFetchCount += 1;
      return new Response(new Uint8Array(headerBlock), { status: 206 });
    });

    const helios = getDataset("helios-sg")!;
    const { value, receipts } = await withProvenanceCapture(() =>
      variant(helios, "20:12994500:C:T", undefined, ["GCST90557882"]),
    );
    expect(value.identity).toMatchObject({
      chrom: "20",
      pos: 12994500,
      ref: "C",
      alt: "T",
      rsids: "rs680379",
      phenocode: null,
    });
    expect(value.rows).toHaveLength(1);
    expect(value.rows[0].phenocode).toBe("GCST90557882");
    expect(receipts.some((r) => r.sourceId.includes("gwas-ssf-tabix:helios-sg:variant"))).toBe(true);
    expect(seenHeaders.every((h) => (h.get("User-Agent") ?? "").includes("PheMesh/1.0"))).toBe(true);

    // Region cache clears cleanly while keeping warm `.tbi` reader without refetching headers.
    const r1 = await region(helios, "GCST90557882", { chrom: "20", start: 12_900_000, end: 13_100_000 });
    expect(r1).toHaveLength(1);
    const fetchesBeforeClear = headerFetchCount;
    clearGwasSsfRegionCache();
    gwasSsfFixture.lines = [
      "20\t12994500\tT\tC\t-0.31\t0.02\t0.38\t7e-55\trs680379",
      "20\t12995000\tA\tG\t0.15\t0.03\t0.22\t1e-6\trs680380",
    ];
    const r2 = await region(helios, "GCST90557882", { chrom: "20", start: 12_900_000, end: 13_100_000 });
    expect(r2).toHaveLength(2);
    expect(headerFetchCount).toBe(fetchesBeforeClear);
  });
});
