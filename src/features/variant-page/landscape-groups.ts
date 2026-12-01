import type { FamilyView } from "@/features/variant-page/family";
import { createAncestryLookup } from "@/lib/ancestry";

export type LandscapeGroupPresetId = "all" | "by-sex" | "by-ancestry";

export type LandscapeGroupPreset = Readonly<{
  id: LandscapeGroupPresetId;
  label: string;
  /** Context tooltip naming what the slice holds (e.g. "All ancestries across sexes"). */
  title: string;
  /** Indexes into `view.panels` included in this slice. */
  panelIndexes: readonly number[];
}>;

const LABEL_SEPARATOR = " · ";

function splitCompoundLabel(label: string): readonly [string, string] | null {
  const parts = label.split(LABEL_SEPARATOR).map((part) => part.trim()).filter(Boolean);
  return parts.length === 2 ? [parts[0], parts[1]] : null;
}

/**
 * When a release's active panels form a two-dimensional Ancestry × Sex matrix
 * (compound labels like "All ancestries · Female" with at least 2 values on each
 * axis and at least 4 active lanes), return comparison presets so a reader can
 * focus on sex splits or ancestry splits without scrolling past overlapping lanes.
 *
 * Returns an empty list for single-cohort and 1D multi-ancestry releases.
 */
export function buildLandscapeGroupPresets(view: FamilyView): readonly LandscapeGroupPreset[] {
  const total = view.panels.length;
  if (total < 4) return [];

  const lookup = createAncestryLookup(view.ancestries);
  const parsed: { index: number; primary: string; secondary: string }[] = [];
  const primaryOrder: string[] = [];
  const secondaryOrder: string[] = [];
  const byPrimary = new Map<string, number[]>();
  const bySecondary = new Map<string, number[]>();

  for (let index = 0; index < total; index += 1) {
    const split = splitCompoundLabel(lookup.label(view.panels[index].ancestry));
    if (!split) return [];
    const [primary, secondary] = split;
    parsed.push({ index, primary, secondary });
    if (!byPrimary.has(primary)) {
      primaryOrder.push(primary);
      byPrimary.set(primary, []);
    }
    byPrimary.get(primary)!.push(index);
    if (!bySecondary.has(secondary)) {
      secondaryOrder.push(secondary);
      bySecondary.set(secondary, []);
    }
    bySecondary.get(secondary)!.push(index);
  }

  if (primaryOrder.length < 2 || secondaryOrder.length < 2) return [];

  const sexAnchor = primaryOrder.find((key) => {
    const indexes = byPrimary.get(key)!;
    return indexes.length >= 2 && indexes.length < total;
  });
  const ancestryAnchor = secondaryOrder.find((key) => {
    const indexes = bySecondary.get(key)!;
    return indexes.length >= 2 && indexes.length < total;
  });

  const presets: LandscapeGroupPreset[] = [
    {
      id: "all",
      label: "All groups",
      title: `Show all ${total} analysis groups`,
      panelIndexes: parsed.map((entry) => entry.index),
    },
  ];
  if (sexAnchor) {
    presets.push({
      id: "by-sex",
      label: "By sex",
      title: `Compare sex strata within ${sexAnchor}`,
      panelIndexes: byPrimary.get(sexAnchor)!,
    });
  }
  if (ancestryAnchor) {
    presets.push({
      id: "by-ancestry",
      label: "By ancestry",
      title: `Compare ancestries within ${ancestryAnchor}`,
      panelIndexes: bySecondary.get(ancestryAnchor)!,
    });
  }

  return presets.length > 1 ? presets : [];
}

/**
 * Slice a `FamilyView` to a subset of its active panels for the landscape plot,
 * recomputing `sigByX` so keyboard stepping stays aligned with the visible lanes.
 * Returns `view` unchanged when every panel is included.
 */
export function sliceFamilyPanels(view: FamilyView, panelIndexes: readonly number[]): FamilyView {
  if (
    panelIndexes.length === 0 ||
    (panelIndexes.length === view.panels.length && panelIndexes.every((index, i) => index === i))
  ) {
    return view;
  }
  const panels = panelIndexes.map((index) => view.panels[index]);
  const cols = panelIndexes.map((index) => view.cols[index]);
  const sigPositions: number[] = [];
  for (let t = 0; t < view.n; t += 1) {
    if (cols.some((column) => column.sig[t] === 1)) sigPositions.push(t);
  }
  return {
    ...view,
    panels,
    cols,
    sigByX: Int32Array.from(sigPositions),
  };
}
