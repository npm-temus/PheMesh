import { consequenceMatchesCategory, type ConsequenceCategory } from "@/lib/consequences";
import { parseAfBound, validAfBounds, afMatchesBounds, type AfBounds } from "./frequency";
import { classifyVariant, type VariantClass } from "./variant-class";
export type FixedAfBand = "all" | "0-0.005" | "0.005-0.01" | "0.01-0.05" | "0.05-1";
export type AfBand = FixedAfBand | "custom";
export type AfFilterPresetId = `${VariantClass}:${FixedAfBand}` | `${VariantClass}:custom:${number}:${number}`;
export type AfFilterPreset = {
  id: AfFilterPresetId;
  variantClass: VariantClass;
  variantClassLabel: string;
  afBand: AfBand;
  afLabel: string;
  afMin: number | null;
  afMax: number | null;
  includeMax: boolean | null;
};
export type FilterableVariant = {
  ref: string;
  alt: string;
  af: number | null;
  consequence?: string | null;
};
const VARIANT_CLASSES: readonly {
  id: VariantClass;
  label: string;
}[] = [
  { id: "all", label: "All variant classes (SNV, indel, and other)" },
  { id: "snv", label: "SNVs only (one ordinary base to one ordinary base)" },
  { id: "indel", label: "Indels only (length-changing ordinary alleles)" },
];
export const AF_BANDS: readonly {
  id: FixedAfBand;
  label: string;
  min: number | null;
  max: number | null;
}[] = [
  {
    id: "all", label: "All AF values (null included)", min: null, max: null
  },
  {
    id: "0-0.005", label: "0 ≤ AF < 0.005", min: 0, max: 0.005
  },
  {
    id: "0.005-0.01", label: "0.005 ≤ AF < 0.01", min: 0.005, max: 0.01
  },
  {
    id: "0.01-0.05", label: "0.01 ≤ AF < 0.05", min: 0.01, max: 0.05
  },
  {
    id: "0.05-1", label: "0.05 ≤ AF ≤ 1", min: 0.05, max: 1
  },
];
export const AF_FILTER_PRESETS: readonly AfFilterPreset[] = VARIANT_CLASSES.flatMap((variantClass) => AF_BANDS.map((afBand) => ({
  id: `${variantClass.id}:${afBand.id}` as AfFilterPresetId,
  variantClass: variantClass.id,
  variantClassLabel: variantClass.label,
  afBand: afBand.id,
  afLabel: afBand.label,
  afMin: afBand.min,
  afMax: afBand.max,
  includeMax: afBand.id === "all" ? null : afBand.max === 1
})));
const PRESETS_BY_ID = new Map(AF_FILTER_PRESETS.map((preset) => [preset.id, preset]));
/** Custom ranges travel in the same URL field as the existing presets. */
export function parseAfFilterPreset(value: string | null | undefined): AfFilterPreset | null {
  if (!value || value.length > 96)
    return null;
  const fixed = PRESETS_BY_ID.get(value as AfFilterPresetId);
  if (fixed)
    return fixed;
  const match = /^(all|snv|indel):custom:([^:]+):([^:]+)$/.exec(value);
  if (!match)
    return null;
  const min = parseAfBound(match[2]);
  const max = parseAfBound(match[3]);
  if (min === null || max === null || !validAfBounds({ min, max }))
    return null;
  const variantClass = match[1] as VariantClass;
  if (min === 0 && max === 1)
    return PRESETS_BY_ID.get(`${variantClass}:all`)!;
  return {
    id: `${variantClass}:custom:${min}:${max}`,
    variantClass,
    variantClassLabel: VARIANT_CLASSES.find((option) => option.id === variantClass)!.label,
    afBand: "custom",
    afLabel: `${min} ≤ AF ${max === 1 ? "≤" : "<"} ${max}`,
    afMin: min,
    afMax: max,
    includeMax: max === 1
  };
}
export function afFilterPresetForBounds(variantClass: VariantClass, bounds: AfBounds): AfFilterPresetId {
  if (bounds.min === 0 && bounds.max === 1)
    return `${variantClass}:all`;
  if (!validAfBounds(bounds))
    throw new TypeError("AF bounds must satisfy 0 ≤ lower < upper ≤ 1");
  const fixed = AF_FILTER_PRESETS.find((preset) => preset.variantClass === variantClass
    && preset.afMin === bounds.min && preset.afMax === bounds.max);
  return fixed?.id ?? `${variantClass}:custom:${bounds.min}:${bounds.max}`;
}
export function afFilterPresetForClass(presetId: AfFilterPresetId, variantClass: VariantClass): AfFilterPresetId {
  const current = afFilterPresetById(presetId);
  return current.afBand === "custom"
    ? `${variantClass}:custom:${current.afMin!}:${current.afMax!}`
    : `${variantClass}:${current.afBand}`;
}
export function normalizeAfFilterPreset(value: string | null | undefined): AfFilterPresetId {
  return parseAfFilterPreset(value)?.id ?? "all:all";
}
export function afFilterPresetById(value: AfFilterPresetId): AfFilterPreset {
  return parseAfFilterPreset(value) ?? AF_FILTER_PRESETS[0];
}
/** Whether rows of an already-classified variant class and AF fall in a preset: parse once, match many. */
export function afPresetMatcher(preset: AfFilterPreset): (variantClass: string, af: number | null) => boolean {
  const bounds = preset.afBand === "all" ? null : { min: preset.afMin!, max: preset.afMax! };
  return (variantClass, af) => (preset.variantClass === "all" || preset.variantClass === variantClass)
    && (bounds === null ? af === null || (Number.isFinite(af) && af >= 0 && af <= 1) : afMatchesBounds(af, bounds));
}
export function variantMatchesAfFilterPreset(variant: FilterableVariant, presetId: AfFilterPresetId, consequenceCategory: ConsequenceCategory = "all"): boolean {
  return consequenceMatchesCategory(variant.consequence, consequenceCategory)
    && afPresetMatcher(afFilterPresetById(presetId))(classifyVariant(variant.ref, variant.alt), variant.af);
}
