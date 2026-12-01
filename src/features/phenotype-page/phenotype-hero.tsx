import Link from "@/components/DatasetLink";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { formatCount } from "@/features/variant-page/format";
import { cn, formatCategoryLabel, heroBandStyle } from "@/lib/utils";

export type PhenotypeHeroSamples = Readonly<{
  total?: number | null;
  cases?: number | null;
  controls?: number | null;
}>;

const heroFocusRing =
  "rounded-[4px] focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#584199]";

const action = cn(
  "inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-[6px] border border-white/40 bg-white/[.08] px-3 text-[13px] font-semibold text-white sm:min-h-[38px]",
  "hover:bg-white/20 hover:text-white hover:no-underline focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#584199]",
);

function formatHeroSamples(samples: PhenotypeHeroSamples | null | undefined): string | null {
  if (!samples) return null;
  const hasCases = samples.cases != null && Number.isFinite(samples.cases);
  const hasControls = samples.controls != null && Number.isFinite(samples.controls);
  const hasTotal = samples.total != null && Number.isFinite(samples.total);
  if (hasCases && hasControls) {
    return `${formatCount(samples.cases!)} cases · ${formatCount(samples.controls!)} controls`;
  }
  const parts: string[] = [];
  if (hasCases) parts.push(`${formatCount(samples.cases!)} cases`);
  if (hasControls) parts.push(`${formatCount(samples.controls!)} controls`);
  if (hasTotal) parts.push(`${formatCount(samples.total!)} samples`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * The page's identity band: which phenotype this is, and the one thing a reader
 * wants to do with it straight away (jump to the candidate loci). A server
 * component: nothing here depends on the reader's selection, so it paints before
 * the interactive part hydrates.
 *
 * `first-letter:uppercase`, never `uppercase` or `capitalize`: only the leading
 * character is display-cased. Case is semantic in metabolite nomenclature
 * (cis-, N-acetyl-, L-/D-), so `capitalize` would rewrite every word's initial.
 * It is CSS only, so copy-paste and the details strip carry the true casing.
 */
export function PhenotypeHero({
  label,
  linkToLoci = true,
  eyebrow = "Phenotype",
  subtitle,
  category,
  code,
  samples,
  genomeBuild,
  sourceTest,
  catalogLabel = "Phenotypes",
  catalogHref = "/phenotypes",
  jumpAction,
}: {
  label: string;
  linkToLoci?: boolean;
  eyebrow?: string;
  subtitle?: string;
  category?: string | null;
  code?: string | null;
  samples?: PhenotypeHeroSamples | null;
  genomeBuild?: string | null;
  /** Exact supplied model/test name when available (e.g. ADD-CONDTL). */
  sourceTest?: string | null;
  catalogLabel?: string;
  catalogHref?: string;
  jumpAction?: { href: string; label: string };
}) {
  const jump = jumpAction ?? (linkToLoci ? { href: "#candidate-loci", label: "Candidate loci" } : null);
  const trimmedCategory = category?.trim() || null;
  const trimmedCode = code?.trim() || null;
  const showCode = trimmedCode !== null && trimmedCode.toLowerCase() !== label.trim().toLowerCase();
  const trimmedBuild = genomeBuild?.trim() || null;
  const isConditionalMainEffect = sourceTest === "ADD-CONDTL";
  const sampleText = formatHeroSamples(samples);
  const hasMetadata = Boolean(trimmedCategory || showCode || trimmedBuild || sampleText || isConditionalMainEffect);

  return (
    <section
      aria-label="Phenotype"
      className="py-[clamp(14px,2vw,20px)] pb-[clamp(16px,2.2vw,22px)] leading-[normal] text-white"
      style={heroBandStyle()}
    >
      <div className="app-container">
        <nav aria-label="Breadcrumb" className="mb-2.5 text-sm text-white/80">
          <ol className="hidden flex-wrap items-center gap-1.5 sm:flex">
            <li><Link href="/" className={cn("text-white/85 hover:text-white hover:underline", heroFocusRing)}>Home</Link></li>
            <li aria-hidden="true" className="inline-flex opacity-70"><ChevronRightIcon className="size-3.5" /></li>
            <li><Link href={catalogHref} className={cn("text-white/85 hover:text-white hover:underline", heroFocusRing)}>{catalogLabel}</Link></li>
            <li aria-hidden="true" className="inline-flex opacity-70"><ChevronRightIcon className="size-3.5" /></li>
            <li aria-current="page" className="inline-block font-bold text-white first-letter:uppercase">{label}</li>
          </ol>
          <Link
            href={catalogHref}
            className={cn("-my-3 inline-flex min-h-11 items-center gap-1 font-semibold text-white hover:text-white hover:underline sm:hidden", heroFocusRing)}
          >
            <ChevronLeftIcon className="size-4" aria-hidden="true" />
            {catalogLabel}
          </Link>
        </nav>
        <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
          <div className="min-w-0">
            <p className="mb-1.5 text-xs font-bold uppercase tracking-[0.08em] text-white/85">{eyebrow}</p>
            <h1 className="break-words text-[length:clamp(26px,4.2vw,40px)] font-bold leading-[1.1] tracking-[-0.01em] first-letter:uppercase">
              {label}
            </h1>
            {hasMetadata ? (
              <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px] leading-5 text-white/90">
                {trimmedCategory ? (
                  <Link
                    href={`/phenotypes?cat=${encodeURIComponent(trimmedCategory)}`}
                    prefetch={false}
                    className={cn(
                      "inline-flex min-h-6 items-center rounded-[4px] border border-white/25 bg-white/[.10] px-2 py-0.5 text-xs font-semibold leading-none text-white transition-colors hover:bg-white/20 hover:text-white hover:no-underline",
                      heroFocusRing,
                    )}
                  >
                    {formatCategoryLabel(trimmedCategory)}
                  </Link>
                ) : null}
                {showCode ? (
                  <span className="inline-flex min-h-6 items-center rounded-[4px] border border-white/20 bg-white/[.08] px-1.5 py-0.5 font-mono text-xs font-medium leading-none text-white">
                    {trimmedCode}
                  </span>
                ) : null}
                {trimmedBuild ? (
                  <span
                    title="Configured genome build for this dataset"
                    className="inline-flex min-h-6 items-center gap-1 rounded-[4px] border border-white/20 bg-white/[.08] px-2 py-0.5 text-xs font-medium leading-none text-white"
                  >
                    <span className="text-white/90">Build:</span>
                    <span className="font-mono font-semibold text-white">{trimmedBuild}</span>
                  </span>
                ) : null}
                {isConditionalMainEffect ? (
                  <span
                    title="Main genotype effect estimated conditionally in a genotype-by-environment interaction model (at covariate reference E = 0), rather than a standard marginal additive GWAS."
                    className="inline-flex min-h-6 items-center rounded-[4px] border border-amber-200/60 bg-black/20 px-2 py-0.5 text-xs font-semibold leading-none text-amber-100"
                  >
                    Conditional main effect · ADD-CONDTL
                  </span>
                ) : null}
                {sampleText ? (
                  <>
                    {trimmedCategory || showCode || trimmedBuild || isConditionalMainEffect ? <span aria-hidden="true" className="text-white/60">·</span> : null}
                    <span className="tabular-nums text-white/95">{sampleText}</span>
                  </>
                ) : null}
              </div>
            ) : null}
            {subtitle ? <p className="mt-2.5 text-[13px] leading-5 text-white/85">{subtitle}</p> : null}
          </div>
          {/* The whole row, not just the link: with nothing in it, an empty flex child would still sit in
              `justify-between` and, once wrapped under a long title, add a row gap of blank space. */}
          {jump ? (
            <div className="flex flex-wrap items-center gap-2">
              <a href={jump.href} className={action}>
                {jump.label} <span aria-hidden="true">↓</span>
              </a>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
