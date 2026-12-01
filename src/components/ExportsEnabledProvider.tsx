"use client";

import { createContext, useContext, type ReactNode } from "react";

/**
 * Whether the download and export controls are shown. The server decides
 * (`exportsEnabled()` in `@/lib/exports-enabled`, read in the site layout on
 * every request) and this carries the answer to client components, which cannot
 * read a server environment variable themselves.
 *
 * Defaults to ON. The endpoints behind the buttons refuse when the switch is
 * off, so that is where it is enforced; a tree rendered without a provider (a
 * test, a harness) simply behaves as the app did before the switch existed.
 */
const ExportsEnabledContext = createContext(true);

export function ExportsEnabledProvider({
  enabled,
  children,
}: {
  enabled: boolean;
  children: ReactNode;
}) {
  return <ExportsEnabledContext.Provider value={enabled}>{children}</ExportsEnabledContext.Provider>;
}

export function useExportsEnabled(): boolean {
  return useContext(ExportsEnabledContext);
}
