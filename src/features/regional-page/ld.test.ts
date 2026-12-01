import { describe, expect, it } from "vitest";
import type { RegionRow } from "@/features/regional-page/contracts";
import { LD_BINS, LD_NO_DATA_COLOR, alignSignedLdColumns, joinLd, ldColor, ldLookup, toPanelVariant, type LdColumns } from "@/features/regional-page/ld";

const row = (pos: number, ref: string, alt: string): RegionRow => [pos, ref, alt, 1e-5, 0.1, 0.01, 0.2, null, null];

describe("ldColor", () => {
  it("uses five CVD-safe high-contrast LD bins and slate gray for none", () => {
    expect(ldColor(1)).toBe("#9f1239");
    expect(ldColor(0.8)).toBe("#9f1239");
    expect(ldColor(0.79)).toBe("#d95f02");
    expect(ldColor(0.6)).toBe("#d95f02");
    expect(ldColor(0.4)).toBe("#0284c7");
    expect(ldColor(0.2)).toBe("#1d4ed8");
    expect(ldColor(0.19)).toBe("#1e293b");
    expect(ldColor(0)).toBe("#1e293b");
    expect(ldColor(null)).toBe(LD_NO_DATA_COLOR);
    expect(ldColor(undefined)).toBe(LD_NO_DATA_COLOR);
    expect(ldColor(Number.NaN)).toBe(LD_NO_DATA_COLOR);
    expect(ldColor(-0.1)).toBe(LD_NO_DATA_COLOR);
    expect(ldColor(1.2)).toBe(LD_NO_DATA_COLOR);
  });

  it("lists its bins strongest first, each lower bound below the one before", () => {
    const minimums = LD_BINS.map((bin) => bin.min);
    expect(minimums).toEqual([...minimums].sort((a, b) => b - a));
    expect(new Set(LD_BINS.map((bin) => bin.color)).size).toBe(LD_BINS.length);
  });
});

describe("toPanelVariant", () => {
  it("rewrites an app variant id into the LD server's form, and its allele-swapped twin", () => {
    expect(toPanelVariant("11:5226943:C:T")).toMatchObject({ panel: "11:5226943_C/T", swapped: "11:5226943_T/C", pos: 5226943 });
    expect(toPanelVariant("X:100:AT:A")?.panel).toBe("X:100_AT/A");
  });

  it("refuses anything that is not a plain variant id", () => {
    for (const bad of ["", "rs33950507", "11:5226943", "11:5226943:C:*", "11:5226943:-:T", "chr11:5226943:C:T", "0:100:A:G", "23:100:A:G", "MT:100:A:G", "XX:100:A:G", "11:0:A:G", "11:99999999999999999:A:G"]) {
      expect(toPanelVariant(bad)).toBeNull();
    }
  });
});

