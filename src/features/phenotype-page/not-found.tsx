import Link from "@/components/DatasetLink";
import { UnknownTrait } from "@/features/phenotype-page/unknown-trait";
import { cn, focusRing } from "@/lib/utils";

const link = cn(
  "inline-flex min-h-11 items-center rounded-[6px] border border-[#e2e4e8] px-4 hover:bg-muted/70 hover:no-underline",
  focusRing,
);

/** Closer than the site-wide 404: this one knows a phenotype was asked for, and which. */
export default function PhenotypeNotFound() {
  return (
    <div className="app-container py-16">
      <div className="max-w-xl rounded-[6px] border border-[#e2e4e8] bg-white p-6">
        <p className="text-xs uppercase tracking-[0.025em] text-muted-foreground">404</p>
        <h1 className="mt-1 text-2xl font-bold leading-[1.2]">Phenotype not found</h1>
        <p className="mt-2 text-sm text-foreground/70">
          We couldn&rsquo;t find <UnknownTrait /> in this release. Check the trait ID, or search again.
        </p>
        <div className="mt-6 flex flex-wrap gap-3 text-xs font-semibold uppercase tracking-[0.025em]">
          <Link href="/" className={link}>Home</Link>
          <Link href="/phenotypes" className={link}>Browse phenotypes</Link>
        </div>
      </div>
    </div>
  );
}
