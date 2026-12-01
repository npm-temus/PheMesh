import { describe, expect, it, vi } from "vitest";
import { buildLociExport, buildLociProvenanceExport, saveFile } from "@/features/phenotype-page/loci-export";
import { LOCI, locus } from "@/features/phenotype-page/test-fixtures";

const context = { genomeBuild: "GRCh38", trait: "fan31_bmi", ancestry: "all-mega", releaseId: "rel-abc", total: 118, datasetId: "local", snapshotId: "snapshot-test", releaseKind: "live_fingerprint", scope: "exact_eligible_rows", sources: [], cap: 200 } as const;
const SCIENCE_HEADER = "variant_id,chrom,pos,ref,alt,rsids,nearest_genes,ancestry,pval,pval_at_floor,beta,se,af,maf,sig_in_locus,consequence,case_af,control_af";
const HEADER = `${SCIENCE_HEADER},dataset_id,release_id,release_kind,snapshot_id,genome_build,trait,export_scope,completeness,total_candidate_loci,rows_supplied,genome_wide_threshold,candidate_threshold`;
const metadataCells = (rows: number, separator = ",") => ["local", "rel-abc", "live_fingerprint", "snapshot-test", "GRCh38", "fan31_bmi", "exact_eligible_rows", "capped", "118", String(rows), "5e-8", "0.000001"].join(separator);

/** The shared encoder ends every line with CRLF, the last one included, so a bare split would leave an empty tail. */
function linesOf(text: string): string[] {
  expect(text.endsWith("\r\n")).toBe(true);
  return text.slice(0, -2).split("\r\n");
}

/** The data line of a one-locus export whose only gene is `gene`. */
const lineWithGene = (gene: string, format: "csv" | "tsv"): string =>
  linesOf(buildLociExport(format, [locus({ id: "1:5:A:C", p: 1e-8, genes: [gene] })], context).text)[1];

/** That same line as the encoder should write it, given the text of the gene's cell. */
const expectedLine = (geneCell: string, separator: string): string =>
  ["1:5:A:C", "1", "5", "A", "C", "", geneCell, "all-mega", "1e-8", "false", "0.1", "0.01", "0.2", "0.2", "1", "", "", ""].join(separator) + separator + metadataCells(1, separator);

