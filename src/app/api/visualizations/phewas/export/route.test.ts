import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/visualizations/phewas/export/route";
import { makeRow, smallRows, syntheticRows } from "@/features/variant-page/test-fixtures";
import { SAMPLE_ANCESTRIES } from "@/lib/ancestry-fixtures";
import { phewasResultSnapshot } from "@/lib/pheweb/result-snapshots";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import type { PhewasSourceResult } from "@/lib/pheweb/phewas";

/**
 * The variant page's Export button asks for a file of EVERY phenotype with a result in any
 * ancestry, with each ancestry's own Bonferroni threshold recorded. These tests drive the
 * real route handler with the source and the release stubbed, so what is asserted is the file
 * a reader would actually get.
 */
const source = vi.hoisted(() => ({ current: null as unknown as PhewasSourceResult }));

vi.mock("@/lib/pheweb/phewas", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pheweb/phewas")>()),
  variantPhewasSource: async () => source.current,
}));
vi.mock("@/features/visualizations-next/phewas/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/visualizations-next/phewas/server")>()),
  getPhewasReleaseMetadata: async () => ({ releaseId: "rel-test-1", sourceVersion: "pheweb-series-row-v1" }),
}));
vi.mock("@/lib/pheweb/queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pheweb/queries")>()),
  getReleaseId: () => "rel-test-1",
}));

const VARIANT = "16:53767042:T:C";
const variant = { variant_id: VARIANT, chrom: "16", pos: 53767042, ref: "T", alt: "C", gene_name: null, consequence: null, rsids: [] };

function ask(query: Record<string, string> = {}) {
  const snapshot = source.current.status === "ready" ? phewasResultSnapshot(getLocalDataset(), source.current).snapshotId : "snapshot-unavailable";
  const params = new URLSearchParams({ snapshot, format: "json", scope: "exact_eligible_rows", release: "rel-test-1", variant: VARIANT, ...query });
  return GET(new NextRequest(`http://localhost/api/visualizations/phewas/export?${params}`));
}

type Exported = {
  metadata: {
    normalizedState: Record<string, unknown>;
    content: { rowCount: number; rowLimit: number };
    scientificParameters: { hypothesisFamily: string; panels: { ancestry: string; denominator: number; threshold: number }[] };
    visualization: {
      provenance: { ancestry: string };
      thresholds: { id: string; denominator: number }[];
      counts: Record<string, number>;
      aggregation: { kind: string };
      warnings: { code: string }[];
    };
  };
  rows: Record<string, string | number | boolean | null>[];
};

beforeEach(() => {
  source.current = { status: "ready", variant, rows: smallRows(), ancestries: SAMPLE_ANCESTRIES };
});

