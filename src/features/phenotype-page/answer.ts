import { GENOME_WIDE_SIG, PEAK_PVAL_THRESHOLD } from "@/lib/constants";

const SUPERSCRIPT: Record<string, string> = {
  "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹", "-": "⁻",
};

/** 5e-8 -> "5×10⁻⁸", 1e-6 -> "10⁻⁶": the form the rest of the page writes a threshold in. */
export function formatThreshold(p: number): string {
  const [mantissa, exponent] = p.toExponential().split("e");
  const power = [...String(Number(exponent))].map((char) => SUPERSCRIPT[char] ?? char).join("");
  return mantissa === "1" ? `10${power}` : `${mantissa}×10${power}`;
}

/** 5e-8 -> { lead: "5×10", exponent: "−8" }: the pieces, for a legend that sets the exponent as a real superscript. */
export function thresholdParts(p: number): { lead: string; exponent: string } {
  const [mantissa, exponent] = p.toExponential().split("e");
  return { lead: mantissa === "1" ? "10" : `${mantissa}×10`, exponent: String(Number(exponent)).replace("-", "−") };
}

export const GENOME_WIDE_TEXT = formatThreshold(GENOME_WIDE_SIG);
export const CANDIDATE_TEXT = formatThreshold(PEAK_PVAL_THRESHOLD);
