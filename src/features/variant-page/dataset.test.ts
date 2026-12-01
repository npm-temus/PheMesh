import { describe, expect, it } from "vitest";
import {
  decodeVariantPayload,
  encodeVariantPayload,
  VARIANT_PAYLOAD_VERSION,
  type VariantDatasetPayload,
} from "@/features/variant-page/dataset";
import { makeRow, singleAncestryRows, smallRows, syntheticRows } from "@/features/variant-page/test-fixtures";
import { SAMPLE_ANCESTRIES, SAMPLE_ANCESTRY_IDS as ANCESTRIES, SECOND_RELEASE_ANCESTRIES } from "@/lib/ancestry-fixtures";

describe("variant payload", () => {
  it("round-trips every supplied number exactly, including nulls and tiny p-values", () => {
    const rows = [
      makeRow("x", "Cat", {
        "all-mega": { pval: 9.75e-253, beta: -1.2e-4, se: null, af: 0.5, maf: 0.5 },
        srilanka: { pval: 0, beta: 0, se: 0.1, af: 1e-5, maf: 1e-5 },
      }, "X label"),
    ];
    const { rows: decoded } = decodeVariantPayload(encodeVariantPayload(rows, SAMPLE_ANCESTRIES));
    expect(decoded).toHaveLength(1);
    expect(decoded[0].stats["all-mega"]).toEqual({
      pval: 9.75e-253, beta: -1.2e-4, se: null, af: 0.5, maf: 0.5, num_samples: null,
    });
    expect(decoded[0].stats.srilanka.pval).toBe(0);
    expect(decoded[0].stats.pakistan.pval).toBeNull();
    expect(decoded[0].trait_label).toBe("X label");
    expect(decoded[0].num_ancestries_tested).toBe(2);
  });

  it("keeps ancestry slots in the order of the ancestries it was given", () => {
    const payload = encodeVariantPayload(smallRows(), SAMPLE_ANCESTRIES);
    expect(payload.p).toHaveLength(ANCESTRIES.length);
    const slot = ANCESTRIES.indexOf("bangladesh");
    expect(payload.p[slot][0]).toBe(4e-6);
  });

  it("keeps source AF and independently supplied MAF distinct through JSON", () => {
    const rows = [makeRow("x", "Cat", {
      "all-mega": { pval: 0.1, af: 0.9, maf: 0.07 },
      bangladesh: { pval: 0.2, af: 0.9, maf: null },
      srilanka: { pval: 0.3, af: null, maf: 0.2 },
    })];
    const payload = JSON.parse(JSON.stringify(encodeVariantPayload(rows, SAMPLE_ANCESTRIES)));
    const stat = decodeVariantPayload(payload).rows[0].stats;
    expect(stat["all-mega"]).toMatchObject({ af: 0.9, maf: 0.07 });
    expect(stat.bangladesh).toMatchObject({ af: 0.9, maf: null });
    expect(stat.srilanka).toMatchObject({ af: null, maf: 0.2 });
  });

  it("preserves supplied annotations and phenotype-specific sample sizes through JSON", () => {
    const rows = [
      { ...makeRow("a", "C", { "all-mega": { pval: 0.01, num_samples: 4321 }, bangladesh: { pval: 0.2, num_samples: 0 } }), gene_name: "HBB", consequence: "missense_variant" },
      { ...makeRow("b", "C", { "all-mega": { pval: 0.1, num_samples: 9021 } }), consequence: "intron_variant" },
    ];
    const payload = JSON.parse(JSON.stringify(encodeVariantPayload(rows, SAMPLE_ANCESTRIES)));
    expect(decodeVariantPayload(payload).rows).toEqual(rows);
  });

  it("preserves supplied case and control counts through JSON, including zero", () => {
    const rows = [
      makeRow("a", "C", {
        "all-mega": { pval: 0.01, num_samples: 4321, num_cases: 1200, num_controls: 3121 },
        bangladesh: { pval: 0.2, num_samples: 500, num_cases: 0, num_controls: 500 },
      }),
      makeRow("b", "C", {
        "all-mega": { pval: 0.1, num_samples: 9021 },
      }),
    ];
    const encoded = encodeVariantPayload(rows, SAMPLE_ANCESTRIES);
    expect(encoded.numCases).toBeDefined();
    expect(encoded.numControls).toBeDefined();
    const decoded = decodeVariantPayload(JSON.parse(JSON.stringify(encoded))).rows;
    expect(decoded[0].stats["all-mega"]).toMatchObject({ num_samples: 4321, num_cases: 1200, num_controls: 3121 });
    expect(decoded[0].stats.bangladesh).toMatchObject({ num_samples: 500, num_cases: 0, num_controls: 500 });
    expect(decoded[0].stats.pakistan).toMatchObject({ num_samples: null, num_cases: null, num_controls: null });
    expect(decoded[1].stats["all-mega"]).toMatchObject({ num_samples: 9021, num_cases: null, num_controls: null });
  });

  it("omits wholly missing optional columns and decodes them as missing", () => {
    const payload = encodeVariantPayload(smallRows(), SAMPLE_ANCESTRIES);
    expect(payload).not.toHaveProperty("genes");
    expect(payload).not.toHaveProperty("consequences");
    expect(payload).not.toHaveProperty("numSamples");
    expect(payload).not.toHaveProperty("numCases");
    expect(payload).not.toHaveProperty("numControls");
    expect(payload).not.toHaveProperty("sourceTests");
    expect(payload).not.toHaveProperty("sourceTest");
    expect(decodeVariantPayload(payload).rows.every((row) => row.consequence === null && row.gene_name === null)).toBe(true);
  });

  it("round-trips supplied sourceTest labels compactly through JSON", () => {
    const rows = [
      makeRow("a", "C", {
        "all-mega": { pval: 1e-8, sourceTest: "ADD-CONDTL" },
        bangladesh: { pval: 0.2, sourceTest: "ADD" },
      }),
    ];
    const encoded = encodeVariantPayload(rows, SAMPLE_ANCESTRIES);
    expect(encoded.sourceTests).toEqual(["ADD-CONDTL", "ADD"]);
    const decoded = decodeVariantPayload(JSON.parse(JSON.stringify(encoded))).rows;
    expect(decoded[0].stats["all-mega"].sourceTest).toBe("ADD-CONDTL");
    expect(decoded[0].stats.bangladesh.sourceTest).toBe("ADD");
    expect(decoded[0].stats.pakistan.sourceTest).toBeUndefined();
  });

  it("carries its own ancestries, so the reader needs no list of its own to read the columns", () => {
    const payload = encodeVariantPayload(smallRows(), SAMPLE_ANCESTRIES);
    expect(payload.ancestries).toEqual(SAMPLE_ANCESTRIES);
    expect(decodeVariantPayload(payload).ancestries).toEqual(SAMPLE_ANCESTRIES);
  });

  it("is not tied to the sample's strata: a release with other ancestries round-trips under its own names", () => {
    const rows = [
      makeRow("x", "Cat", {}, "X"),
    ].map((row) => ({
      ...row,
      stats: {
        chinese: { pval: 1e-9, beta: 0.2, se: 0.03, af: 0.3, maf: 0.3, num_samples: null },
        malay: { pval: null, beta: null, se: null, af: null, maf: null, num_samples: null },
        indian: { pval: 0.2, beta: -0.1, se: 0.1, af: 0.1, maf: 0.1, num_samples: null },
        trans: { pval: 1e-12, beta: 0.15, se: 0.02, af: 0.25, maf: 0.25, num_samples: null },
      },
    }));
    const payload = encodeVariantPayload(rows, SECOND_RELEASE_ANCESTRIES);
    expect(payload.p).toHaveLength(4);
    expect(payload.ancestries.map((a) => a.id)).toEqual(["chinese", "malay", "indian", "trans"]);
    const { rows: decoded, ancestries } = decodeVariantPayload(payload);
    expect(ancestries).toEqual(SECOND_RELEASE_ANCESTRIES);
    expect(Object.keys(decoded[0].stats)).toEqual(["chinese", "malay", "indian", "trans"]);
    expect(decoded[0].stats.trans.pval).toBe(1e-12);
    expect(decoded[0].stats.malay.pval).toBeNull();
    expect(decoded[0].num_ancestries_tested).toBe(3);
  });

  it("refuses a row that has no stats for an ancestry the payload names", () => {
    expect(() => encodeVariantPayload([makeRow("t", "C", { "all-mega": { pval: 0.1 } })], [
      ...SAMPLE_ANCESTRIES,
      { id: "nepal", label: "Nepal", color: "#0f8b8d", pooled: false },
    ])).toThrow(/no stats for nepal/);
  });

  it("drops a label that only repeats the trait code, and a missing category stays missing", () => {
    const payload = encodeVariantPayload([
      makeRow("same", null, { "all-mega": { pval: 0.1 } }, "same"),
      makeRow("blank", "  ", { "all-mega": { pval: 0.1 } }, "  "),
    ], SAMPLE_ANCESTRIES);
    expect(payload.labels).toEqual([null, null]);
    expect(payload.category).toEqual([-1, -1]);
    expect(decodeVariantPayload(payload).rows.map((row) => row.category)).toEqual([null, null]);
  });

  it("rejects values the family rules would throw on, in EVERY ancestry, before they reach the client", () => {
    for (const bad of [1.5, -0.1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => encodeVariantPayload([makeRow("t", "C", { srilanka: { pval: bad } })], SAMPLE_ANCESTRIES)).toThrow(TypeError);
    }
    expect(() => encodeVariantPayload([
      makeRow("t", "C", { pakistan: { pval: 0.1, beta: Number.POSITIVE_INFINITY } }),
    ], SAMPLE_ANCESTRIES)).toThrow(/beta/);
    for (const bad of [-0.01, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => encodeVariantPayload([
        makeRow("t", "C", { pakistan: { pval: 0.1, se: bad } }),
      ], SAMPLE_ANCESTRIES)).toThrow(/se/);
    }
    expect(encodeVariantPayload([
      makeRow("t", "C", { pakistan: { pval: 0.1, se: 0 } }),
    ], SAMPLE_ANCESTRIES).se[ANCESTRIES.indexOf("pakistan")][0]).toBe(0);
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => encodeVariantPayload([
        makeRow("t", "C", { pakistan: { num_samples: bad } }),
      ], SAMPLE_ANCESTRIES)).toThrow(/num_samples/);
      expect(() => encodeVariantPayload([
        makeRow("t", "C", { pakistan: { num_cases: bad } }),
      ], SAMPLE_ANCESTRIES)).toThrow(/num_cases/);
      expect(() => encodeVariantPayload([
        makeRow("t", "C", { pakistan: { num_controls: bad } }),
      ], SAMPLE_ANCESTRIES)).toThrow(/num_controls/);
    }
  });

  it("rejects duplicate traits", () => {
    expect(() => encodeVariantPayload([
      makeRow("dup", "C", { "all-mega": { pval: 0.1 } }),
      makeRow("dup", "C", { "all-mega": { pval: 0.2 } }),
    ], SAMPLE_ANCESTRIES)).toThrow(/duplicate/);
  });

  it("rejects an unknown payload version", () => {
    const payload = { ...encodeVariantPayload(singleAncestryRows(), SAMPLE_ANCESTRIES), version: 99 } as unknown as VariantDatasetPayload;
    expect(() => decodeVariantPayload(payload)).toThrow(/version/);
    // v1 assumed the four sample strata and carried no list of its own; a reader must not guess at one.
    const v1 = { ...encodeVariantPayload(singleAncestryRows(), SAMPLE_ANCESTRIES), version: 1 } as unknown as VariantDatasetPayload;
    expect(() => decodeVariantPayload(v1)).toThrow(/version 1/);
    expect(VARIANT_PAYLOAD_VERSION).toBe(3);
  });

  it("is materially smaller than the raw rows at the 10,000-trait cap", () => {
    const rows = syntheticRows(10_000);
    const compact = JSON.stringify(encodeVariantPayload(rows, SAMPLE_ANCESTRIES)).length;
    const raw = JSON.stringify(rows).length;
    // Measured 2026-10-07 on 3-significant-figure values (the source's own
    // precision): raw rows 5.32 MB, columns 1.65 MB (264 KB gzipped). The ceilings
    // leave ~10% headroom so a regression in the wire format shows up here, and
    // they are the figure to compare with the 1.5-2.2 MB the phenotype pages ship.
    expect(compact).toBeLessThan(raw * 0.36);
    expect(compact).toBeLessThan(1_800_000);
  });
});
