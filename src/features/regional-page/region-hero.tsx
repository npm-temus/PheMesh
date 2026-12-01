import Link from "@/components/DatasetLink";
import { ArrowLeftIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { cn, heroBandStyle } from "@/lib/utils";

const action = cn(
  "inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-[6px] border border-white/40 bg-white/[.08] px-3.5 text-[13px] font-semibold text-white transition-colors sm:min-h-[38px]",
  "hover:bg-white/20 hover:text-white hover:no-underline focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#584199]",
);

/**
 * The page's identity band, in the phenotype page's own: which phenotype this is
 * a region of, and the way back to its Manhattan plot. A server component: none
 * of it depends on the reader's view of the plot, so it paints before the
 * interactive part hydrates. Inline background, like the other bands, so a stale
 * stylesheet cannot leave white text on white.
 */
export function RegionHero({ label, traitHref, windowText }: { label: string; traitHref: string; windowText: string }) {
  return (
    <section
      aria-label="Regional association overview"
      className="region-hero pt-[clamp(14px,2vw,22px)] pb-[clamp(18px,2.4vw,26px)] leading-[normal] text-white"
      style={heroBandStyle()}
    >
      <div className="app-container">
        <nav aria-label="Breadcrumb" className="mb-3 text-sm text-white/80">
          <ol className="hidden flex-wrap items-center gap-1.5 sm:flex">
            <li><Link href="/" className="text-white/85 hover:text-white hover:underline">Home</Link></li>
            <li aria-hidden="true" className="inline-flex opacity-70"><ChevronRightIcon className="size-3.5" /></li>
            <li><Link href="/phenotypes" className="text-white/85 hover:text-white hover:underline">Phenotypes</Link></li>
            <li aria-hidden="true" className="inline-flex opacity-70"><ChevronRightIcon className="size-3.5" /></li>
            <li><Link href={traitHref} className="text-white/85 first-letter:uppercase hover:text-white hover:underline">{label}</Link></li>
            <li aria-hidden="true" className="inline-flex opacity-70"><ChevronRightIcon className="size-3.5" /></li>
            <li aria-current="page" className="inline-block font-bold text-white">Region</li>
          </ol>
          <Link
            href={traitHref}
            className="-my-3 inline-flex min-h-11 items-center gap-1 font-semibold text-white hover:text-white hover:underline sm:hidden"
          >
            <ChevronLeftIcon className="size-4" aria-hidden="true" />
            {label}
          </Link>
        </nav>
        <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
          <div className="min-w-0">
            <p className="mb-1.5 text-xs font-bold uppercase tracking-[0.08em] text-white/85">Regional association</p>
            <h1 className="break-words text-[length:clamp(26px,4.2vw,40px)] font-bold leading-[1.1] tracking-[-0.01em] first-letter:uppercase">
              {label}
            </h1>
            <p className="mb-0 mt-1.5 font-mono text-[13px] text-white/85">{windowText}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link href={traitHref} className={action}>
              <ArrowLeftIcon className="size-3.5 shrink-0" aria-hidden="true" />
              Manhattan plot
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
