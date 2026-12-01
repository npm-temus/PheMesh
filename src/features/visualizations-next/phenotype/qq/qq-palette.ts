/**
 * The QQ workspace's series colours, in a module of their own so the lazily loaded image exporter
 * (`export/svg-export.ts`) shares them without importing `qq-model.ts` and, through it, `@/lib/ancestry`.
 */

/** Brand purple matching PublicQqCard and the phenotype page (>= 8:1 on white, >= 5.5:1 on CI envelope at 0.90 opacity). */
export const QQ_OVERALL_COLOR = "#584199";

/*
 * Shared CVD-safe, red-free stratum palette aligned with PublicQqCard.
 *
 * Every colour exceeds 4.0:1 contrast against white at full opacity and stays
 * >= 3.0:1 against both white and the 22%-opacity #98a2b3 confidence envelope
 * at the 0.90 mark opacity used in `qq-chart.tsx` (replacing the earlier
 * #5ab4c4 ramp that fell to 1.90:1 at 0.75 opacity). Hue and luminance
 * differences keep adjacent bands separable under deuteranopia, protanopia,
 * and tritanopia.
 *
 * Red is deliberately absent: it means genome-wide significance everywhere else
 * in this app. Stratum `i` takes entry `min(i, length - 1)`, in `qq-model.ts`
 * and in `svg-export.ts`'s fallback for a legend record with no usable colour.
 */
export const QQ_STRATUM_COLORS = ["#0f766e", "#0284c7", "#b45309", "#701a75"] as const;
