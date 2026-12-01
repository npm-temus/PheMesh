import { SkeletonHero } from "@/features/variant-page/skeleton-hero";

/**
 * Shown while the variant's results load. Shaped like the page it becomes, so
 * the layout does not jump: an identity band, then the evidence card (heading,
 * plot, a few table rows) beside the inspector rail.
 */
export function VariantSkeleton() {
  return (
    <div data-variant-page-loading="true">
      <SkeletonHero />
      <div role="status" aria-live="polite" className="app-container pt-7">
        <span className="sr-only">Loading phenotype associations for this variant</span>
        <div aria-hidden="true" className="grid items-start gap-6 min-[1100px]:grid-cols-[minmax(0,1fr)_360px]">
          <div className="min-w-0 rounded-[6px] border border-[#e2e4e8] bg-white">
            <div className="px-5 pb-4 pt-[18px]">
              <div className="h-3 w-[90px] rounded-[2px] bg-[#e9ebf0]" />
              <div className="mt-3 h-6 w-[420px] max-w-[80%] rounded-[2px] bg-[#e9ebf0]" />
              <div className="mt-3 h-3.5 w-[560px] max-w-full rounded-[2px] bg-[#eef0f4]" />
            </div>
            <div className="grid h-[340px] place-items-center border-t border-[#e2e4e8] text-[13px] text-muted-foreground">
              Preparing the association landscape&hellip;
            </div>
            {Array.from({ length: 4 }, (_, index) => (
              <div key={index} className="h-[60px] border-t border-[#eceef2]" />
            ))}
          </div>
          <div className="hidden h-[420px] rounded-[6px] border border-[#e2e4e8] bg-white min-[1100px]:block" />
        </div>
      </div>
    </div>
  );
}
