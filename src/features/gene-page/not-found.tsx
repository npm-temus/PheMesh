"use client";

import { useParams } from "next/navigation";
import Link from "@/components/DatasetLink";
import { useDataset } from "@/components/DatasetProvider";
import { datasetCapabilities } from "@/lib/dataset-capabilities";
import { cn, focusRing, readRouteParam } from "@/lib/utils";

const linkClass = cn(
  "inline-flex min-h-11 items-center rounded-[6px] border border-[#e2e4e8] px-4 text-foreground hover:bg-muted/70 hover:no-underline",
  focusRing,
);

/** Closer than the site-wide 404: this one knows a gene was asked for, and which. */
export default function GeneNotFound() {
  const dataset = useDataset();
  const supportsTopHits = datasetCapabilities(dataset).topHits;
  const params = useParams<{ name?: string }>();
  const gene = readRouteParam(params?.name);

  return (
    <div className="app-container py-16">
      <div className="max-w-xl rounded-[6px] border border-[#e2e4e8] bg-white p-6">
        <p className="text-xs uppercase tracking-[0.025em] text-muted-foreground">404</p>
        <h1 className="mt-1 text-2xl font-bold leading-[1.2] text-foreground">Gene not found</h1>
        <p className="mt-2 text-sm text-foreground/70">
          We couldn&rsquo;t find{" "}
          {gene ? (
            <code className="break-all font-mono text-[13px] font-semibold text-foreground">
              {gene}
            </code>
          ) : (
            "that gene"
          )}{" "}
          in {dataset.name}. Check the gene symbol or Ensembl ID, or search again.
        </p>
        <div className="mt-6 flex flex-wrap gap-3 text-xs font-semibold uppercase tracking-[0.025em]">
          <Link href="/" className={linkClass}>
            Home
          </Link>
          <Link href="/phenotypes" className={linkClass}>
            Browse phenotypes
          </Link>
          {supportsTopHits ? (
            <Link href="/top-hits" className={linkClass}>
              Top hits
            </Link>
          ) : null}
        </div>
      </div>
    </div>
  );
}
