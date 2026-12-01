import type { ReactNode } from "react";
import NextLink from "next/link";
import Link from "@/components/DatasetLink";
import { ArrowUpRightIcon, GitCompareArrows } from "lucide-react";
import { CopyValueButton } from "@/features/variant-page/copy-button";
import { MAX_LOOKUP_RSIDS, isRsid } from "@/features/variant-page/lookup-contracts";
import { DatasetBuildValue } from "@/components/DatasetProvider";
import { consequenceAnnotation } from "@/lib/consequences";
import { DATASETS } from "@/lib/datasets";
import { cn, heroBandStyle } from "@/lib/utils";
import { canonicalVariantId, dbsnpUrl, gwasCatalogUrl } from "@/lib/variants";

export type HeroVariant = Readonly<{
  chrom: string;
  pos: number;
  ref: string;
  alt: string;
  /** null when the data did not load, so nothing is known: distinct from "no rsID on record". */
  rsids: readonly string[] | null;
  /** Nearest gene by position, if the source named one. */
  geneName: string | null;
  /** Variant-level VEP/SO consequence, if the source supplied one. */
  consequence?: string | null;
  gnomadHref: string | null;
  ucscHref: string | null;
}>;

function formatConsequence(raw: string): string {
  const formatted = raw
    .split("&")
    .map((part) => part.trim().replace(/_+/g, " "))
    .filter(Boolean)
    .join(", ");
  if (!formatted) return "";
  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

const heroAction = cn(
  "inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-[6px] border border-white/40 bg-white/[.08] px-3 text-[13px] font-semibold text-white sm:min-h-[38px]",
  "hover:bg-white/20 hover:text-white hover:no-underline focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#584199]",
);

/** A link out of the identity band, in a new tab, which it tells a screen reader. Shared with the links learned after load. */
export function OutsideLink({ href, title, children }: { href: string; title?: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" title={title} className={heroAction}>
      {children} <ArrowUpRightIcon className="size-3.5" aria-hidden="true" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

/**
 * One labelled fact. The rule between facts is drawn by the fact AFTER it, so
 * leaving one out (an unknown rsID, a variant with no nearest gene) never leaves
 * a dangling divider at the start of the row.
 */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="sm:border-l sm:border-white/25 sm:px-5 sm:first:border-l-0 sm:first:pl-0">
      <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-white/[.78]">{label}</dt>
      <dd className="mt-0.5 text-[15px] font-semibold">{children}</dd>
    </div>
  );
}

/**
 * The page's identity band: which variant this is, what is known to name it,
 * and where else to look. A server component: nothing here depends on the
 * reader's selection, so it paints before the interactive part hydrates.
 *
 * After gnomAD and UCSC come the old page's GWAS Catalog and dbSNP links, one of each for
 * every rsID the band names (the old page linked them only when the variant had an rsID,
 * and so does this: an unknown or absent rsID adds nothing). They are plain links, so they
 * need no request and appear with the page.
 *
 * `lookups` is a slot after the fixed links for the ones that are learned once the
 * page is up (ClinVar, PubMed, Open Targets). It is passed only for a variant that
 * loaded, so the skeleton and the failure states ask nothing.
 */
export function VariantHero({
  variant,
  lookups,
  compareHref,
}: {
  variant: HeroVariant;
  lookups?: ReactNode;
  compareHref?: string;
}) {
  const canonicalId = canonicalVariantId(variant);
  const consequence = consequenceAnnotation(variant.consequence);
  const formattedConsequence = consequence ? formatConsequence(consequence) : null;
  const shown = variant.rsids?.slice(0, MAX_LOOKUP_RSIDS) ?? [];
  const hidden = variant.rsids?.slice(MAX_LOOKUP_RSIDS) ?? [];
  /* The ids the band names and a link can be built for. The old page's with several rsIDs read "GWAS Catalog for rs1",
     "GWAS Catalog for rs2", then the same for dbSNP (its dbSNP links all pointed at the first id, which is not copied). */
  const linkable = [...new Set(shown.filter(isRsid))];
  return (
    <section
      aria-label="Variant"
      className="variant-hero pt-[clamp(18px,2.6vw,28px)] pb-[clamp(18px,2.6vw,26px)] leading-[normal] text-white"
      style={heroBandStyle()}
    >
      <div className="app-container flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
        <div className="min-w-0">
          <p className="mb-1.5 flex items-center gap-2 text-xs font-bold uppercase leading-[normal] tracking-[0.08em] text-white/85">
            <span>Variant</span>
            <span aria-hidden="true" className="text-white/[.78]">·</span>
            <span className="font-medium normal-case tracking-normal text-white/[.78]">Ref → Alt</span>
          </p>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
            {/* Inline on purpose: globals.css has an UNLAYERED `h1..h6 { font-family; font-weight }` rule
                that outranks every (layered) Tailwind utility, so `font-mono` alone is ignored. */}
            <h1
              className="break-words font-mono text-[length:clamp(24px,3.8vw,36px)] font-bold leading-[1.1] tracking-[-0.01em]"
              style={{ fontFamily: "var(--font-geist-mono, ui-monospace, monospace)" }}
            >
              {variant.chrom}:{variant.pos.toLocaleString("en-US")}{" "}
              <span title={`Reference ${variant.ref}, alternate ${variant.alt}`}>
                {variant.ref}
                <span aria-hidden="true" className="mx-1 font-sans font-normal text-white/80">→</span>
                {variant.alt}
              </span>
              <span className="sr-only"> (ref {variant.ref}, alt {variant.alt})</span>
            </h1>
            <CopyValueButton
              value={canonicalId}
              ariaLabel="Copy variant ID"
              title={`Copy ${canonicalId}`}
            />
          </div>
          <dl className="mt-4 flex flex-wrap gap-x-6 gap-y-3 sm:gap-x-0 sm:gap-y-2.5">
            {variant.rsids === null ? null : (
              <Fact label={variant.rsids.length > 1 ? "rsIDs" : "rsID"}>
                {variant.rsids.length === 0 ? (
                  <span className="text-[13px] font-medium text-white/85">No rsID on record</span>
                ) : (
                  <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-mono">
                      {shown.join(" ")}
                      {hidden.length > 0 ? (
                        <span className="ml-2 font-sans text-xs font-medium text-white/85" title={hidden.join(", ")}>
                          +{hidden.length} more
                        </span>
                      ) : null}
                    </span>
                    <CopyValueButton
                      value={shown.join(", ")}
                      ariaLabel="Copy rsID"
                      title={`Copy ${shown.join(", ")}`}
                      size="sm"
                    />
                  </span>
                )}
              </Fact>
            )}
            {variant.geneName ? (
              <Fact label="Nearest gene">
                <Link href={`/gene/${encodeURIComponent(variant.geneName)}`} className="font-mono text-white underline hover:text-white">
                  {variant.geneName}
                </Link>{" "}
                <span className="text-xs font-medium leading-[normal] text-white/[.78]">by position</span>
              </Fact>
            ) : null}
            {consequence && formattedConsequence ? (
              <Fact label="Consequence">
                <span title={consequence}>{formattedConsequence}</span>
              </Fact>
            ) : null}
            <Fact label="Build">
              <span title="Configured for this site, not attested by the source data"><DatasetBuildValue /></span>
            </Fact>
          </dl>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {compareHref ? (
            <NextLink
              href={compareHref}
              prefetch={false}
              title={`Compare this variant across all ${DATASETS.length} biobanks with allele alignment and a global forest plot`}
              className={cn(heroAction, "border-white/60 bg-white/15 hover:bg-white/25")}
            >
              <GitCompareArrows className="size-3.5" aria-hidden="true" />
              Compare {DATASETS.length} biobanks
            </NextLink>
          ) : null}
          {variant.gnomadHref ? <OutsideLink href={variant.gnomadHref}>gnomAD</OutsideLink> : null}
          {variant.ucscHref ? <OutsideLink href={variant.ucscHref}>UCSC</OutsideLink> : null}
          {linkable.map((rsid) => (
            <OutsideLink key={`gwas-${rsid}`} href={gwasCatalogUrl(rsid)} title={`Search the GWAS Catalog for ${rsid}`}>
              {linkable.length > 1 ? `GWAS Catalog for ${rsid}` : "GWAS Catalog"}
            </OutsideLink>
          ))}
          {linkable.map((rsid) => (
            <OutsideLink key={`dbsnp-${rsid}`} href={dbsnpUrl(rsid)} title={`dbSNP's page for ${rsid}`}>
              {linkable.length > 1 ? `dbSNP for ${rsid}` : "dbSNP"}
            </OutsideLink>
          ))}
          {lookups}
        </div>
      </div>
    </section>
  );
}
