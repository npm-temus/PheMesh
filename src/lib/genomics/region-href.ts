import type { RegionWindow } from "./region-window";
import { regionString } from "./region-window";
import type { Ancestry } from "@/lib/ancestry";

/**
 * `/region/<trait>/<chrom:start-end>?ancestry=&focus=`: the regional plot of one
 * phenotype in one window. The window is a path segment and its colon is encoded,
 * which is what the page decodes (`params` arrive percent-encoded). `focus` is the
 * variant that opens selected and is the LD reference.
 */
export function regionHref(input: Readonly<{ trait: string; ancestry: Ancestry; window: RegionWindow; focus?: string | null }>): string {
  const params = new URLSearchParams({ ancestry: input.ancestry });
  if (input.focus) params.set("focus", input.focus);
  return `/region/${encodeURIComponent(input.trait)}/${encodeURIComponent(regionString(input.window))}?${params}`;
}

