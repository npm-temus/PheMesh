import { describe, expect, it, vi } from "vitest";
import type { PhewebTopHit } from "@/lib/pheweb/catalog";
import {
  TOP_HITS_EXPORT_COLUMNS,
  buildTopHitsExport,
  buildTopHitsProvenanceExport,
  saveFile,
  type TopHitsExportContext,
} from "@/features/top-hits/export";

function makeHit(overrides: Partial<PhewebTopHit> = {}): PhewebTopHit {
  return {
    variantId: "16:53767042:T:C",
    chrom: "16",
    pos: 53_767_042,
    ref: "T",
    alt: "C",
    rsids: ["rs1421085"],
    nearestGenes: ["FTO"],
    pval: 1e-20,
    phenocode: "fan31_bmi",
    trait: "fan31_bmi",
    ancestry: "all-mega",
    traitLabel: "Body mass index",
    category: "Anthropometry",
    beta: -0.1377,
    se: 0.0147,
    af: 0.412,
    maf: 0.412,
    numSignificantInPeak: 12,
    ...overrides,
  };
}

const baseContext: TopHitsExportContext = {
  datasetId: "ukb-topmed",
  releaseId: "public-ukb-topmed-live-1234",
  releaseKind: "live_fingerprint",
  genomeBuild: "GRCh38",
  rowsLoaded: 1000,
  totalLoci: 1356,
  scope: "all",
  filterSummary: null,
};

function linesOf(text: string): string[] {
  expect(text.endsWith("\r\n")).toBe(true);
  return text.slice(0, -2).split("\r\n");
}

