"use client";

import Link from "@/components/DatasetLink";
import { useDataset } from "@/components/DatasetProvider";
import { cn, focusRing } from "@/lib/utils";

const link = cn(
  "inline-flex min-h-11 items-center rounded-[6px] border border-[#e2e4e8] px-4 hover:bg-muted/70 hover:no-underline",
  focusRing,
);

/** Shared UI for the native dataset not-found boundary. */
export default function DatasetNotFound() {
  const dataset = useDataset();
  return (
    <div className="app-container py-16">
      <div className="max-w-xl rounded-[6px] border border-[#e2e4e8] bg-white p-6">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">404</p>
        <h1 className="mt-1 text-2xl font-bold">Result not found</h1>
        <p className="mt-2 text-sm text-foreground/70">
          We couldn&rsquo;t find that result in {dataset.name}. Check the identifier, or search again.
        </p>
        <div className="mt-6 flex flex-wrap gap-3 text-xs font-semibold uppercase tracking-wide">
          <Link href="/" className={link}>Home</Link>
          <Link href="/phenotypes" className={link}>Browse phenotypes</Link>
        </div>
      </div>
    </div>
  );
}
