import zlib from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getDataset } from "@/lib/datasets";
import { withProvenanceCapture } from "./provenance";

const tabixFixture = vi.hoisted(() => ({
  lines: [] as string[],
}));

vi.mock("@gmod/tabix", () => ({
  TabixIndexedFile: class {
    async getMetadata() {
      return {};
    }
    async getLines(_chrom: string, _start: number, _end: number, callback: (line: string) => void) {
      for (const line of tabixFixture.lines) callback(line);
    }
    clearChunkCache() {}
  },
}));

import {
  clearRemoteTabixCache,
  parseBgzfFirstLine,
  parsePanUkbbAssociationLine,
  parsePanUkbbManifestText,
  variant,
  type PanUkbbManifestRow,
} from "./remote-tabix-source";

describe("remote-tabix-source (Pan-UKBB Cloud Tabix parser)", () => {
  afterEach(() => {
    clearRemoteTabixCache();
    tabixFixture.lines = [];
    vi.restoreAllMocks();
  });
  it("extracts exact column headers from BGZF block payloads", () => {
    const payload = Buffer.from("chr\tpos\tref\talt\tbeta_AFR\tse_AFR\tneglog10_pval_AFR\n1\t1000\tC\tT\t0.1\t0.02\t6.0\n", "utf8");
    const gz = zlib.gzipSync(payload);
    expect(parseBgzfFirstLine(gz)).toEqual([
      "chr",
      "pos",
      "ref",
      "alt",
      "beta_AFR",
      "se_AFR",
      "neglog10_pval_AFR",
    ]);
  });

  it("parses Pan-UKBB manifest rows across AFR, CSA, and AMR and rejects unsafe filenames", () => {
    const tsv = [
      "trait_type\tphenocode\tpheno_sex\tdescription\tcategory\tpops\tn_cases_AFR\tn_controls_AFR\tn_cases_CSA\tn_controls_CSA\tn_cases_AMR\tn_controls_AMR\tfilename",
      "phecode\t250.2\tboth_sexes\tType 2 diabetes\tEndocrine\tAFR,CSA,EUR\t796\t5793\t1664\t7181\tNA\tNA\tphecode-250.2-both_sexes.tsv.bgz",
      "biomarkers\t30780\tboth_sexes\tLDL direct\tBiomarkers\tAFR,AMR,CSA,EUR\t6200\tNA\t8404\tNA\t938\tNA\tbiomarkers-30780-both_sexes-irnt.tsv.bgz",
      "phecode\t999\tboth_sexes\tTraversal\tBad\tAFR\t100\t200\tNA\tNA\tNA\tNA\t../escape.tsv.bgz",
    ].join("\n");

    const rows = parsePanUkbbManifestText(tsv);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      stem: "phecode-250.2-both_sexes",
      phenocode: "250.2",
      nCases: { AFR: 796, CSA: 1664 },
      nControls: { AFR: 5793, CSA: 7181 },
    });
    expect(rows[1]).toMatchObject({
      stem: "biomarkers-30780-both_sexes-irnt",
      nCases: { AFR: 6200, CSA: 8404, AMR: 938 },
      nControls: {},
    });
  });

  it("parses case-control weighted AF, quantitative AF, underflowed mlogp, and excludes low-confidence rows", () => {
    const ccEntry: PanUkbbManifestRow = {
      stem: "phecode-250.2-both_sexes",
      filename: "phecode-250.2-both_sexes.tsv.bgz",
      traitType: "phecode",
      phenocode: "250.2",
      description: "Type 2 diabetes",
      category: "Endocrine",
      sex: "both_sexes",
      pops: ["AFR", "CSA"],
      nCases: { AFR: 1000, CSA: 2000 },
      nControls: { AFR: 9000, CSA: 8000 },
    };
    const ccIdx = {
      chr: 0,
      pos: 1,
      ref: 2,
      alt: 3,
      af_AFR: -1,
      af_cases_AFR: 4,
      af_controls_AFR: 5,
      beta_AFR: 6,
      se_AFR: 7,
      neglog10_pval_AFR: 8,
      low_confidence_AFR: 9,
    };
    const ccRow = parsePanUkbbAssociationLine(
      "10\t114758349\tC\tT\t0.35\t0.25\t0.25\t0.04\t12.5\tfalse",
      ccIdx,
      "AFR",
      ccEntry,
    );
    expect(ccRow).not.toBeNull();
    expect(ccRow!.af).toBeCloseTo(0.26, 6);
    expect(ccRow!.cases).toBe(1000);
    expect(ccRow!.controls).toBe(9000);
    expect(ccRow!.samples).toBe(10000);
    expect(ccRow!.mlogp).toBeCloseTo(12.5, 6);

    const lowConf = parsePanUkbbAssociationLine(
      "10\t114758349\tC\tT\t0.001\t0.0005\t1.5\t0.9\t1.2\ttrue",
      ccIdx,
      "AFR",
      ccEntry,
    );
    expect(lowConf).toBeNull();

    const quantEntry: PanUkbbManifestRow = {
      stem: "biomarkers-30780-both_sexes-irnt",
      filename: "biomarkers-30780-both_sexes-irnt.tsv.bgz",
      traitType: "biomarkers",
      phenocode: "30780",
      description: "LDL direct",
      category: "Biomarkers",
      sex: "both_sexes",
      pops: ["AMR"],
      nCases: { AMR: 938 },
      nControls: {},
    };
    const qIdx = {
      chr: 0,
      pos: 1,
      ref: 2,
      alt: 3,
      af_AMR: 4,
      af_cases_AMR: -1,
      af_controls_AMR: -1,
      beta_AMR: 5,
      se_AMR: 6,
      neglog10_pval_AMR: 7,
      low_confidence_AMR: 8,
    };
    const qRow = parsePanUkbbAssociationLine(
      "1\t55505647\tG\tT\t0.02\t-0.45\t0.05\t420.0\tfalse",
      qIdx,
      "AMR",
      quantEntry,
    );
    expect(qRow).not.toBeNull();
    expect(qRow!.pval).toBe(0);
    expect(qRow!.mlogp).toBe(420);
    expect(qRow!.cases).toBeNull();
    expect(qRow!.controls).toBeNull();
    expect(qRow!.samples).toBe(938);
  });

  it("decompresses multi-block BGZF headers without truncation, fails closed on truncated streams, and blocks '..' filenames", () => {
    const makeBgzfBlock = (text: string): Buffer => {
      const gz = zlib.gzipSync(Buffer.from(text, "utf8"));
      // Inject BGZF FEXTRA "BC" subfield (6 bytes: XLEN=6, SI1='B', SI2='C', SLEN=2, BSIZE=total-1).
      const total = gz.length + 8;
      const out = Buffer.alloc(total);
      gz.copy(out, 0, 0, 10);
      out[3] |= 0x04; // FEXTRA flag
      out.writeUInt16LE(6, 10);
      out[12] = 66; // 'B'
      out[13] = 67; // 'C'
      out.writeUInt16LE(2, 14);
      out.writeUInt16LE(total - 1, 16);
      gz.copy(out, 18, 10);
      return out;
    };

    const twoBlock = Buffer.concat([
      makeBgzfBlock("chr\tpos\tref\talt\tbeta_AFR"),
      makeBgzfBlock("\tse_AFR\tneglog10_pval_AFR\n1\t100\tA\tG\t0.1\t0.02\t6\n"),
    ]);
    expect(parseBgzfFirstLine(twoBlock)).toEqual([
      "chr",
      "pos",
      "ref",
      "alt",
      "beta_AFR",
      "se_AFR",
      "neglog10_pval_AFR",
    ]);

    // Truncated BGZF block 1 must throw InvalidPublicData cleanly rather than leaking raw zlib errors.
    const truncated = twoBlock.subarray(0, 20);
    expect(() => parseBgzfFirstLine(truncated)).toThrow();

    // Filenames containing '..' inside the stem must be rejected.
    const badTsv = [
      "trait_type\tphenocode\tpheno_sex\tdescription\tcategory\tpops\tn_cases_AFR\tn_controls_AFR\tfilename",
      "phecode\t1\tboth_sexes\tBad\tCat\tAFR\t100\t200\tfoo..bar.tsv.bgz",
    ].join("\n");
    expect(parsePanUkbbManifestText(badTsv)).toHaveLength(0);
  });

  it("returns { identity, rows } without throwing InvalidPublicData on found variant() queries and sends User-Agent", async () => {
    const manifestGz = zlib.gzipSync(
      Buffer.from(
        [
          "trait_type\tphenocode\tpheno_sex\tdescription\tcategory\tpops\tn_cases_AFR\tn_controls_AFR\tfilename",
          "phecode\t250.2\tboth_sexes\tType 2 diabetes\tEndocrine\tAFR\t796\t5793\tphecode-250.2-both_sexes.tsv.bgz",
        ].join("\n"),
        "utf8",
      ),
    );
    const headerGz = zlib.gzipSync(
      Buffer.from(
        "chr\tpos\tref\talt\taf_cases_AFR\taf_controls_AFR\tbeta_AFR\tse_AFR\tneglog10_pval_AFR\tlow_confidence_AFR\n",
        "utf8",
      ),
    );
    tabixFixture.lines = ["10\t114758349\tC\tT\t0.35\t0.25\t0.25\t0.04\t12.5\tfalse"];

    const seenHeaders: Headers[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      seenHeaders.push(new Headers(init?.headers));
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("phenotype_manifest.tsv.bgz")) {
        return new Response(new Uint8Array(manifestGz), { status: 200 });
      }
      return new Response(new Uint8Array(headerGz), { status: 206 });
    });

    const afr = getDataset("pan-ukbb-afr")!;
    const { value, receipts } = await withProvenanceCapture(() =>
      variant(afr, "10:114758349:C:T", undefined, ["phecode-250.2-both_sexes"]),
    );
    expect(value.identity).toMatchObject({
      chrom: "10",
      pos: 114758349,
      ref: "C",
      alt: "T",
      phenocode: null,
    });
    expect(value.rows).toHaveLength(1);
    expect(value.rows[0].phenocode).toBe("phecode-250.2-both_sexes");
    expect(receipts.length).toBeGreaterThanOrEqual(2);
    expect(seenHeaders.every((h) => (h.get("User-Agent") ?? "").includes("PheMesh/1.0"))).toBe(true);
  });
});
