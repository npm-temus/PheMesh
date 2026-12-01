"use client";

import NextLink from "next/link";
import type { ComponentProps } from "react";
import { useDataset, useDatasetLinkUnscoped } from "./DatasetProvider";
import { scopeDatasetHref } from "@/lib/datasets";

/** The existing pages keep their route vocabulary; this applies study scope once. */
export default function DatasetLink({
  href,
  ...props
}: ComponentProps<typeof NextLink>) {
  const dataset = useDataset();
  const unscoped = useDatasetLinkUnscoped();
  if (unscoped) {
    return <NextLink {...props} href={href} />;
  }
  const scoped =
    typeof href === "string"
      ? scopeDatasetHref(dataset, href)
      : {
          ...href,
          pathname:
            typeof href.pathname === "string"
              ? scopeDatasetHref(dataset, href.pathname)
              : href.pathname,
        };
  return <NextLink {...props} href={scoped} />;
}
