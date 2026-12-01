import type { Metadata } from "next";
import Link from "next/link";
import { cn, focusRing } from "@/lib/utils";

export const metadata: Metadata = {
  title: "Page not found · PheMesh",
  description: "The requested page could not be found.",
};

const linkClass = cn(
  "inline-flex min-h-11 items-center rounded-[6px] border border-[#e2e4e8] px-4 text-foreground hover:bg-muted/70 hover:no-underline transition-hand",
  focusRing,
);

/**
 * Root 404 boundary for unmatched URLs across the application. Renders inside
 * `RootLayout` (outside `SiteLayout`), so it uses `next/link` directly without
 * depending on `DatasetProvider`.
 */
export default function NotFound() {
  return (
    <main className="min-h-screen bg-background">
      <div className="app-container py-16">
        <div className="max-w-xl rounded-[6px] border border-[#e2e4e8] bg-white p-6">
          <p className="font-heading text-xs uppercase tracking-wide text-muted-foreground">
            404
          </p>
          <h1 className="mt-1 font-heading text-2xl font-bold text-foreground">
            Page not found
          </h1>
          <p className="mt-2 text-sm text-foreground/70">
            We couldn&rsquo;t find that page. Check the address, or search across available datasets.
          </p>
          <div className="mt-6 flex flex-wrap gap-3 font-heading text-xs font-semibold uppercase tracking-wide">
            <Link href="/" className={linkClass}>
              Home
            </Link>
            <Link href="/search" className={linkClass}>
              Search all datasets
            </Link>
          </div>
        </div>
      </div>
    </main>
  );
}
