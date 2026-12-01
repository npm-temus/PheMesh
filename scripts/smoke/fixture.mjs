import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deflateRawSync, gzipSync } from "node:zlib";
import { TabixIndexedFile } from "@gmod/tabix";

export const TRAIT = "smoke_height";
export const ANCESTRY = "smoke";
export const VARIANT = "1:400:A:G";
export const REGION = "1:1-10000";
export const LABEL = "Synthetic smoke height";
export const ENCODED_GENES = ["literal%trait", "literal%2Fname", "literal/?# name"];

// Deliberately includes endpoints, a missing AF, and conflicting source MAF.
// These are synthetic records, never a sample of the mounted research data.
export const ROWS = Object.freeze([
  { pos: 100, pval: 0.01, af: 0, maf: 0, consequence: "synonymous_variant" },
  { pos: 200, pval: 1e-8, af: 0.2, maf: 0.2, consequence: "missense_variant" },
  { pos: 300, pval: 1e-7, af: 0.5, maf: 0.5, consequence: "synonymous_variant" },
  { pos: 400, pval: 1e-10, af: 0.8, maf: 0.15, consequence: "stop_gained" },
  { pos: 500, pval: 0.05, af: 1, maf: 0, consequence: "missense_variant" },
  { pos: 600, pval: 0.5, af: null, maf: 0.2, consequence: "synonymous_variant" },
]);

function bgzfBlock(bytes) {
  assert(bytes.length < 60_000, "smoke BGZF uses one small block");
  const compressed = deflateRawSync(bytes);
  const header = Buffer.from("1f8b08040000000000ff0600424302000000", "hex");
  const block = Buffer.concat([header, compressed, gzipSync(bytes).subarray(-8)]);
  block.writeUInt16LE(block.length - 1, 16);
  return block;
}

function int32(value) {
  const bytes = Buffer.alloc(4);
  bytes.writeInt32LE(value);
  return bytes;
}

function virtualOffset(offset) {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(BigInt(offset));
  return bytes;
}

/** Real single-block BGZF and TBI, using the generic 1-based position format. */
export async function writeIndexedTable(file, header, records) {
  const prefix = `#${header.join("\t")}\n`;
  const text = Buffer.from(prefix + records.map((row) => row.join("\t")).join("\n") + "\n");
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, Buffer.concat([bgzfBlock(text), bgzfBlock(Buffer.alloc(0))]));
  const names = Buffer.from("1\0");
  const index = Buffer.concat([
    Buffer.from("TBI\x01"),
    ...[1, 0, 1, 2, 2, 35, 0, names.length].map(int32),
    names,
    int32(1), int32(0), int32(1), // one root bin containing one chunk
    virtualOffset(Buffer.byteLength(prefix)), virtualOffset(text.length),
    int32(1), virtualOffset(Buffer.byteLength(prefix)), // one linear interval
    virtualOffset(0), // unplaced records
  ]);
  await fs.writeFile(`${file}.tbi`, bgzfBlock(index));
  // Verify the fixture through the actual independent reader, not our encoder.
  const reader = new TabixIndexedFile({ path: file });
  const found = [];
  await reader.getLines("1", 0, 10_000, (line) => found.push(line));
  assert.equal(found.length, records.length, `${file}: valid BGZF/TBI round trip`);
  reader.clearChunkCache();
}

function sourceRow(row) {
  return {
    chrom: "1", pos: row.pos, ref: "A", alt: "G", rsids: `rs${row.pos}`,
    nearest_genes: "SMOKE1", pval: row.pval, beta: 0.12, sebeta: 0.03,
    af: row.af, maf: row.maf, consequence: row.consequence, num_samples: 1000,
  };
}

export const PUBLIC_PHENOTYPE = Object.freeze({
  ...sourceRow(ROWS[3]), phenocode: TRAIT, phenostring: LABEL,
  category: "Synthetic traits", num_peaks: 1, secondary_num_peaks: 1,
  num_significant_in_peak: 2, peak: true,
});

