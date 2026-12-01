import type { Ancestry } from "@/lib/constants";
import type { PhewebRegionVariant as DatabaseRegionVariant } from "@/lib/pheweb/region";

export { P_VALUE_FLOOR_Q as REGION_P_VALUE_FLOOR_Q } from "@/lib/constants";

export type { RegionWindow } from "@/lib/genomics/region-window";
import type { RegionWindow } from "@/lib/genomics/region-window";

export type RegionState = {
  trait: string;
  ancestry: Ancestry;
  window: RegionWindow;
  focus: string | null;
  sort: "position" | "pvalue";
};

export type RegionVariant = DatabaseRegionVariant;

export type ParsedRegionWindow =
  | {
      status: "ready";
      window: RegionWindow;
      canonical: string;
      span: number;
    }
  | { status: "invalid_region"; code: "invalid_region" }
  | {
      status: "region_too_wide";
      maxSpan: 500_000;
      requestedSpan: number;
    };
