import { regionString } from "@/lib/genomics/region-window";
import type { ParsedRegionWindow } from "@/features/visualizations-next/region/contracts";
import { CHROM_ORDER, MAX_REGION_SPAN, normalizeChrom } from "@/lib/constants";

const REGION_PATTERN = /^(?:chr)?([0-9]{1,2}|X|Y|M|MT):([0-9]+)-([0-9]+)$/i;
const LEGACY_REGION_PATTERN = /^(?:chr)?([0-9]{1,2}|X|Y|M|MT)-([0-9]+)-([0-9]+)$/i;

export function parseRegionWindow(raw: string): ParsedRegionWindow {
  const cleaned = raw.trim().replaceAll(",", "");
  const match =
    cleaned.length > 0 && cleaned.length <= 64
      ? (REGION_PATTERN.exec(cleaned) ?? LEGACY_REGION_PATTERN.exec(cleaned))
      : null;
  if (!match) return { status: "invalid_region", code: "invalid_region" };

  const chrom = normalizeChrom(match[1]);
  const start = Number(match[2]);
  const end = Number(match[3]);
  if (
    !(CHROM_ORDER as readonly string[]).includes(chrom) ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 1 ||
    end < start
  ) {
    return { status: "invalid_region", code: "invalid_region" };
  }
  const requestedSpan = end - start + 1;
  if (requestedSpan > MAX_REGION_SPAN) {
    return {
      status: "region_too_wide",
      maxSpan: MAX_REGION_SPAN,
      requestedSpan,
    };
  }
  const window = { chrom, start, end };
  return {
    status: "ready",
    window,
    canonical: regionString(window),
    span: requestedSpan,
  };
}