export async function createLocalFixture(root, { artifactsDir = "release" } = {}) {
  const generated = path.join(root, artifactsDir);
  const writeJson = async (relative, data) => {
    const file = path.join(root, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, `${JSON.stringify(data, null, 2)}\n`);
  };
  const phenotype = { ...PUBLIC_PHENOTYPE, ancestry: ANCESTRY };
  await writeJson("dataset.json", {
    schemaVersion: 1, name: "Synthetic smoke cohort", shortName: "Smoke",
    identityStatus: "confirmed", genomeBuild: "GRCh38",
    description: "Synthetic records used only by the production smoke test.",
    provenance: "Generated from scripts/smoke/fixture.mjs; contains no research data.",
    methods: [],
  });
  await writeJson("ancestries.json", { ancestries: [{ id: ANCESTRY, label: "Smoke cohort", color: "#584199", pooled: false }] });
  await writeJson("pheno-list.json", [phenotype]);
  await writeJson(`${artifactsDir}/phenotypes.json`, [phenotype]);
  await writeJson(`${artifactsDir}/top_hits.json`, [phenotype]);
  await writeJson(`${artifactsDir}/top_hits_1k.json`, [phenotype]);
  await writeJson(`${artifactsDir}/manhattan/${TRAIT}.json`, {
    variant_bins: [], unbinned_variants: ROWS.map(row => ({ ...sourceRow(row), ...(row.pos === 400 ? { peak: true } : {}) })),
  });
  await writeJson(`${artifactsDir}/qq/${TRAIT}.json`, { overall: { count: ROWS.length, gc_lambda: { "0.5": 1 } } });
  const cells = (row) => ["1", row.pos, "A", "G", `rs${row.pos}`, "SMOKE1", row.consequence, row.pval, 0.12, 0.03, row.af ?? "NA", row.maf, 1000];
  const shared = ["chrom", "pos", "ref", "alt", "rsids", "nearest_genes", "consequence"];
  const stats = ["pval", "beta", "sebeta", "af", "maf", "num_samples"];
  await writeIndexedTable(path.join(generated, "pheno_gz", `${TRAIT}.gz`), [...shared, ...stats], ROWS.map(cells));
  await fs.mkdir(path.join(generated, "best_of_pheno"), { recursive: true });
  await fs.copyFile(path.join(generated, "pheno_gz", `${TRAIT}.gz`), path.join(generated, "best_of_pheno", TRAIT));
  await writeIndexedTable(path.join(generated, "matrix.tsv.gz"), [...shared, ...stats.map((field) => `${field}@${TRAIT}`)], ROWS.map(cells));
  await fs.mkdir(path.join(generated, "resources"), { recursive: true });
  await fs.mkdir(path.join(generated, "sites"), { recursive: true });
  await fs.writeFile(path.join(generated, "resources", "genes-v37-hg38.bed"), ["SMOKE1", ...ENCODED_GENES].map((gene) => `1\t49\t800\t${gene}\tENSG_SMOKE1\n`).join(""));
  const genes = new DatabaseSync(path.join(generated, "best-phenos-by-gene.sqlite3"));
  try {
    genes.exec("CREATE TABLE best_phenos_for_each_gene (gene TEXT PRIMARY KEY, json TEXT NOT NULL)");
    const insert = genes.prepare("INSERT INTO best_phenos_for_each_gene VALUES (?, ?)");
    for (const gene of ["SMOKE1", ...ENCODED_GENES]) insert.run(gene, JSON.stringify([phenotype]));
  } finally { genes.close(); }
  const rsids = new DatabaseSync(path.join(generated, "sites", "cpras-rsids.sqlite3"));
  try {
    rsids.exec("CREATE TABLE cpras_rsids (rsid TEXT, cpra TEXT); CREATE INDEX rsid ON cpras_rsids(rsid)");
    const insert = rsids.prepare("INSERT INTO cpras_rsids VALUES (?, ?)");
    for (const row of ROWS) insert.run(`rs${row.pos}`, `1-${row.pos}-A-G`);
  } finally { rsids.close(); }
  const aliases = new DatabaseSync(path.join(generated, "resources", "gene_aliases-v37.sqlite3"));
  try {
    aliases.exec("CREATE TABLE gene_aliases (alias TEXT PRIMARY KEY, canonicals_comma TEXT)");
    aliases.prepare("INSERT INTO gene_aliases VALUES (?, ?)").run("SMOKE", "SMOKE1");
  } finally { aliases.close(); }
  return { root, trait: TRAIT, ancestry: ANCESTRY, variant: VARIANT, region: REGION };
}