describe("buildLociExport", () => {
  it("keeps an empty delimited file citable through its accompanying manifest", () => {
    const file = buildLociExport("csv", [], context);
    expect(linesOf(file.text)).toEqual([HEADER]);
    expect(file.metadataFile?.filename).toBe("fan31_bmi-all-mega-candidate-loci.metadata.json");
    expect(JSON.parse(file.metadataFile!.text)).toMatchObject({ dataset_id: "local", release_id: "rel-abc", snapshot_id: "snapshot-test", rows_supplied: 0, total_candidate_loci: 118,
      completeness: "capped", thresholds: { genome_wide: 5e-8, candidate: 1e-6 } });
  });

  it("writes every locus it was given, with a header, one row each", () => {
    const { text, filename, mime } = buildLociExport("csv", LOCI, context);
    const lines = linesOf(text);
    expect(lines).toHaveLength(LOCI.length + 1);
    expect(lines[0]).toBe(HEADER);
    expect(filename).toBe("fan31_bmi-all-mega-candidate-loci.csv");
    expect(mime).toBe("text/csv");
  });

  it("joins several genes with a semicolon, so a comma never splits a cell", () => {
    expect(buildLociExport("csv", LOCI, context).text).toContain("APOA5;ZPR1");
  });

  it("quotes a value that contains the separator, and leaves a missing value empty", () => {
    const text = buildLociExport("csv", [locus({ id: "1:5:A:C", p: 1e-8, genes: ["A,B"], maf: null })], context).text;
    expect(linesOf(text)[1]).toBe(`1:5:A:C,1,5,A,C,,"A,B",all-mega,1e-8,false,0.1,0.01,0.2,,1,,,,${metadataCells(1)}`);
  });

  it("writes tabs for the TSV form", () => {
    const { text, mime, filename } = buildLociExport("tsv", LOCI, context);
    expect(linesOf(text)[0].split("\t")).toHaveLength(30);
    expect(mime).toBe("text/tab-separated-values");
    expect(filename.endsWith(".tsv")).toBe(true);
  });

  it("includes consequence, case_af, and control_af in CSV, TSV, and JSON exports", () => {
    const annotated = locus({
      id: "6:31321100:T:C",
      p: 1e-12,
      genes: ["HLA-B"],
      consequence: "missense_variant",
      caseAf: 0.42,
      controlAf: 0.14,
    });
    const csvLine = linesOf(buildLociExport("csv", [annotated], context).text)[1];
    expect(csvLine).toContain(",1,missense_variant,0.42,0.14,");

    const tsvLine = linesOf(buildLociExport("tsv", [annotated], context).text)[1];
    expect(tsvLine).toContain("\t1\tmissense_variant\t0.42\t0.14\t");

    const jsonRow = JSON.parse(buildLociExport("json", [annotated], context).text).rows[0];
    expect(jsonRow).toMatchObject({
      consequence: "missense_variant",
      case_af: 0.42,
      control_af: 0.14,
    });
  });

  it("quotes a value that contains a tab in the TSV form", () => {
    expect(lineWithGene("A\tB", "tsv")).toBe(expectedLine('"A\tB"', "\t"));
  });

  it("marks a p-value at the floor, since 0 is not an observed value", () => {
    const floor = locus({ id: "11:5226943:C:T", p: 0 });
    const row = JSON.parse(buildLociExport("json", [floor], context).text).rows[0];
    expect(row).toMatchObject({ pval: 0, pval_at_floor: true });
  });

  it("makes the JSON file citable on its own: release, build, thresholds and the cap", () => {
    const body = JSON.parse(buildLociExport("json", LOCI, context).text);
    expect(body).toMatchObject({
      release: "rel-abc",
      genome_build: "GRCh38",
      trait: "fan31_bmi",
      ancestry: "all-mega",
      thresholds: { genome_wide: 5e-8, candidate: 1e-6 },
      total_candidate_loci: 118,
      rows_supplied: LOCI.length,
    });
  });

  it("labels GRCh37 exports with their supplied build while preserving source coordinates and frequencies", () => {
    const supplied = locus({ id: "11:5248232:T:A", p: 1e-8, af: 0.981, maf: 0.019 });
    const body = JSON.parse(buildLociExport("json", [supplied], { ...context, genomeBuild: "GRCh37" }).text);
    expect(body.genome_build).toBe("GRCh37");
    expect(body.rows).toHaveLength(1);
    expect(body.rows[0]).toMatchObject({
      variant_id: "11:5248232:T:A",
      chrom: "11",
      pos: 5248232,
      ref: "T",
      alt: "A",
      af: 0.981,
      maf: 0.019,
    });
  });

  it("keeps a filename safe for a trait with spaces or slashes", () => {
    expect(buildLociExport("csv", LOCI, { ...context, trait: "Type 2/diabetes" }).filename).toBe("Type_2_diabetes-all-mega-candidate-loci.csv");
  });

  it("disallows '..' sequences and bounds filename length for long or adversarial trait names", () => {
    const traversal = buildLociExport("csv", LOCI, { ...context, trait: "../../etc/passwd..test" });
    expect(traversal.filename).not.toContain("..");
    expect(traversal.filename).not.toMatch(/[/\\]/);
    expect(traversal.metadataFile?.filename).not.toContain("..");

    const huge = buildLociExport("csv", LOCI, { ...context, trait: "long_trait_".repeat(40) });
    expect(huge.filename.length).toBeLessThanOrEqual(200);
    expect(huge.metadataFile!.filename.length).toBeLessThanOrEqual(200);
  });
});

