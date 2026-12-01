"use client";

import { useMemo } from "react";
import { useDataset } from "@/components/DatasetProvider";
import { scopeDatasetHref, type Dataset } from "./datasets";

function currentOrigin(): string | null {
  const origin = typeof globalThis.location?.origin === "string" ? globalThis.location.origin : null;
  return origin && origin !== "null" ? origin : null;
}

function scopeSameOriginUrl(dataset: Pick<Dataset, "source" | "id">, url: URL): URL | null {
  const origin = currentOrigin();
  if (!origin || url.origin !== origin) return null;
  const relative = `${url.pathname}${url.search}${url.hash}`;
  const scoped = scopeDatasetHref(dataset, relative);
  if (scoped === relative) return null;
  return new URL(scoped, origin);
}

/** Bind requests to an explicit study; neither SSR nor browser requests inspect the address bar. */
export function createDatasetFetch(
  dataset: Pick<Dataset, "source" | "id">,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): typeof fetch {
  return (input, init) => {
    if (dataset.source === "local") return fetchImpl(input, init);
    if (typeof input === "string") return fetchImpl(scopeDatasetHref(dataset, input), init);
    if (input instanceof URL) {
      const scoped = scopeSameOriginUrl(dataset, input);
      return fetchImpl(scoped ?? input, init);
    }
    try {
      const scoped = scopeSameOriginUrl(dataset, new URL(input.url));
      if (scoped) return fetchImpl(new Request(scoped, input), init);
    } catch {
      // Unparseable Request URL: pass through untouched.
    }
    return fetchImpl(input, init);
  };
}

/** A scope change produces a new fetch identity so dependent effects cancel their old requests. */
export function useDatasetFetch(): typeof fetch {
  const { source, id } = useDataset();
  return useMemo(() => createDatasetFetch({ source, id }), [source, id]);
}
