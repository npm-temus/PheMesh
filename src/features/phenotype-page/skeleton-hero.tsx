import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { heroBandStyle } from "@/lib/utils";

const PULSE = "animate-pulse bg-white/25 motion-reduce:animate-none";

/**
 * The identity band while the results load. The label is not known until the
 * data is (the URL carries only the trait id), so a pulsing bar stands where it
 * will be; everything else is the real band's own chrome, with the same outer
 * padding, type sizes and 44/38px button heights as `PhenotypeHero`, so the page
 * does not move when the real one replaces it. Both breakpoints of its
 * breadcrumb are mirrored: a phone shows the back row, not the trail.
 *
 * A server component, and wholly decorative: it has no heading or landmark of
 * its own (the real band brings those), and the loading announcement lives in
 * `PhenotypeSkeleton`'s status region.
 */
export function SkeletonHero() {
  return (
    <section
      aria-hidden="true"
      className="py-[clamp(14px,2vw,20px)] pb-[clamp(16px,2.2vw,22px)] leading-[normal] text-white"
      style={heroBandStyle()}
    >
      <div className="app-container">
        <div className="mb-2.5 text-sm text-white/80">
          <div className="hidden flex-wrap items-center gap-1.5 sm:flex">
            <span className="text-white/85">Home</span>
            <span className="inline-flex opacity-70"><ChevronRightIcon className="size-3.5" /></span>
            <span className="text-white/85">Phenotypes</span>
            <span className="inline-flex opacity-70"><ChevronRightIcon className="size-3.5" /></span>
            <span className={`block h-3.5 w-[180px] rounded-[3px] ${PULSE}`} />
          </div>
          <span className="-my-3 inline-flex min-h-11 items-center gap-1 font-semibold text-white sm:hidden">
            <ChevronLeftIcon className="size-4" />
            Phenotypes
          </span>
        </div>
        <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
          <div className="min-w-0">
            <p className="mb-1.5 text-xs font-bold uppercase tracking-[0.08em] text-white/85">Phenotype</p>
            {/* One line of the title: 1.1em of its own clamped size, the real h1's leading. */}
            <div className="flex h-[1.1em] items-center text-[length:clamp(26px,4.2vw,40px)]">
              <span className={`block h-[0.7em] w-[min(72vw,340px)] rounded-[4px] ${PULSE}`} />
            </div>
            {/* Mirrors PhenotypeHero's metadata pill row (category, code, genome build, sample counts) to avoid stream-commit CLS. */}
            <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px] leading-5">
              <span className="h-6 w-[88px] rounded-[4px] border border-white/25 bg-white/[.10]" />
              <span className="h-6 w-[64px] rounded-[4px] border border-white/20 bg-white/[.08]" />
              <span className="h-6 w-[92px] rounded-[4px] border border-white/20 bg-white/[.08]" />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="h-11 w-[132px] rounded-[6px] border border-white/40 bg-white/[.08] sm:h-[38px]" />
          </div>
        </div>
      </div>
    </section>
  );
}
