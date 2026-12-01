"use client";

import { ErrorCard } from "@/components/ErrorCard";

/**
 * Root error boundary for routes outside `(site)` and errors bubbling above
 * `(site)`. Renders inside `RootLayout` without `DatasetProvider`.
 */
export default function RootError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  return (
    <main className="min-h-screen bg-background">
      <ErrorCard error={error} retry={retry} homeHref="/" />
    </main>
  );
}