describe("joinLd", () => {
  const columns = {
    variant2: ["11:100_A/G", "11:200_C/T", "11:200_C/G", "11:300_T/C", "11:400_G/A"],
    position2: [100, 200, 200, 300, 400],
    correlation: [0.91, 0.05, 0.62, null, 0.4],
  };
  const elsewhere = { pos: 999, ref: "A", alt: "C" };

  it("matches exact alleles and equal-length swapped SNV alleles, while rejecting unrelated alleles at the same position", () => {
    const { entries, matched } = joinLd(
      [row(100, "G", "A"), row(400, "T", "C"), row(400, "G", "A")],
      columns,
      elsewhere,
    );
    expect(entries).toEqual([[100, "G", "A", 0.91], [400, "G", "A", 0.4]]);
    expect(matched).toBe(2);
  });

  it("matches multiallelic rows by exact alleles regardless of row or panel arrival order", () => {
    expect(joinLd([row(200, "C", "T"), row(200, "C", "G")], columns, elsewhere).entries).toEqual([[200, "C", "T", 0.05], [200, "C", "G", 0.62]]);
    // Reversing the row order still assigns each allele its own r².
    expect(joinLd([row(200, "C", "G"), row(200, "C", "T")], columns, elsewhere).entries).toEqual([[200, "C", "G", 0.62], [200, "C", "T", 0.05]]);
  });

  it("leaves an unmatched multiallelic allele grey instead of borrowing a sibling allele's r²", () => {
    const { entries } = joinLd([row(200, "C", "A"), row(200, "C", "T"), row(200, "C", "G")], columns, elsewhere);
    expect(entries).toEqual([[200, "C", "T", 0.05], [200, "C", "G", 0.62]]);
  });

  it("matches indels on exact alleles only and never swaps unequal-length indel alleles or overlaps SNVs with indels", () => {
    const indelPanel = {
      variant2: ["11:200_CT/C", "11:250_A/AT"],
      position2: [200, 250],
      correlation: [0.73, 0.41],
    };
    const { entries } = joinLd(
      [row(200, "CT", "C"), row(200, "C", "CT"), row(200, "C", "T"), row(250, "AT", "A")],
      indelPanel,
      elsewhere,
    );
    expect(entries).toEqual([[200, "CT", "C", 0.73]]);
  });

  it("gives a position the panel does not carry no entry, rather than a guess", () => {
    expect(joinLd([row(150, "C", "A"), row(500, "A", "T")], columns, elsewhere).entries).toEqual([]);
  });

  it("skips a null r² so it plots grey instead of zero, and prefers an explicit forward null over a swapped allele", () => {
    expect(joinLd([row(300, "T", "C")], columns, elsewhere).entries).toEqual([]);
    const nullFirst = { variant2: ["11:200_C/T", "11:200_C/G"], position2: [200, 200], correlation: [null, 0.62] };
    expect(joinLd([row(200, "C", "T"), row(200, "C", "G")], nullFirst, elsewhere).entries).toEqual([[200, "C", "G", 0.62]]);
    const forwardNullWithSwapped = { variant2: ["11:200_C/T", "11:200_T/C"], position2: [200, 200], correlation: [null, 0.55] };
    expect(joinLd([row(200, "C", "T")], forwardNullWithSwapped, elsewhere).entries).toEqual([]);
  });

  it("makes the reference variant r² 1 to itself even when the server did not echo it, and not its twin", () => {
    const empty = { variant2: [], position2: [], correlation: [] };
    const { entries } = joinLd([row(555, "A", "C"), row(555, "C", "A")], empty, { pos: 555, ref: "A", alt: "C" });
    expect(entries).toEqual([[555, "A", "C", 1]]);
  });

  it("matches sibling alleles independently when the reference is echoed in the panel", () => {
    const panel = { variant2: ["11:100_A/G", "11:100_A/T"], position2: [100, 100], correlation: [0.3, 0.8] };
    const { entries } = joinLd([row(100, "A", "G"), row(100, "A", "T")], panel, { pos: 100, ref: "A", alt: "G" });
    expect(entries).toEqual([[100, "A", "G", 1], [100, "A", "T", 0.8]]);
  });

  it("matches sibling alleles when the reference was not echoed in the panel", () => {
    const panel = { variant2: ["11:100_A/T"], position2: [100], correlation: [0.8] };
    const { entries } = joinLd([row(100, "A", "G"), row(100, "A", "T")], panel, { pos: 100, ref: "A", alt: "G" });
    expect(entries).toEqual([[100, "A", "G", 1], [100, "A", "T", 0.8]]);
  });

  it("never assigns the echoed reference's r² = 1 to a multiallelic sibling regardless of row or panel order", () => {
    // Sibling appears before reference in rows while reference is echoed first in panel.
    const refFirst = { variant2: ["11:100_A/G", "11:100_A/T"], position2: [100, 100], correlation: [1, 0.2] };
    expect(joinLd([row(100, "A", "T"), row(100, "A", "G")], refFirst, { pos: 100, ref: "A", alt: "G" }).entries).toEqual([
      [100, "A", "T", 0.2],
      [100, "A", "G", 1],
    ]);

    // Reference appears first in rows while echoed second in panel.
    const refSecond = { variant2: ["11:100_A/T", "11:100_A/G"], position2: [100, 100], correlation: [0.2, 1] };
    expect(joinLd([row(100, "A", "G"), row(100, "A", "T")], refSecond, { pos: 100, ref: "A", alt: "G" }).entries).toEqual([
      [100, "A", "G", 1],
      [100, "A", "T", 0.2],
    ]);

    // Reference echoed alone in panel (sibling absent from panel): sibling gets no r² entry.
    const echoOnly = { variant2: ["11:100_A/G"], position2: [100], correlation: [1] };
    expect(joinLd([row(100, "A", "T"), row(100, "A", "G")], echoOnly, { pos: 100, ref: "A", alt: "G" }).entries).toEqual([
      [100, "A", "G", 1],
    ]);

    // Swapped-allele SNP echo is also skipped.
    const swappedEcho = { variant2: ["11:100_G/A", "11:100_A/T"], position2: [100, 100], correlation: [1, 0.35] };
    expect(joinLd([row(100, "A", "T"), row(100, "A", "G")], swappedEcho, { pos: 100, ref: "A", alt: "G" }).entries).toEqual([
      [100, "A", "T", 0.35],
      [100, "A", "G", 1],
    ]);
  });

  it("drops out-of-range r² values outside [0, 1]", () => {
    const panel = { variant2: ["11:100_A/G", "11:200_A/G", "11:300_A/G"], position2: [100, 200, 300], correlation: [-0.2, 1.5, 0.45] };
    const { entries } = joinLd([row(100, "A", "G"), row(200, "A", "G"), row(300, "A", "G")], panel, elsewhere);
    expect(entries).toEqual([[300, "A", "G", 0.45]]);
  });

  it("does not need the rows in position order", () => {
    const { entries } = joinLd([row(400, "G", "A"), row(100, "A", "G")], columns, elsewhere);
    expect(entries).toEqual([[400, "G", "A", 0.4], [100, "A", "G", 0.91]]);
  });

  it("rounds to three places and tolerates ragged columns", () => {
    const { entries } = joinLd([row(100, "A", "G")], { variant2: ["11:100_A/G", "11:101_A/G"], position2: [100], correlation: [0.123456, 0.5] }, { pos: 1, ref: "A", alt: "C" });
    expect(entries).toEqual([[100, "A", "G", 0.123]]);
  });

  it("does not assign a symbolic allele's or unparseable panel variant's r² to an unrelated SNV at the same position", () => {
    expect(joinLd([row(100, "A", "G")], { variant2: ["11:100_A/<DEL>"], position2: [100], correlation: [0.9] }, { pos: 1, ref: "A", alt: "C" }).entries).toEqual([]);
    expect(joinLd([row(100, "A", "<DEL>")], { variant2: ["11:100_A/<DEL>"], position2: [100], correlation: [0.9] }, { pos: 1, ref: "A", alt: "C" }).entries).toEqual([[100, "A", "<DEL>", 0.9]]);
    expect(joinLd([row(100, "A", "G")], { variant2: ["rs12345"], position2: [100], correlation: [0.9] }, { pos: 1, ref: "A", alt: "C" }).entries).toEqual([]);
  });
});

