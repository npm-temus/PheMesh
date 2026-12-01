import { describe, expect, it } from "vitest";

import { encodeDelimitedRecord } from "@/features/visualizations-next/export/delimited";

const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

function record(
  columns: readonly string[],
  row: Readonly<Record<string, unknown>> | null,
  delimiter: "," | "\t" = ",",
): string {
  return decoder.decode(encodeDelimitedRecord(columns, row, delimiter));
}

describe("encodeDelimitedRecord formula-injection guard", () => {
  it.each([
    ["=cmd|'/c calc'!A1"],
    ["+1+1"],
    ["-2+3"],
    ["@SUM(A1)"],
    ["\t=cmd"],
    ["\r=cmd"],
    ["\n=cmd"],
    [" =cmd"],
    ["   +1+1"],
    ["  -2+3"],
    [" @SUM(A1)"],
    ["\uFEFF=cmd|'/c calc'!A1"],
    ["\uFEFF+1+1"],
    ["\uFEFF-2+3"],
    ["\uFEFF@SUM(A1)"],
    ["\uFEFF\t=cmd"],
    ["\uFEFF\r=cmd"],
    ["\uFEFF\n=cmd"],
    ["\uFEFF  =cmd"],
    [" \uFEFF +1+1"],
    ["\u00a0=cmd"],
  ])("neutralises the string cell %j", (gene_name) => {
    expect(record(["gene_name"], { gene_name })).toBe(`"'${gene_name}"\r\n`);
  });

  it("does not neutralize ordinary BOM-prefixed or multiline non-formula strings", () => {
    expect(record(["label_b"], { label_b: "\uFEFFType 2 diabetes" })).toBe("\uFEFFType 2 diabetes\r\n");
    expect(record(["label_b"], { label_b: "line1\nline2" })).toBe('"line1\nline2"\r\n');
  });

  it("keeps the apostrophe guard and the double-quote escape together", () => {
    expect(record(["consequence"], { consequence: '=1+"2"' })).toBe('"\'=1+""2"""\r\n');
  });

  it("leaves negative numeric cells untouched", () => {
    expect(record(["beta", "se"], { beta: -3.25, se: 0.5 })).toBe("-3.25,0.5\r\n");
  });

  it("leaves ordinary strings and the delimiter rule untouched", () => {
    expect(record(["label_b"], { label_b: "Type 2 diabetes" })).toBe("Type 2 diabetes\r\n");
    expect(record(["label_b"], { label_b: "a,b" })).toBe('"a,b"\r\n');
    expect(record(["label_b"], { label_b: "a,b" }, "\t")).toBe("a,b\r\n");
  });

  it("does not guard boolean or null cells", () => {
    expect(record(["is_peak", "gene_name"], { is_peak: false, gene_name: null })).toBe("false,\r\n");
  });

  it("emits the header row unguarded for the shipped column names", () => {
    expect(record(["chrom", "pos", "neg_log10_p"], null)).toBe("chrom,pos,neg_log10_p\r\n");
  });
});
