"use client";

import { useParams } from "next/navigation";
import Link from "@/components/DatasetLink";
import { useDataset } from "@/components/DatasetProvider";
import { cn, focusRing, readRouteParam } from "@/lib/utils";

const linkClass = cn(
  "inline-flex min-h-11 items-center rounded-[6px] border border-[#e2e4e8] px-4 text-foreground hover:bg-muted/70 hover:no-underline",
  focusRing,
);

function safeTraitHref(trait: string | null): string | null {
  if (!trait) return null;
  const trimmed = trait.trim();
  if (!trimmed || trimmed === "." || trimmed === ".." || /[\\/\u0000-\u001f\u007f]/u.test(trimmed)) {
    return null;
  }
  return `/pheno/${encodeURIComponent(trimmed)}`;
}

/** Closer than the site-wide 404: this one knows a region was asked for, and says which format is accepted. */
export default function RegionNotFound() {
  const dataset = useDataset();
  const params = useParams<{ trait?: string; region?: string }>();
  const trait = readRouteParam(params?.trait);
  const region = readRouteParam(params?.region);
  const traitHref = safeTraitHref(trait);

  return (
    <div className="app-container py-16">
      <div className="max-w-xl rounded-[6px] border border-[#e2e4e8] bg-white p-6">
        <p className="text-xs uppercase tracking-[0.025em] text-muted-foreground">404</p>
        <h1 className="mt-1 text-2xl font-bold leading-[1.2] text-foreground">Region not found</h1>
        <p className="mt-2 text-sm text-foreground/70">
          We couldn&rsquo;t find{" "}
          {region ? (
            <>
              region{" "}
              <code className="break-all font-mono text-[13px] font-semibold text-foreground">
                {region}
              </code>
            </>
          ) : (
            "that genomic region"
          )}{" "}
          in {dataset.name}. Check the phenotype and genomic coordinates, or search again.
        </p>
        <p className="mt-3 text-xs leading-[1.7] text-muted-foreground">
          Expected region format: <span className="font-mono">chrom:start-end</span> (for example,{" "}
          <span className="font-mono">16:53700000-53900000</span>, up to 500 kb).
        </p>
        <div className="mt-6 flex flex-wrap gap-3 text-xs font-semibold uppercase tracking-[0.025em]">
          {traitHref ? (
            <Link href={traitHref} className={linkClass}>
              Manhattan plot
            </Link>
          ) : null}
          <Link href="/" className={linkClass}>
            Home
          </Link>
          <Link href="/phenotypes" className={linkClass}>
            Browse phenotypes
          </Link>
        </div>
      </div>
    </div>
  );
}