describe("ldLookup", () => {
  it("keys by position and alleles", () => {
    const lookup = ldLookup([[100, "A", "G", 0.5]]);
    expect(lookup.get("100:A:G")).toBe(0.5);
    expect(lookup.get("100:G:A")).toBeUndefined();
  });
});

describe("alignSignedLdColumns", () => {
  const lead = { pos: 109274968, ref: "G", alt: "T" };
  const panelColumns: LdColumns = {
    variant1: "1:109274968_G/T",
    variant2: [
      "1:109274968_G/T", // echoed lead
      "1:109275684_G/T", // negative r (rs629301)
      "1:109274570_A/G", // positive r (rs7528419)
      "1:109276000_A/T", // palindromic target
      "1:109277000_CT/C", // indel target
    ],
    position2: [109274968, 109275684, 109274570, 109276000, 109277000],
    correlation: [1, 0.99407195, 0.99407195, 0.04, 0.25],
    signedR: [1, -0.99703157, 0.99703157, -0.2, 0.5],
    metric: "r",
  };

  it("preserves signed r on forward matches, negates r on non-palindromic target swaps, and fails closed on swapped palindromics", () => {
    const variants = [
      { pos: 109274968, ref: "G", alt: "T" }, // lead
      { pos: 109275684, ref: "G", alt: "T" }, // forward match -> r = -0.99703157
      { pos: 109275684, ref: "T", alt: "G" }, // non-palindromic swapped target -> r = +0.99703157
      { pos: 109274570, ref: "G", alt: "A" }, // non-palindromic swapped target -> r = -0.99703157
      { pos: 109276000, ref: "A", alt: "T" }, // forward palindromic match -> r = -0.2
      { pos: 109276000, ref: "T", alt: "A" }, // swapped palindromic -> r = null, r2 = 0.04 preserved
      { pos: 109277000, ref: "CT", alt: "C" }, // exact indel -> r = +0.5
      { pos: 109277000, ref: "C", alt: "CT" }, // swapped indel -> unmatched (null)
    ];

    const res = alignSignedLdColumns(variants, panelColumns, lead);
    expect(res.matched).toBe(7);
    expect(res.signedMatched).toBe(6);
    expect(res.matches[0]).toEqual({ r2: 1, r: 1 });
    expect(res.matches[1]?.r).toBeCloseTo(-0.99703157, 7);
    expect(res.matches[2]?.r).toBeCloseTo(0.99703157, 7);
    expect(res.matches[2]?.r2).toBeCloseTo(0.99407195, 7);
    expect(res.matches[3]?.r).toBeCloseTo(-0.99703157, 7);
    expect(res.matches[4]).toEqual({ r2: 0.04, r: -0.2 });
    expect(res.matches[5]).toEqual({ r2: 0.04, r: null });
    expect(res.matches[6]).toEqual({ r2: 0.25, r: 0.5 });
    expect(res.matches[7]).toBeNull();
  });

  it("negates signed r when the panel matched the swapped lead variant1, and cancels double swaps", () => {
    const swappedLead = { pos: 109274968, ref: "T", alt: "G" }; // cohort has T/G while panel variant1 is G/T
    const variants = [
      { pos: 109275684, ref: "G", alt: "T" }, // target aligned (+1), lead swapped (-1) -> negated to +0.997
      { pos: 109275684, ref: "T", alt: "G" }, // target swapped (-1), lead swapped (-1) -> double negation = -0.997
    ];
    const res = alignSignedLdColumns(variants, panelColumns, swappedLead);
    expect(res.matches[0]?.r).toBeCloseTo(0.99703157, 7);
    expect(res.matches[1]?.r).toBeCloseTo(-0.99703157, 7);
  });

  it("fails closed to unsigned r2 fallback when lead is swapped palindromic, variant1 is missing, or panel only returned rsquare", () => {
    const palLeadCols: LdColumns = {
      variant1: "1:100_T/A",
      variant2: ["1:200_C/T"],
      position2: [200],
      correlation: [0.09],
      signedR: [-0.3],
      metric: "r",
    };
    const palRes = alignSignedLdColumns([{ pos: 200, ref: "C", alt: "T" }], palLeadCols, { pos: 100, ref: "A", alt: "T" });
    expect(palRes.matches[0]).toEqual({ r2: 0.09, r: null });
    expect(palRes.signedMatched).toBe(0);

    const rsquareOnlyCols: LdColumns = {
      variant1: "1:100_G/T",
      variant2: ["1:200_C/T"],
      position2: [200],
      correlation: [0.09],
      metric: "rsquare",
    };
    const rsqRes = alignSignedLdColumns([{ pos: 200, ref: "C", alt: "T" }], rsquareOnlyCols, { pos: 100, ref: "G", alt: "T" });
    expect(rsqRes.matches[0]).toEqual({ r2: 0.09, r: null });
    expect(rsqRes.matched).toBe(1);
    expect(rsqRes.signedMatched).toBe(0);

    // Also verifies joinLd squares raw signed r when passed directly with metric: "r" and no signedR array.
    const rawSignedOnly: LdColumns = {
      variant2: ["1:200_C/T"],
      position2: [200],
      correlation: [-0.8],
      metric: "r",
    };
    expect(joinLd([row(200, "C", "T")], rawSignedOnly, { pos: 100, ref: "G", alt: "T" }).entries).toEqual([
      [200, "C", "T", 0.64],
    ]);
  });
});
