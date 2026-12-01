"use client";

import { useEffect, useState } from "react";
import { NO_LINKS, parseVariantLinks, type VariantLinks } from "@/features/variant-page/lookup-contracts";

export function variantLinksUrl(variantId: string, rsids: readonly string[]): string {
  const params = new URLSearchParams({ variant: variantId });
  for (const rsid of rsids) params.append("rsid", rsid);
  return `/api/variant/links?${params}`;
}

/**
 * The outside links for a variant (ClinVar, PubMed, Open Targets), asked for once the page is up,
 * as the old PheWeb page did: the page is complete without them, so it never waits for them, and
 * until the answer arrives -- or if it never does -- the answer is "no links". The server decides
 * what is worth a link; this only fetches and checks the shape.
 */
export function useVariantLinks(variantId: string, rsids: readonly string[], fetchImpl: typeof fetch = fetch): VariantLinks {
  const url = variantLinksUrl(variantId, rsids);
  const [answer, setAnswer] = useState<{ url: string; links: VariantLinks } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetchImpl(url, { signal: controller.signal, credentials: "same-origin", headers: { accept: "application/json" } })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: unknown) => {
        if (!controller.signal.aborted) setAnswer({ url, links: parseVariantLinks(body) });
      })
      .catch(() => {
        if (!controller.signal.aborted) setAnswer({ url, links: NO_LINKS });
      });
    return () => controller.abort();
  }, [url, fetchImpl]);
  /* An answer belongs to the request that asked for it: another variant's is not shown while this one's is on its way. */
  return answer !== null && answer.url === url ? answer.links : NO_LINKS;
}
