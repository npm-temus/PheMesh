import { heroBandStyle } from "@/lib/utils";

/**
 * Shown while the gene page loads. Shaped like the page it becomes, so the
 * layout does not jump: the identity band with its stat placeholders, then the
 * locus view and the card below it beside the gene information sidebar.
 */
export function GeneSkeleton() {
  return (
    <div data-gene-page-loading="true">
      <section
        aria-hidden="true"
        className="pt-[clamp(18px,2.6vw,28px)] pb-[clamp(18px,2.6vw,26px)] leading-[normal] text-white"
        style={heroBandStyle()}
      >
        <div className="app-container">
          <p className="mb-1.5 text-xs font-bold uppercase tracking-[0.08em] text-white/85">Gene</p>
          <div className="h-[clamp(26px,3.8vw,38px)] w-[min(60vw,240px)] animate-pulse rounded-[4px] bg-white/25 motion-reduce:animate-none" />
          <div className="mt-4 flex flex-wrap gap-6">
            <div className="h-9 w-44 animate-pulse rounded-[4px] bg-white/20 motion-reduce:animate-none" />
            <div className="h-9 w-28 animate-pulse rounded-[4px] bg-white/20 motion-reduce:animate-none" />
            <div className="h-9 w-24 animate-pulse rounded-[4px] bg-white/20 motion-reduce:animate-none" />
          </div>
        </div>
      </section>
      <div role="status" aria-live="polite" className="app-container pt-6 pb-8">
        <span className="sr-only">Loading gene associations</span>
        <div aria-hidden="true" className="grid items-start gap-6 min-[1100px]:grid-cols-[minmax(0,1fr)_320px]">
          <div className="grid min-w-0 gap-6">
            <div className="grid h-[380px] place-items-center rounded-[6px] border border-[#e2e4e8] bg-white text-[13px] text-muted-foreground">
              Preparing the gene locus view&hellip;
            </div>
            <div className="h-[260px] rounded-[6px] border border-[#e2e4e8] bg-white" />
          </div>
          <div className="hidden h-[320px] rounded-[6px] border border-[#e2e4e8] bg-white min-[1100px]:block" />
        </div>
      </div>
    </div>
  );
}
