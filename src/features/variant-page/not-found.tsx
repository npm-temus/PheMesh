"use client";

import Link from "@/components/DatasetLink";
import { useDataset } from "@/components/DatasetProvider";
import { datasetCapabilities } from "@/lib/dataset-capabilities";
import { cn, focusRing } from "@/lib/utils";

const link = cn(
  "inline-flex min-h-11 items-center rounded-[6px] border border-[#e2e4e8] px-4 hover:bg-muted/70 hover:no-underline",
  focusRing,
);

/** Closer than the site-wide 404: this one knows a variant was asked for, and says which forms are accepted. */
export default function VariantNotFound() {
  const dataset = useDataset();
  const supportsTopHits = datasetCapabilities(dataset).topHits;
  return (
    <div className="app-container py-16">
      <div className="max-w-xl rounded-[6px] border border-[#e2e4e8] bg-white p-6">
        <p className="text-xs uppercase tracking-[0.025em] text-muted-foreground">404</p>
        <h1 className="mt-1 text-2xl font-bold leading-[1.2]">Variant not found</h1>
        <p className="mt-2 text-sm text-foreground/70">
          We couldn&rsquo;t find that variant in {dataset.name}. Check the identifier, or search again.
        </p>
        <p className="mt-3 text-xs leading-[1.7] text-muted-foreground">
          Accepted forms: <span className="font-mono">16:53767042:T:C</span>,{" "}
          <span className="font-mono">chr16-53767042-T-C</span>,{" "}
          <span className="font-mono">16_53767042_T_C</span>. The search on the home page takes any of them, or an rsID.
        </p>
        <div className="mt-6 flex flex-wrap gap-3 text-xs font-semibold uppercase tracking-[0.025em]">
          <Link href="/" className={link}>Home</Link>
          <Link href="/phenotypes" className={link}>Browse phenotypes</Link>
          {supportsTopHits ? <Link href="/top-hits" className={link}>Top hits</Link> : null}
        </div>
      </div>
    </div>
  );
}
