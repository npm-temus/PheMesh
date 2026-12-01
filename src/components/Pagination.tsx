"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useDatasetRouter as useRouter } from "@/lib/dataset-router";
import { Button } from "@/components/ui/Button";

/**
 * Prev / page / next control that drives the `page` query param while
 * preserving every other param (search, sort, sidebar facets). Used at the
 * bottom of the list tables so you can page without scrolling back to the top;
 * navigating returns to the top of the new page.
 */
export default function Pagination({
  page,
  totalPages,
}: {
  page: number;
  totalPages: number;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  if (totalPages <= 1) return null;

  const go = (p: number) => {
    const target = Math.min(totalPages, Math.max(1, Math.floor(p)));
    const params = new URLSearchParams(searchParams.toString());
    if (target <= 1) params.delete("page");
    else params.set("page", String(target));
    const qs = params.toString();
    router.push(qs ? `${pathname}?${qs}` : pathname); // default scroll-to-top
  };

  return (
    <nav aria-label="Pagination" className="mt-5 flex items-center justify-center gap-3">
      <Button type="button" variant="secondary" size="sm" onClick={() => go(page - 1)} disabled={page <= 1}>
        <span aria-hidden="true" className="mr-1.5">←</span>Previous
      </Button>
      <span className="px-1 text-[13px] font-medium tabular-nums text-foreground/80">
        Page {page} of {totalPages}
      </span>
      <Button type="button" variant="secondary" size="sm" onClick={() => go(page + 1)} disabled={page >= totalPages}>
        Next<span aria-hidden="true" className="ml-1.5">→</span>
      </Button>
    </nav>
  );
}
