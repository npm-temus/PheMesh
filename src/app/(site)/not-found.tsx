import Link from "@/components/DatasetLink";
import { cn, focusRing } from "@/lib/utils";

const linkClass = cn(
  "inline-flex min-h-11 items-center rounded-[6px] border border-[#e2e4e8] px-4 text-foreground hover:bg-muted/70 hover:no-underline transition-hand",
  focusRing,
);

export default function NotFound() {
  return (
    <div className="app-container py-16">
      <div className="max-w-xl rounded-[6px] border border-[#e2e4e8] bg-white p-6">
        <p className="font-heading text-xs uppercase tracking-wide text-muted-foreground">404</p>
        <h1 className="mt-1 font-heading text-2xl font-bold text-foreground">Not found</h1>
        <p className="mt-2 text-sm text-foreground/70">
          We couldn&rsquo;t find that page or record. Check the address or identifier, or search again.
        </p>
        <div className="mt-6 flex flex-wrap gap-3 font-heading text-xs font-semibold uppercase tracking-wide">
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