describe("the delimited exports use the site's shared encoder", () => {
  it("ends every line with CRLF and has no other line break", () => {
    for (const format of ["csv", "tsv"] as const) {
      const { text } = buildLociExport(format, LOCI, context);
      expect(text.endsWith("\r\n")).toBe(true);
      expect(text.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
    }
  });

  it("changes nothing but the line endings for ordinary rows, booleans and blanks included", () => {
    const fixtures = [LOCI[0], { ...LOCI[2], af: 0.2 }, { ...LOCI[3], af: 0.2 }, locus({ id: "11:5226943:C:T", p: 0, genes: ["HBB"], rsids: ["rs334", "rs1"] })];
    // Captured from the exporter this replaced, which wrote LF and no final newline.
    const before = [
      HEADER,
      "5:154176115:A:T,5,154176115,A,T,rs1,POC5,all-mega,1.09e-19,false,-0.1377,0.0147,0.981,0.019,2,,,",
      "11:117649835:A:G,11,117649835,A,G,,APOA5;ZPR1,all-mega,5e-9,false,0.1,0.01,0.2,0.162,1,,,",
      "19:41046952:A:AC,19,41046952,A,AC,,POMC,all-mega,4e-7,false,,,0.2,,1,,,",
      "11:5226943:C:T,11,5226943,C,T,rs334;rs1,HBB,all-mega,0,true,0.1,0.01,0.2,0.2,1,,,",
    ];
    expect(buildLociExport("csv", fixtures, context).text).toBe(`${before.map((line, index) => index === 0 ? line : `${line},${metadataCells(fixtures.length)}`).join("\r\n")}\r\n`);
    expect(buildLociExport("tsv", fixtures, context).text).toBe(`${before.map((line, index) => (index === 0 ? line : `${line},${metadataCells(fixtures.length)}`).replaceAll(",", "\t")).join("\r\n")}\r\n`);
  });

  it.each(["=cmd", "+1", "-x", "@y", "\tx", "\rx"])("guards the gene %j, which a spreadsheet would run as a formula", (gene) => {
    // A leading apostrophe inside quotes: the spreadsheet shows the text and never evaluates it.
    expect(lineWithGene(gene, "csv")).toBe(expectedLine(`"'${gene}"`, ","));
    expect(lineWithGene(gene, "tsv")).toBe(expectedLine(`"'${gene}"`, "\t"));
  });

  it.each(["\uFEFF=cmd", "\uFEFF\uFEFF+1", "\uFEFF-x", " \uFEFF@y"])("strips leading U+FEFF (BOM) before the formula-injection guard for %j", (gene) => {
    const stripped = gene.replace(/^[\uFEFF ]+/u, (prefix) => prefix.replaceAll("\uFEFF", ""));
    expect(lineWithGene(gene, "csv")).toBe(expectedLine(`"'${stripped}"`, ","));
    expect(lineWithGene(gene, "tsv")).toBe(expectedLine(`"'${stripped}"`, "\t"));
  });

  it("guards any text column, not only genes", () => {
    const text = buildLociExport("csv", [locus({ id: "1:5:A:C", p: 1e-8, rsids: ["=rs1"] })], context).text;
    expect(linesOf(text)[1]).toContain(',"\'=rs1",');
  });

  it("leaves a gene alone when the character is not its first", () => {
    expect(lineWithGene("HLA-B", "csv")).toBe(expectedLine("HLA-B", ","));
    expect(lineWithGene("A=B", "csv")).toBe(expectedLine("A=B", ","));
  });

  it("keeps a negative number a number rather than quoting it as text", () => {
    const line = linesOf(buildLociExport("csv", [locus({ id: "1:5:A:C", p: 1e-8, beta: -0.5, se: 0.02 })], context).text)[1];
    expect(line).toContain(",-0.5,0.02,");
    expect(line).not.toContain("\"'");
    expect(buildLociExport("csv", LOCI, context).text).toContain(",-0.1377,0.0147,");
  });

  it("writes a number that is not finite as an empty cell instead of failing the download", () => {
    const build = () => buildLociExport("csv", [locus({ id: "1:5:A:C", p: 1e-8, beta: Number.NaN, se: Number.POSITIVE_INFINITY, caseAf: Number.NaN, controlAf: Number.NEGATIVE_INFINITY })], context).text;
    expect(build).not.toThrow();
    expect(linesOf(build())[1]).toBe(`1:5:A:C,1,5,A,C,,,all-mega,1e-8,false,,,0.2,0.2,1,,,,${metadataCells(1)}`);
  });
});

describe("the JSON export", () => {
  const fixtures = [{ ...LOCI[2], af: 0.2 }, { ...LOCI[3], af: 0.2 }, locus({ id: "11:5226943:C:T", p: 0, genes: ["HBB"], rsids: ["rs334", "rs1"] })];
  const text = buildLociExport("json", fixtures, context).text;

  it("is the document it always was: the label first, then the columns in header order", () => {
    const body = JSON.parse(text);
    expect(body).toMatchObject({ schema_version: "candidate-loci-export-v2", dataset_id: "local", snapshot_id: "snapshot-test", completeness: "capped", export_scope: "exact_eligible_rows" });
    expect(Object.keys(body.rows[0])).toEqual(["label", ...SCIENCE_HEADER.split(",")]);
    expect(body.rows[1]).toEqual({
      label: "19:41,046,952 A/AC",
      variant_id: "19:41046952:A:AC",
      chrom: "19",
      pos: 41046952,
      ref: "A",
      alt: "AC",
      rsids: "",
      nearest_genes: "POMC",
      ancestry: "all-mega",
      pval: 4e-7,
      pval_at_floor: false,
      beta: null,
      se: null,
      af: 0.2,
      maf: null,
      sig_in_locus: 1,
      consequence: null,
      case_af: null,
      control_af: null,
    });
    expect(body.rows[2]).toMatchObject({ rsids: "rs334;rs1", pval: 0, pval_at_floor: true });
  });

  it("is indented one space and ends without a newline, unlike the CRLF-terminated delimited forms", () => {
    expect(text).toBe(JSON.stringify(JSON.parse(text), null, 1));
    expect(text).not.toContain("\r");
    expect(text.endsWith("\n")).toBe(false);
  });

  it("keeps a text value as it is, since JSON is data and not a spreadsheet", () => {
    const body = JSON.parse(buildLociExport("json", [locus({ id: "1:5:A:C", p: 1e-8, genes: ["=cmd"] })], context).text);
    expect(body.rows[0].nearest_genes).toBe("=cmd");
  });
});

describe("buildLociProvenanceExport & saveFile", () => {
  it("builds the standalone .metadata.json manifest matching delimited export metadataFile", () => {
    const csv = buildLociExport("csv", LOCI, context);
    const provenance = buildLociProvenanceExport(LOCI, context);
    expect(provenance).toEqual(csv.metadataFile);
    expect(provenance.filename).toBe("fan31_bmi-all-mega-candidate-loci.metadata.json");
    expect(provenance.mime).toBe("application/json");
    expect(JSON.parse(provenance.text)).toMatchObject({
      schema_version: "candidate-loci-export-v2",
      dataset_id: "local",
      release_id: "rel-abc",
      snapshot_id: "snapshot-test",
      rows_supplied: LOCI.length,
      total_candidate_loci: 118,
    });
  });

  it("triggers a browser download and announces export completion", () => {
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const events: string[] = [];
    const onExport = (event: Event) => {
      const detail = (event as CustomEvent<{ message: string; kind: string }>).detail;
      events.push(`${detail.kind}:${detail.message}`);
    };
    document.addEventListener("pheweb:visualization-export", onExport);
    try {
      const file = buildLociProvenanceExport(LOCI, context);
      saveFile(file);
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(click).toHaveBeenCalledTimes(1);
      expect(events).toEqual([`export-complete:Export complete: ${file.filename}.`]);
    } finally {
      document.removeEventListener("pheweb:visualization-export", onExport);
      createObjectURL.mockRestore();
      click.mockRestore();
    }
  });

  it("passes UTF-8 Uint8Array chunks directly to Blob on delimited downloads without decoding to string", async () => {
    let capturedBlob: Blob | null = null;
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockImplementation((obj) => {
      capturedBlob = obj as Blob;
      return "blob:csv-direct";
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const decodeSpy = vi.spyOn(TextDecoder.prototype, "decode");
    try {
      const file = buildLociExport("csv", LOCI, context);
      expect(file.chunks).toHaveLength(LOCI.length + 1);
      saveFile(file);
      expect(decodeSpy).not.toHaveBeenCalled();
      expect(capturedBlob).not.toBeNull();
      expect(capturedBlob!.type).toBe("text/csv;charset=utf-8");
      const expectedBytes = file.chunks!.reduce((sum, chunk) => sum + chunk.byteLength, 0);
      expect(capturedBlob!.size).toBe(expectedBytes);
      const blobText = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(capturedBlob!, "utf-8");
      });
      expect(blobText).toBe(file.text);
    } finally {
      decodeSpy.mockRestore();
      createObjectURL.mockRestore();
      click.mockRestore();
    }
  });
});
