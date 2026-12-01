"use client";

import { useMemo } from "react";
import { useRouter } from "next/navigation";
import { useDataset } from "@/components/DatasetProvider";
import { scopeDatasetHref } from "./datasets";

export function useDatasetRouter(): ReturnType<typeof useRouter> {
  const router = useRouter();
  const dataset = useDataset();
  return useMemo(
    () =>
      dataset.source === "local"
        ? router
        : {
            ...router,
            push: (href: string, options?: Parameters<typeof router.push>[1]) =>
              router.push(scopeDatasetHref(dataset, href), options),
            replace: (
              href: string,
              options?: Parameters<typeof router.replace>[1],
            ) => router.replace(scopeDatasetHref(dataset, href), options),
            prefetch: (
              href: string,
              options?: Parameters<typeof router.prefetch>[1],
            ) => router.prefetch(scopeDatasetHref(dataset, href), options),
          },
    [router, dataset],
  );
}