describe("the export", () => {
  it("holds every supplied result for every phenotype that has one anywhere", async () => {
    const response = await ask();
    expect(response.status).toBe(200);
    const body = await response.json() as Exported;
    // 6 all-mega + 4 bangladesh + 1 pakistan + 1 srilanka.
    expect(body.rows).toHaveLength(12);
    expect(body.metadata.content.rowCount).toBe(12);
    const pairs = new Set(body.rows.map((row) => `${row.ancestry}:${row.trait}`));
    expect(pairs.size).toBe(12);
    // ldl and mystery were tested in ONE ancestry only, and are in the file all the same.
    expect(body.rows.filter((row) => row.trait === "ldl").map((row) => row.ancestry)).toEqual(["all-mega"]);
    expect(body.rows.some((row) => row.trait === "mystery")).toBe(true);
  });

  it("records each ancestry's own denominator and threshold, the same ones the page uses", async () => {
    const { metadata } = await (await ask()).json() as Exported;
    expect(metadata.scientificParameters.panels.map((p) => [p.ancestry, p.denominator, p.threshold])).toEqual([
      ["all-mega", 6, 0.05 / 6],
      ["bangladesh", 4, 0.05 / 4],
      ["pakistan", 1, 0.05],
      ["srilanka", 1, 0.05],
    ]);
    expect(metadata.visualization.thresholds.map((t) => [t.id, t.denominator])).toEqual([
      ["bonferroni-all-mega", 6], ["bonferroni-bangladesh", 4], ["bonferroni-pakistan", 1], ["bonferroni-srilanka", 1],
    ]);
  });

  it("describes itself: the whole variant, not about one ancestry", async () => {
    const { metadata } = await (await ask()).json() as Exported;
    expect(metadata.normalizedState).toEqual({ variant: VARIANT });
    expect(metadata.scientificParameters.hypothesisFamily).toMatch(/at least one ancestry/);
    expect(metadata.visualization.provenance.ancestry).toBe("multiple (unpooled panels)");
  });

  it("counts every result as included and displayed, and aggregates none, whatever the variant's size", async () => {
    // The file is of every row, so a count of "displayed" or "aggregated" results would describe a chart nobody drew.
    for (const [rows, count] of [[smallRows(), 12], [syntheticRows(5_000), null]] as const) {
      source.current = { status: "ready", variant, rows, ancestries: SAMPLE_ANCESTRIES };
      const body = await (await ask()).json() as Exported;
      const exact = count ?? body.rows.length;
      expect(body.rows.length).toBe(exact);
      expect(body.metadata.visualization.counts).toEqual({ tested: exact, eligible: exact, included: exact, displayed: exact, aggregated: 0 });
      expect(body.metadata.visualization.aggregation.kind).toBe("none");
    }
  });

  it("warns when a result is at the p-value floor, and only then", async () => {
    expect((await (await ask()).json() as Exported).metadata.visualization.warnings).toEqual([]);
    source.current = { status: "ready", variant, rows: [...smallRows(), makeRow("floored", "Lipids", { "all-mega": { pval: 0, beta: 0.1, se: 0.01, af: 0.2, maf: 0.2 } })], ancestries: SAMPLE_ANCESTRIES };
    const body = await (await ask()).json() as Exported;
    expect(body.metadata.visualization.warnings.map((warning) => warning.code)).toEqual(["p_value_floor"]);
    expect(body.rows.find((row) => row.trait === "floored")).toMatchObject({ pval: 0, neg_log10_p: 323, at_or_below_p_value_floor: true });
  });

  it("names the file for the whole variant", async () => {
    const response = await ask({ format: "csv" });
    expect(response.headers.get("Content-Disposition")).toMatch(/16-53767042-T-C-phewas-all\.csv/);
    expect(response.headers.get("Content-Type")).toMatch(/text\/csv/);
    const lines = (await response.text()).trim().split("\n");
    expect(lines).toHaveLength(1 + 12);
    expect(lines[0]).toMatch(/\bvariant_id,chrom,pos,ref,alt,trait,.*\bnum_cases,num_controls\b/);
    expect(lines[1]).toContain(`${VARIANT},16,53767042,T,C,`);
  });

  it("allows as many rows as four ancestries can produce", async () => {
    // 5,000 phenotypes at the fixture's coverage is ~14,000 results, and the source cap of 10,000 phenotypes can reach 40,000.
    source.current = { status: "ready", variant, rows: syntheticRows(5_000), ancestries: SAMPLE_ANCESTRIES };
    const response = await ask();
    expect(response.status).toBe(200);
    const body = await response.json() as Exported;
    expect(body.rows.length).toBeGreaterThan(10_000);
    expect(body.metadata.content.rowLimit).toBe(40_000);
  });

  it("is answered for a variant with results in one ancestry only", async () => {
    source.current = { status: "ready", variant, rows: smallRows().map((row) => ({ ...row, stats: { ...row.stats, bangladesh: { ...row.stats.bangladesh, pval: null }, pakistan: { ...row.stats.pakistan, pval: null }, srilanka: { ...row.stats.srilanka, pval: null } } })), ancestries: SAMPLE_ANCESTRIES };
    const body = await (await ask()).json() as Exported;
    expect(body.rows).toHaveLength(6);
    expect(body.metadata.scientificParameters.panels.map((p) => p.ancestry)).toEqual(["all-mega"]);
  });
});

describe("a link from the earlier page", () => {
  it.each([
    ["an ancestry", { ancestry: "bangladesh" }],
    ["a mode", { mode: "all" }],
    ["one ancestry's family", { mode: "single", ancestry: "bangladesh" }],
    ["the comparable subset", { mode: "compare", ancestry: "all-mega" }],
    ["a focus", { focus: "bmi" }],
  ])("is refused when it asks for %s, not answered with a different file", async (_label, query) => {
    const response = await ask(query);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ status: "error", code: "invalid_request" });
  });
});

describe("refusals", () => {
  it("refuses a changed scientific result even while its release label stays the same", async () => {
    const expected = phewasResultSnapshot(getLocalDataset(), source.current as Extract<PhewasSourceResult, { status: "ready" }>).snapshotId;
    source.current = { status: "ready", variant, rows: [...smallRows(), makeRow("new", "New", { "all-mega": { pval: 0.01 } })], ancestries: SAMPLE_ANCESTRIES };
    const response = await ask({ snapshot: expected });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "snapshot_mismatch" });
  });
  it("refuses a file for a release other than the one being served", async () => {
    const response = await ask({ release: "rel-other" });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "release_mismatch" });
  });

  it("refuses when the source returned a different variant than was asked for", async () => {
    source.current = { status: "ready", variant: { ...variant, pos: 1 }, rows: smallRows(), ancestries: SAMPLE_ANCESTRIES };
    expect((await ask()).status).toBe(422);
  });

  it("refuses when the source is not ready", async () => {
    source.current = { status: "variant_not_found" };
    expect((await ask()).status).toBe(422);
    source.current = { status: "source_invalid" };
    const invalid = await ask();
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toMatchObject({ code: "source_invalid" });
  });

  it("refuses a source that cannot be a family: a phenotype twice, or a p-value outside 0..1", async () => {
    source.current = { status: "ready", variant, rows: [...smallRows(), smallRows()[0]], ancestries: SAMPLE_ANCESTRIES };
    expect((await ask()).status).toBe(422);
    source.current = { status: "ready", variant, rows: [makeRow("bad", "C", { "all-mega": { pval: 2 } })], ancestries: SAMPLE_ANCESTRIES };
    expect((await ask()).status).toBe(422);
  });
});
