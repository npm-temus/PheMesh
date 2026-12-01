"use client";

import { usePathname } from "next/navigation";
import { useDataset, useLocalDatasetAvailable } from "@/components/DatasetProvider";
import { ErrorCard } from "@/components/ErrorCard";
import { isAllDatasetsChromePath, scopeDatasetHref } from "@/lib/datasets";

/**
 * Next 16.3 hands an error boundary BOTH `reset` and `retry`
 * (`node_modules/next/dist/client/components/error-boundary.js:113-114`). The
 * button is wired to `retry`, the name that became stable in v16.3.0 (history
 * table, `error.md:331`). `reset` only clears the boundary's error state and
 * re-renders the same children without re-fetching, which is not what a transient
 * server failure needs; `retry` refreshes the router in a transition and then
 * does the same.
 *
 * `retry()` genuinely re-fetches: per
 * `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/error.md:117-121`
 * it "will try to re-fetch and re-render the error boundary's children".
 *
 * `error` is typed as `unknown` per Next 16 (`error.md:29, 104`): Server
 * Component errors arrive as `Error` instances (replaced with a generic string
 * plus `digest` in production), whereas Client Component throws are forwarded
 * as-is and must be narrowed with `instanceof Error`.
 */
export default function SiteError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  const pathname = usePathname() ?? "";
  const dataset = useDataset();
  const localAvailable = useLocalDatasetAvailable();
  const homeHref =
    isAllDatasetsChromePath(pathname) || (dataset.source === "local" && !localAvailable)
      ? "/"
      : scopeDatasetHref(dataset, "/");

  return <ErrorCard error={error} retry={retry} homeHref={homeHref} />;
}
