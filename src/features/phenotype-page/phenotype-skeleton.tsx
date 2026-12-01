import { AncestryTilesSkeleton } from "@/features/phenotype-page/ancestry-tiles";
import { SkeletonHero } from "@/features/phenotype-page/skeleton-hero";

/**
 * Shown while the phenotype's plot and loci load. Shaped like the page it
 * becomes, so the layout does not jump: the identity band, the ancestry tiles,
 * then the plot and table in the left column beside the inspector.
 */
export function PhenotypeSkeleton() {
  return (
    <div data-phenotype-page-loading="true">
      <SkeletonHero />
      <div className="app-container pt-4">
        <AncestryTilesSkeleton />
      </div>
      <div role="status" aria-live="polite" className="app-container pt-3.5">
        <span className="sr-only">Loading phenotype results</span>
        <div aria-hidden="true" className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
          <span className="h-11 w-[212px] rounded-[6px] border border-[#e2e4e8] bg-white sm:h-[38px]" />
          <span className="h-11 w-[148px] rounded-[6px] border border-[#e2e4e8] bg-white sm:h-[38px]" />
        </div>
        <div aria-hidden="true" className="grid items-start gap-6 min-[1100px]:grid-cols-[minmax(0,1fr)_352px]">
          <div className="grid min-w-0 gap-8">
            <div className="grid h-[460px] place-items-center rounded-[6px] border border-[#e2e4e8] bg-white text-[13px] text-muted-foreground sm:h-[540px]">
              Preparing the Manhattan plot&hellip;
            </div>
            <div className="h-[260px] rounded-[6px] border border-[#e2e4e8] bg-white" />
          </div>
          <div className="hidden h-[540px] rounded-[6px] border border-[#e2e4e8] bg-white min-[1100px]:block" />
        </div>
      </div>
    </div>
  );
}
