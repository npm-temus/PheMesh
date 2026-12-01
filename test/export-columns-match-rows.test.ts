import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  MANHATTAN_POINT_EXPORT_COLUMNS,
  PHEWAS_EXPORT_COLUMNS,
  buildManhattanPointExportRowSet,
  buildPhewasExportRowSet,
  type ManhattanPointExportInput,
} from "@/features/visualizations-next/export/payload-row-sets";
import type { PhewasHypothesis } from "@/features/visualizations-next/phewas/contracts";

/**
 * A DECLARED EXPORT COLUMN AND AN EMITTED ROW KEY DRIFT SILENTLY, BOTH WAYS.
 *
 * `encodeDelimitedRecord` (`export/delimited.ts:46-54`) iterates the COLUMN
 * list and resolves a missing key to `null`, so:
 *
 *   - a column with no key ships as a permanently blank column, and
 *   - a key with no column is dropped from the file,
 *
 * and neither raises. `assertDelimitedColumns` checks uniqueness and charset
 * only. The two lists live in different files with nothing tying them together.
 *
 * That is not hypothetical. The PheWAS export declared eleven columns that
 * `buildPhewasExportRowSet` had stopped emitting when the source-record model
 * went away -- `association_id`, `association_record_count`,
 * `shadowed_record_count`, `source_rank`, `source_record_number`, `source_id`,
 * `source_basename`, `raw_root_relative_path`, `source_content_sha256`,
 * `has_repeated_records` and `population_af` -- so every PheWAS CSV/TSV shipped
 * with eleven blank columns. The row set's own comment said the columns "are
 * gone"; the route's literal did not get the message.
 *
 * The list now lives beside the row set as `PHEWAS_EXPORT_COLUMNS`, shared by
 * the local route and the public export. Next route modules should not grow
 * non-HTTP exports to suit a test, so the route's use of it is checked in its
 * source -- the same approach `proxy-matcher.test.ts` takes for
 * `config.matcher`, and for the same reason: the source text is the artifact
 * that ships.
 */

const testDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(testDir, "..");

const ROUTE = "src/app/api/visualizations/phewas/export/route.ts";

/** The column names the route declares, minus the shared metadata prefix. */
function declaredColumns(): string[] {
  const source = readFileSync(path.join(projectRoot, ROUTE), "utf8");
  expect(source, `${ROUTE} must declare its columns from PHEWAS_EXPORT_COLUMNS`)
    .toContain("const columns = [...EXPORT_METADATA_COLUMNS, ...PHEWAS_EXPORT_COLUMNS];");
  return [...PHEWAS_EXPORT_COLUMNS];
}

/** One hypothesis with every field populated, so no key is omitted by chance. */
const HYPOTHESIS = {
  trait: "fan8_height_value",
  traitLabel: "Body Height",
  category: "Anthropometry",
  ancestry: "all-mega",
  pval: 1.7e-99,
  q: 98.77,
  atPValueFloor: false,
  beta: 0.051,
  se: 0.0053,
  af: 0.152,
  maf: 0.152,
  numSamples: null,
  geneName: null,
  consequence: null,
} as unknown as PhewasHypothesis;

describe("PheWAS export: declared columns vs emitted row keys", () => {
  it("declares every key the row set emits, and no key it does not", () => {
    const rowSet = buildPhewasExportRowSet([HYPOTHESIS], "test-release");
    expect(rowSet.rows).toHaveLength(1);
    const emitted = Object.keys(rowSet.rows[0]);
    const declared = declaredColumns();

    // Order matters too: the header row is written from `columns`, so a
    // reordering silently relabels every cell in the file.
    expect(declared).toEqual(emitted);
  });

  it("declares none of the retired source-record or provenance columns", () => {
    const retired = [
      "association_id", "association_record_count", "shadowed_record_count",
      "source_rank", "source_record_number", "source_id", "source_basename",
      "raw_root_relative_path", "source_content_sha256", "has_repeated_records",
      "population_af",
    ];
    const declared = declaredColumns();
    for (const column of retired) {
      expect(declared, `${column} is not emitted by buildPhewasExportRowSet`)
        .not.toContain(column);
    }
  });

  /* `num_samples`, `gene_name` and `consequence` ARE emitted and ARE declared,
     even though this drop makes all three null on every row. That is the
     deliberate policy the region export states at
     `region/export/route.ts:130-134`: a declared-but-empty column is a contract
     with downstream readers, and dropping one breaks a parser more quietly than
     an empty one does. The distinction from the eleven above is that those were
     not emitted at all. */
  it("keeps the columns that are emitted but null on this data", () => {
    const declared = declaredColumns();
    for (const column of ["num_samples", "gene_name", "consequence"]) {
      expect(declared).toContain(column);
    }
  });
});

const PHENOTYPE_ROUTE = "src/app/api/visualizations/phenotype/export/route.ts";

const MANHATTAN_POINT: ManhattanPointExportInput = {
  variant_id: "6:135418916:A:G",
  chrom: "6",
  pos: 135418916,
  ref: "A",
  alt: "G",
  pval: 1.6e-132,
  neg_log10_p: 131.7959,
  pval_at_floor: false,
  beta: 0.18,
  se: 0.0072,
  af: 0.26,
  maf: 0.26,
  rsids: "rs7776054",
  gene_name: "HBS1L",
  nearest_genes: "HBS1L;MYB",
  consequence: "intergenic_variant",
  is_peak: true,
  num_significant_in_peak: 75,
};

describe("Manhattan point export: declared columns vs emitted row keys", () => {
  it("declares every key buildManhattanPointExportRowSet emits in exact order and shares MANHATTAN_POINT_EXPORT_COLUMNS with the phenotype route", () => {
    const source = readFileSync(path.join(projectRoot, PHENOTYPE_ROUTE), "utf8");
    const uses = source.match(/\?\s*MANHATTAN_POINT_EXPORT_COLUMNS/g) ?? [];
    expect(uses.length, `${PHENOTYPE_ROUTE} must use MANHATTAN_POINT_EXPORT_COLUMNS in both manhattan and filtered payloads`)
      .toBe(2);

    const rowSet = buildManhattanPointExportRowSet([MANHATTAN_POINT], "test-release", "displayed_subset");
    expect(rowSet.rows).toHaveLength(1);
    const emitted = Object.keys(rowSet.rows[0]);
    expect([...MANHATTAN_POINT_EXPORT_COLUMNS]).toEqual(emitted);
  });

  it("includes statistical and annotation columns and omits dead association_id", () => {
    for (const required of ["beta", "se", "af", "maf", "rsids", "nearest_genes", "pval_at_floor"]) {
      expect(MANHATTAN_POINT_EXPORT_COLUMNS).toContain(required);
    }
    expect(MANHATTAN_POINT_EXPORT_COLUMNS).not.toContain("association_id");
  });
});
