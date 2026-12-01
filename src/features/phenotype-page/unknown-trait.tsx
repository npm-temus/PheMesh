"use client";

import { useParams } from "next/navigation";
import { readRouteParam } from "@/lib/utils";

/**
 * The phenotype id that was asked for, for the not-found copy, or "that
 * phenotype" (the copy this page had before it named the id) when the URL
 * carries none. See `readRouteParam` for how the segment is read.
 */
export function UnknownTrait() {
  const params = useParams<{ trait?: string }>();
  const trait = readRouteParam(params?.trait);
  if (trait === null) return <>that phenotype</>;
  // `break-all`: a trait id has no spaces to wrap at, so a long one would run off a 375px screen.
  return <code className="break-all font-mono text-[13px] font-semibold text-foreground">{trait}</code>;
}
