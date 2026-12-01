import { describe, expect, it } from "vitest";
import { buildFamilyView } from "@/features/variant-page/family";
import { buildLandscapeGroupPresets, sliceFamilyPanels } from "@/features/variant-page/landscape-groups";
import { sampleView, smallRows } from "@/features/variant-page/test-fixtures";
import type { AncestryInfo } from "@/lib/ancestry";
import type { PhewasStat, PhewasTraitRow } from "@/lib/pheweb/phewas";

const EMPTY: PhewasStat = { pval: null, beta: null, se: null, af: null, maf: null, num_samples: null };
const stat = (pval: number, beta = 0.08): Partial<PhewasStat> => ({ pval, beta, se: 0.01, af: 0.29, maf: 0.29, num_samples: 12000 });

const CLSA_GROUPS: readonly AncestryInfo[] = [
  { id: "all-combined", label: "All ancestries · All sexes", color: "#0f8b8d", pooled: false },
  { id: "all-female", label: "All ancestries · Female", color: "#8c564b", pooled: false },
  { id: "all-male", label: "All ancestries · Male", color: "#b83280", pooled: false },
  { id: "eur-combined", label: "European ancestry · All sexes", color: "#8a8a14", pooled: false },
  { id: "eur-female", label: "European ancestry · Female", color: "#5b6b7a", pooled: false },
  { id: "eur-male", label: "European ancestry · Male", color: "#b8860b", pooled: false },
];

function makeGroupRow(
  trait: string,
  label: string,
  groups: readonly AncestryInfo[],
  stats: Record<string, Partial<PhewasStat>>,
): PhewasTraitRow {
  const full = Object.fromEntries(groups.map(({ id }) => [id, { ...EMPTY, ...stats[id] }]));
  return {
    trait,
    trait_label: label,
    category: "Laboratory measures",
    gene_name: null,
    consequence: null,
    num_ancestries_tested: Object.values(full).filter((s) => s.pval !== null).length,
    stats: full,
  };
}

describe("buildLandscapeGroupPresets", () => {
  it("returns no presets for 1D multi-ancestry or single-cohort releases", () => {
    expect(buildLandscapeGroupPresets(sampleView(smallRows()))).toEqual([]);
    const single: readonly AncestryInfo[] = [{ id: "all", label: "Study cohort", color: "#584199", pooled: false }];
    const singleView = buildFamilyView([makeGroupRow("hba1c", "HbA1c", single, { all: stat(1e-10) })], single);
    expect(buildLandscapeGroupPresets(singleView)).toEqual([]);
  });

  it("builds All groups, By sex, and By ancestry presets for a 2D ancestry × sex grid", () => {
    const view = buildFamilyView([
      makeGroupRow("hba1c", "Hemoglobin A1c", CLSA_GROUPS, {
        "all-combined": stat(7.5e-20),
        "all-female": stat(1.1e-6),
        "all-male": stat(5.4e-16),
        "eur-combined": stat(3.4e-20),
        "eur-female": stat(1.2e-6),
        "eur-male": stat(3.5e-16),
      }),
    ], CLSA_GROUPS);

    const presets = buildLandscapeGroupPresets(view);
    expect(presets.map((p) => ({ id: p.id, label: p.label, indexes: p.panelIndexes }))).toEqual([
      { id: "all", label: "All groups", indexes: [0, 1, 2, 3, 4, 5] },
      { id: "by-sex", label: "By sex", indexes: [0, 1, 2] },
      { id: "by-ancestry", label: "By ancestry", indexes: [0, 3] },
    ]);
  });

  it("anchors By sex to the first ancestry that has multiple sexes when the first ancestry supplied only one", () => {
    const view = buildFamilyView([
      makeGroupRow("hba1c", "Hemoglobin A1c", CLSA_GROUPS, {
        "all-combined": stat(1e-10),
        "eur-combined": stat(1e-10),
        "eur-female": stat(1e-4),
        "eur-male": stat(1e-8),
      }),
    ], CLSA_GROUPS);

    const presets = buildLandscapeGroupPresets(view);
    expect(presets.find((p) => p.id === "by-sex")?.panelIndexes).toEqual([1, 2, 3]);
    expect(presets.find((p) => p.id === "by-ancestry")?.panelIndexes).toEqual([0, 1]);
  });
});

describe("sliceFamilyPanels", () => {
  it("returns the original view when every panel is included, and slices panels, cols and sigByX otherwise", () => {
    const view = buildFamilyView([
      makeGroupRow("t1", "Trait 1", CLSA_GROUPS, {
        "all-combined": stat(0.5),
        "all-female": stat(0.5),
        "all-male": stat(0.5),
        "eur-combined": stat(1e-8),
        "eur-female": stat(0.5),
        "eur-male": stat(0.5),
      }),
      makeGroupRow("t2", "Trait 2", CLSA_GROUPS, {
        "all-combined": stat(1e-9),
        "all-female": stat(0.5),
        "all-male": stat(0.5),
        "eur-combined": stat(0.5),
        "eur-female": stat(0.5),
        "eur-male": stat(0.5),
      }),
    ], CLSA_GROUPS);

    expect(sliceFamilyPanels(view, [0, 1, 2, 3, 4, 5])).toBe(view);

    const bySex = sliceFamilyPanels(view, [0, 1, 2]);
    expect(bySex.panels.map((p) => p.ancestry)).toEqual(["all-combined", "all-female", "all-male"]);
    expect(Array.from(bySex.sigByX)).toEqual([1]); // only t2 is significant in all-* lanes

    const byAncestry = sliceFamilyPanels(view, [0, 3]);
    expect(byAncestry.panels.map((p) => p.ancestry)).toEqual(["all-combined", "eur-combined"]);
    expect(Array.from(byAncestry.sigByX)).toEqual([0, 1]);
  });
});
