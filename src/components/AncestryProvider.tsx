"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { createAncestryLookup, EMPTY_ANCESTRY_LOOKUP, type AncestryInfo, type AncestryLookup } from "@/lib/ancestry";

/**
 * The release's strata, for client components. The server reads them from the
 * catalog (`catalog.ancestries`, in the site layout on every request) and this
 * carries them across the boundary, because a browser cannot read the data tree
 * and the strata are a property of that data, not of the build.
 *
 * Outside a provider (a test, a harness) the lookup is empty: it knows no
 * strata, but a label, colour or pooled flag asked of it still answers (with a
 * placeholder) instead of throwing. A component that must DRAW every stratum
 * should be handed the list it draws from, not rely on this.
 */
const AncestryContext = createContext<AncestryLookup>(EMPTY_ANCESTRY_LOOKUP);

export function AncestryProvider({
  ancestries,
  children,
}: {
  ancestries: readonly AncestryInfo[];
  children: ReactNode;
}) {
  const lookup = useMemo(() => createAncestryLookup(ancestries), [ancestries]);
  return <AncestryContext.Provider value={lookup}>{children}</AncestryContext.Provider>;
}

export function useAncestries(): AncestryLookup {
  return useContext(AncestryContext);
}
