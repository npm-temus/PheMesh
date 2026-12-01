import { heroBandStyle } from "@/lib/utils";

/**
 * Shown while a group comparison loads, shaped like the page it becomes: the
 * purple band with the page's eyebrow, the group picker, then a plot-sized card.
 * `regional` is the paired regional view (`/compare/<trait>/<region>`), whose
 * plot card is taller than the Miami plot's. Each view keeps its own marker
 * attribute; it is spread in, so the other one is absent rather than
 * `undefined`, which the RSC payload would still carry.
 */
export function ComparisonSkeleton({ regional }: { regional: boolean }) {
  return (
    <div {...(regional ? { "data-compare-region-page-loading": "true" } : { "data-compare-page-loading": "true" })}>
      <section
        aria-hidden="true"
        className="py-[clamp(16px,2.4vw,26px)] pb-[clamp(20px,2.8vw,30px)] leading-[normal] text-white"
        style={heroBandStyle()}
      >
        <div className="app-container">
          <p className="mb-2 text-xs font-bold uppercase tracking-[0.08em] text-white/85">
            {regional ? "Regional comparison" : "Miami comparison"}
          </p>
          <div className="h-[clamp(26px,4.2vw,40px)] w-[min(72vw,340px)] animate-pulse rounded-[4px] bg-white/25 motion-reduce:animate-none" />
          <div className="mt-3 h-4 w-[min(85vw,420px)] animate-pulse rounded-[3px] bg-white/20 motion-reduce:animate-none" />
        </div>
      </section>
      <div role="status" aria-live="polite" className="app-container grid gap-6 py-8">
        <span className="sr-only">{regional ? "Loading regional group comparison" : "Loading group comparison"}</span>
        <div aria-hidden="true" className="grid gap-6">
          <div className="h-5 w-36 animate-pulse rounded-[3px] bg-muted motion-reduce:animate-none" />
          <div className="h-[84px] rounded border border-[#e2e4e8] bg-white" />
          <div
            className={
              regional
                ? "grid h-[460px] place-items-center rounded-[6px] border border-[#e2e4e8] bg-white text-[13px] text-muted-foreground"
                : "grid h-[420px] place-items-center rounded-[6px] border border-[#e2e4e8] bg-white text-[13px] text-muted-foreground"
            }
          >
            {regional ? "Preparing the regional comparison…" : "Preparing the Miami comparison…"}
          </div>
        </div>
      </div>
    </div>
  );
}