describe("buildTopHitsExport", () => {
  it("writes all required columns and provenance metadata in CSV and TSV with CRLF endings", () => {
    const hits = [
      makeHit({ rsids: ["rs1421085", "rs9939609"], nearestGenes: ["FTO", "IRX3"] }),
    ];
    const csv = buildTopHitsExport("csv", hits, baseContext);
    expect(csv.filename).toBe("ukb-topmed-top-hits.csv");
    expect(csv.mime).toBe("text/csv");

    const csvLines = linesOf(csv.text);
    expect(csvLines).toHaveLength(2);
    expect(csvLines[0]).toBe(
      `${TOP_HITS_EXPORT_COLUMNS.join(",")},dataset_id,release_id,release_kind,genome_build,completeness,export_scope,rows_exported,rows_loaded,total_loci,filter_summary`,
    );
    expect(csvLines[1]).toBe(
      "16:53767042:T:C,16,53767042,T,C,rs1421085;rs9939609,FTO;IRX3,fan31_bmi,Body mass index,Anthropometry,all-mega,1e-20,false,-0.1377,0.0147,,0.412,0.412,12,ukb-topmed,public-ukb-topmed-live-1234,live_fingerprint,GRCh38,capped,all,1,1000,1356,",
    );

    const tsv = buildTopHitsExport("tsv", hits, baseContext);
    expect(tsv.filename).toBe("ukb-topmed-top-hits.tsv");
    expect(tsv.mime).toBe("text/tab-separated-values");
    expect(linesOf(tsv.text)[0].split("\t")).toHaveLength(TOP_HITS_EXPORT_COLUMNS.length + 10);
    expect(tsv.text.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
    expect(tsv.metadataFile).toEqual(buildTopHitsProvenanceExport(hits, baseContext));
  });

  it("never exports se <= 0 as 0; exports null/blank cell with se_unavailable_reason and pval_at_floor", () => {
    const underflowHit = makeHit({
      variantId: "22:46318231:C:T",
      chrom: "22",
      pos: 46_318_231,
      pval: 0,
      beta: 0.842,
      se: 0,
    });
    const invalidZeroSeHit = makeHit({
      variantId: "1:100:A:G",
      chrom: "1",
      pos: 100,
      pval: 1e-12,
      beta: 0.25,
      se: 0,
    });
    const negativeSeHit = makeHit({
      variantId: "2:200:G:C",
      chrom: "2",
      pos: 200,
      pval: 1e-10,
      beta: -0.15,
      se: -0.02,
    });

    const json = buildTopHitsExport("json", [underflowHit, invalidZeroSeHit, negativeSeHit], baseContext);
    const parsed = JSON.parse(json.text);
    expect(parsed.rows[0]).toMatchObject({
      pval: 0,
      pval_at_floor: true,
      beta: 0.842,
      se: null,
      se_unavailable_reason: "underflow",
    });
    expect(parsed.rows[1]).toMatchObject({
      pval: 1e-12,
      pval_at_floor: false,
      beta: 0.25,
      se: null,
      se_unavailable_reason: "invalid",
    });
    expect(parsed.rows[2]).toMatchObject({
      pval: 1e-10,
      pval_at_floor: false,
      beta: -0.15,
      se: null,
      se_unavailable_reason: "invalid",
    });

    const csv = buildTopHitsExport("csv", [underflowHit, invalidZeroSeHit], baseContext);
    const [, row1, row2] = linesOf(csv.text);
    // pval=0, pval_at_floor=true, beta=0.842, se=(blank), se_unavailable_reason=underflow
    expect(row1).toContain(",0,true,0.842,,underflow,");
    expect(row2).toContain(",1e-12,false,0.25,,invalid,");

    // Live UKB-TOPMed pattern: se:null on p=0 alongside valid SEs elsewhere exports se_unavailable_reason: "underflow".
    const omittedUnderflowHit = makeHit({
      variantId: "3:38009720:G:A",
      chrom: "3",
      pos: 38_009_720,
      pval: 0,
      beta: 2.9,
      se: null,
    });
    const normalHit = makeHit({ pval: 1e-50, beta: 0.3, se: 0.02 });
    const mixedJson = JSON.parse(
      buildTopHitsExport("json", [omittedUnderflowHit, normalHit], baseContext).text,
    );
    expect(mixedJson.rows[0]).toMatchObject({
      pval: 0,
      pval_at_floor: true,
      beta: 2.9,
      se: null,
      se_unavailable_reason: "underflow",
    });
    expect(mixedJson.rows[1]).toMatchObject({ se: 0.02, se_unavailable_reason: null });

    // Filtered export containing ONLY the omitted-underflow row still marks underflow when context.hasValidSe is true.
    const filteredOnlyUnderflow = JSON.parse(
      buildTopHitsExport("json", [omittedUnderflowHit], {
        ...baseContext,
        scope: "filtered",
        filterSummary: "Filtered by chr3",
        hasValidSe: true,
      }).text,
    );
    expect(filteredOnlyUnderflow.rows[0].se_unavailable_reason).toBe("underflow");

    // SE-free dataset (no valid SEs anywhere) keeps se_unavailable_reason as null.
    const seFreeJson = JSON.parse(
      buildTopHitsExport("json", [omittedUnderflowHit], baseContext).text,
    );
    expect(seFreeJson.rows[0].se_unavailable_reason).toBeNull();
  });

  it("handles filtered scope, completeness labels, filter_summary, and null genomeBuild", () => {
    const filteredContext: TopHitsExportContext = {
      ...baseContext,
      genomeBuild: null,
      scope: "filtered",
      filterSummary: "Filtered by “HLA-B” · excluding MHC",
    };
    const file = buildTopHitsExport("json", [makeHit()], filteredContext);
    expect(file.filename).toBe("ukb-topmed-top-hits-filtered.json");
    const body = JSON.parse(file.text);
    expect(body).toMatchObject({
      schema_version: "top-hits-export-v1",
      dataset_id: "ukb-topmed",
      release_id: "public-ukb-topmed-live-1234",
      release_kind: "live_fingerprint",
      genome_build: null,
      completeness: "filtered_from_capped",
      export_scope: "filtered",
      rows_exported: 1,
      rows_loaded: 1000,
      total_loci: 1356,
      filter_summary: "Filtered by “HLA-B” · excluding MHC",
    });

    const uncappedAll = JSON.parse(
      buildTopHitsExport("json", [makeHit()], {
        ...baseContext,
        rowsLoaded: 50,
        totalLoci: 50,
        scope: "all",
      }).text,
    );
    expect(uncappedAll.completeness).toBe("complete_supplied_list");

    const uncappedFiltered = JSON.parse(
      buildTopHitsExport("json", [makeHit()], {
        ...baseContext,
        rowsLoaded: 50,
        totalLoci: 50,
        scope: "filtered",
        filterSummary: "Filtered by chr6",
      }).text,
    );
    expect(uncappedFiltered.completeness).toBe("filtered_subset");
  });

  it("strips leading U+FEFF BOM and guards against spreadsheet formula injection while preserving numeric negatives", () => {
    const adversarial = makeHit({
      nearestGenes: ["\uFEFF=CMD()"],
      traitLabel: " \uFEFF@SUM(A1:A2)",
      category: "+1+1",
      rsids: ["-rs1"],
      beta: -0.5,
      se: 0.02,
    });
    const csv = buildTopHitsExport("csv", [adversarial], baseContext);
    const [, line] = linesOf(csv.text);
    expect(line).toContain('"\'=CMD()"');
    expect(line).toContain('"\' @SUM(A1:A2)"');
    expect(line).toContain('"\'+1+1"');
    expect(line).toContain('"\'-rs1"');
    // Numeric negative beta stays unquoted as a number.
    expect(line).toContain(",-0.5,0.02,");

    // JSON keeps raw text without spreadsheet apostrophe prefix.
    const json = JSON.parse(buildTopHitsExport("json", [adversarial], baseContext).text);
    expect(json.rows[0].nearest_genes).toBe("\uFEFF=CMD()");
    expect(json.rows[0].category).toBe("+1+1");
  });

  it("handles non-finite numeric fields without throwing and sanitizes adversarial dataset IDs in filenames", () => {
    const nonFinite = makeHit({
      beta: Number.NaN,
      se: Number.POSITIVE_INFINITY,
      af: Number.NaN,
      maf: null,
      numSignificantInPeak: Number.NaN,
      category: null,
    });
    const file = buildTopHitsExport("csv", [nonFinite], {
      ...baseContext,
      datasetId: "../../etc/passwd..topmed",
    });
    expect(file.filename).not.toContain("..");
    expect(file.filename).not.toMatch(/[/\\]/);
    expect(file.metadataFile?.filename).not.toContain("..");
    const [, line] = linesOf(file.text);
    // pval=1e-20, pval_at_floor=false, beta=(blank), se=(blank), se_unavailable_reason=invalid, af/maf/sig=(blank)
    expect(line).toContain(",1e-20,false,,,invalid,,,,");
  });

  it("re-exports saveFile and triggers a browser download", () => {
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:top-hits");
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      const file = buildTopHitsProvenanceExport([makeHit()], baseContext);
      saveFile(file);
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(click).toHaveBeenCalledTimes(1);
    } finally {
      createObjectURL.mockRestore();
      click.mockRestore();
    }
  });
});
