"use client";

import { useDataset } from "@/components/DatasetProvider";
import { useParams } from "next/navigation";
import { heroIdentityFromRouteId } from "@/features/variant-page/hero-identity";
import { VariantHero } from "@/features/variant-page/variant-hero";
import { heroBandStyle } from "@/lib/utils";

/**
 * The identity band while the results load. `loading.tsx` receives no params, but
 * the URL already says which variant this is, so the band can show its real
 * position, alleles and outbound links straight away (as the design's loading
 * state does) and keep the same height as the loaded band. If the id cannot be
 * read, an empty band of the same colour keeps the page from jumping.
 */
export function SkeletonHero() {
  const params = useParams<{ id?: string }>();
  const identity = heroIdentityFromRouteId(params?.id, useDataset().genomeBuild);
  if (identity) return <VariantHero variant={identity} />;
  return (
    <section
      aria-hidden="true"
      className="h-[150px]"
      style={heroBandStyle()}
    />
  );
}
