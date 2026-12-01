import Link from "@/components/DatasetLink";
import { cn, focusRing, heroBandStyle } from "@/lib/utils";

const link = cn(
  "inline-flex min-h-11 items-center rounded-[6px] border border-[#e2e4e8] bg-white px-4 text-[13px] font-semibold hover:bg-muted hover:no-underline",
  focusRing,
);

/** What a region that could not be read says. Each is a statement about the data, not about the request's syntax. */
export const REGION_FAILURE_TEXT: Readonly<Record<string, string>> = {
  series_missing: "This phenotype was not analyzed in that ancestry in this release, so there is no regional result to show.",
  density_limit_exceeded: "That window holds too many variants to draw. Open a narrower region.",
  region_too_wide: "That region is wider than the 500 kb the plot can draw.",
  source_invalid: "The supplied regional association data could not be validated, so no results are shown.",
  source_unavailable: "The upstream association source is temporarily unavailable. Please try again shortly.",
  no_valid_release: "The association data for this release could not be read.",
  genome_build_unconfirmed: "The dataset’s genome build is unconfirmed or incompatible with this reader, so regional associations are unavailable.",
  unknown_failure: "The regional association could not be loaded.",
};

/**
 * A region page with no plot to draw: a stated reason, and the two ways on. A
 * server component, so it paints with the page and has nothing to hydrate.
 */
export function RegionUnavailable({ code, traitHref }: { code: string; traitHref: string }) {
  return (
    <div className="app-container pt-7">
      <div role="alert" className="mx-auto max-w-[560px] rounded-[6px] border border-[#e2e4e8] bg-white p-8 text-center">
        <p className="m-0 text-sm text-caution">{REGION_FAILURE_TEXT[code] ?? REGION_FAILURE_TEXT.unknown_failure}</p>
        <p className="mb-0 mt-2 font-mono text-xs text-muted-foreground">{code}</p>
        <div className="mt-5 flex flex-wrap justify-center gap-3">
          <Link href={traitHref} className={link}>Manhattan plot</Link>
          <Link href="/phenotypes" className={link}>Browse phenotypes</Link>
        </div>
      </div>
    </div>
  );
}

/**
 * Shown while the region's rows load, shaped like what replaces it: the band, the
 * details strip and a plot-sized card, so nothing jumps when the real page lands.
 */
export function RegionSkeleton() {
  return (
    <div data-region-page-loading="true">
      <section
        aria-hidden="true"
        className="py-[clamp(16px,2.4vw,26px)] pb-[clamp(20px,2.8vw,30px)] leading-[normal] text-white"
        style={heroBandStyle()}
      >
        <div className="app-container">
          <div className="mb-4 h-4 w-[260px] max-w-full animate-pulse rounded-[3px] bg-white/25 motion-reduce:animate-none" />
          <p className="mb-2 text-xs font-bold uppercase tracking-[0.08em] text-white/85">Regional association</p>
          <div className="h-[clamp(26px,4.2vw,40px)] w-[min(72vw,340px)] animate-pulse rounded-[4px] bg-white/25 motion-reduce:animate-none" />
        </div>
      </section>
      <div role="status" aria-live="polite" className="app-container pt-6">
        <span className="sr-only">Loading the regional association</span>
        <div aria-hidden="true" className="grid gap-6">
          <div className="h-[84px] rounded-[6px] border border-[#e2e4e8] bg-white" />
          <div className="grid h-[520px] place-items-center rounded-[6px] border border-[#e2e4e8] bg-white text-[13px] text-muted-foreground">
            Preparing the regional plot&hellip;
          </div>
        </div>
      </div>
    </div>
  );
}
