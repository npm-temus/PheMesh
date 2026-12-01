export class InvalidSourceFrequency extends Error {
  readonly code = "SOURCE_INVALID";
  constructor() {
    super("Source AF must be missing or a finite number between 0 and 1.");
  }
}
export type AfBounds = Readonly<{
  min: number;
  max: number;
}>;
const FREQUENCY_NUMBER = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
export function sourceAf(raw: unknown): number | null {
  if (raw == null)
    return null;
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text || text === "." || text.toUpperCase() === "NA")
      return null;
    if (!FREQUENCY_NUMBER.test(text))
      throw new InvalidSourceFrequency();
    raw = Number(text);
  }
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > 1)
    throw new InvalidSourceFrequency();
  return raw;
}
export function parseAfBound(value: string): number | null {
  const trimmed = value.trim();
  if (!FREQUENCY_NUMBER.test(trimmed))
    return null;
  const number = Number(trimmed);
  return Number.isFinite(number) && number >= 0 && number <= 1 ? number : null;
}
export function validAfBounds(bounds: AfBounds): boolean {
  return Number.isFinite(bounds.min) && Number.isFinite(bounds.max)
    && bounds.min >= 0 && bounds.min < bounds.max && bounds.max <= 1;
}
export function afMatchesBounds(af: number | null, bounds: AfBounds): boolean {
  return af !== null && Number.isFinite(af) && af >= bounds.min
    && (bounds.max === 1 ? af <= bounds.max : af < bounds.max);
}
export const FULL_AF_RANGE: AfBounds = Object.freeze({ min: 0, max: 1 });
/** Local MAF is source provenance, independent of the validated AF filter. */
export function sourceMaf(raw: unknown): number | null {
  if (raw == null) return null;
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text || text === "." || text.toUpperCase() === "NA") return null;
    if (!FREQUENCY_NUMBER.test(text)) return null;
    raw = Number(text);
  }
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > 0.5) return null;
  return raw === 0 ? 0 : raw;
}
