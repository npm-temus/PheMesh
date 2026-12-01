import { P_VALUE_FLOOR_Q } from "@/lib/constants";

/** A p-value too small to show as a number is shown as the bound it is: "< 10⁻³⁰⁸" (matching the >308 axis ceiling). */
export const P_VALUE_UNDERFLOW_EXPONENT = -308;

export type PValueDisplayParts =
  | { kind: "empty" }
  | { kind: "underflow"; exponent: typeof P_VALUE_UNDERFLOW_EXPONENT }
  | { kind: "scientific"; mantissa: string; exponent: number };

/** The smallest NORMAL double. Below this, values are subnormal: they are still
 *  representable, but `Math.pow(10, exp)` loses precision (and eventually
 *  underflows to 0), so the mantissa arithmetic stops being trustworthy.
 *
 *  Values at or above `SMALLEST_NORMAL` (including `(2.225e-308, 1e-300)`) are
 *  ordinary representable p-values that divide cleanly and stay exact, while
 *  underflowed values (`0 <= p < SMALLEST_NORMAL`) display `< 10⁻³⁰⁸` so they
 *  never contradict ordering against normal values like `1.00 × 10⁻³⁰⁵`. */
export const SMALLEST_NORMAL = 2.2250738585072014e-308;

/** −log10(SMALLEST_NORMAL) ≈ 307.65: above this, IEEE 754 doubles are subnormal. */
export const SMALLEST_NORMAL_Q = -Math.log10(SMALLEST_NORMAL);

/**
 * True for zero and IEEE 754 subnormal p-values (`0 <= p < SMALLEST_NORMAL`),
 * matching `getPValueDisplayParts`'s underflow bound.
 */
export function isPValueUnderflow(pval: number): boolean {
  return Number.isFinite(pval) && (pval === 0 || (pval > 0 && pval < SMALLEST_NORMAL));
}

/**
 * True when a p-value (or its precomputed −log10(p) score) has hit IEEE 754
 * underflow (`0 <= p < SMALLEST_NORMAL`) or the representable floor (`q >= floorQ`).
 * Normal doubles in `(SMALLEST_NORMAL, 1e-300)` return false so they stay exact.
 */
export function isAtPValueFloor(pval: number, q?: number, floorQ = P_VALUE_FLOOR_Q): boolean {
  if (isPValueUnderflow(pval)) return true;
  return q !== undefined && Number.isFinite(q) && q >= floorQ;
}

export function getPValueDisplayParts(pval: number | null | undefined): PValueDisplayParts {
  if (pval == null || !Number.isFinite(pval) || pval < 0 || pval > 1) return { kind: "empty" };
  // Subnormals, not just zero. `Math.pow(10, exp)` underflows there, which
  // produced a mantissa of "Infinity" (p = 5e-324) or a non-normalized "10.02"
  // (p = 1e-320). Those are past the point of being displayable as a number.
  if (isPValueUnderflow(pval)) return { kind: "underflow", exponent: P_VALUE_UNDERFLOW_EXPONENT };

  let exp = Math.floor(Math.log10(Math.abs(pval)));
  let mantissa = pval / Math.pow(10, exp);
  // Rounding can carry the mantissa to 10.00 (e.g. 9.999e-9). Renormalize so the
  // rendered value is always 1.00 <= m < 10.00.
  if (Number(mantissa.toFixed(2)) >= 10) {
    exp += 1;
    mantissa = pval / Math.pow(10, exp);
  }
  // Belt and braces: if the arithmetic still did not produce a usable mantissa,
  // fall back rather than rendering "Infinity" or "NaN" as a p-value.
  if (!Number.isFinite(mantissa)) return { kind: "underflow", exponent: P_VALUE_UNDERFLOW_EXPONENT };
  return {
    kind: "scientific",
    mantissa: mantissa.toFixed(2),
    exponent: exp,
  };
}

/** The true minus sign (U+2212): a hyphen reads as a dash and may break a number across lines. */
export const TYPOGRAPHIC_MINUS = "−";

export function formatPValueExponent(exponent: number, minus = "-"): string {
  return exponent < 0 ? `${minus}${Math.abs(exponent)}` : `+${exponent}`;
}

const NO_BREAK_SPACE = String.fromCharCode(0xa0);

/**
 * The same bound as plain text, in the "9.02e-20" notation the surrounding text uses: "< 1e-308".
 * The space after the sign cannot break, so a narrow cell never leaves a lone "<" at the end of a line.
 */
export function formatPUnderflowText(minus = "-"): string {
  return `<${NO_BREAK_SPACE}1e${minus}${Math.abs(P_VALUE_UNDERFLOW_EXPONENT)}`;
}

export function formatPValueAriaLabel(parts: PValueDisplayParts): string {
  if (parts.kind === "empty") return "No p-value";

  const exponent = exponentWords(parts.exponent);
  if (parts.kind === "underflow") {
    return `less than 10 to the power of ${exponent}`;
  }

  return `${parts.mantissa} times 10 to the power of ${exponent}`;
}

function exponentWords(exponent: number): string {
  return exponent < 0 ? `minus ${Math.abs(exponent)}` : `plus ${exponent}`;
}
