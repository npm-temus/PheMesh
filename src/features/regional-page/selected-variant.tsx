import type { ReactNode } from "react";
import Link from "@/components/DatasetLink";
import { ArrowRightIcon, CheckIcon, ExternalLinkIcon } from "lucide-react";
import { ROW_AF, ROW_ALT, ROW_BETA, ROW_GENE, ROW_P, ROW_REF, ROW_RSID, ROW_SE, variantIdOf, type CatalogEntry, type RegionRow } from "@/features/regional-page/contracts";
import { formatCatalogPValue } from "@/features/regional-page/geometry";
import { LD_REFERENCE_COLOR, ldColor } from "@/features/regional-page/ld";
import { geneRegionHref } from "@/features/regional-page/links";
import { labelOfRow } from "@/features/regional-page/model";
import { variantHref } from "@/features/phenotype-page/links";
import { effectGlyph, formatBeta, formatFreq, formatOddsRatio, formatSe } from "@/features/variant-page/format";
import { PValueText } from "@/features/variant-page/p-value-text";
import { isGenomeWideSignificant, type Ancestry } from "@/lib/constants";
import { isPValueUnderflow } from "@/lib/pvalues";
import { cn, focusRing } from "@/lib/utils";
import { dbsnpUrl, gwasCatalogUrl } from "@/lib/variants";

function Stat({
  label,
  note,
  noteTitle,
  children,
}: {
  label: string;
  note?: ReactNode;
  noteTitle?: string;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0 rounded-[6px] border border-[#e2e4e8] bg-white px-3 py-2.5">
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className="mt-1.5 font-mono text-base font-semibold tabular-nums">{children}</dd>
      {note ? (
        <dd title={noteTitle} className="mt-1 break-words text-[11px] leading-[1.35] text-muted-foreground">
          {note}
        </dd>
      ) : null}
    </div>
  );
}

const action =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-[6px] border border-[#e2e4e8] bg-white px-3 text-[13px] font-semibold hover:bg-muted hover:no-underline aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-white sm:min-h-[38px]";

/**
 * The variant selected in the plot or the table: its numbers, and the two things
 * to do with it, which are the two the old PheWeb page's tooltip offered -- go to
 * its PheWAS ("Go to PheWAS") and make it the LD reference ("Make LD Reference").
 */
export function SelectedVariant({
  chrom,
  row,
  trait,
  ancestry,
  r2,
  isReference,
  ldActive,
  effectScale,
  catalog,
  onUseAsReference,
  onClear,
}: {
  chrom: string;
  row: RegionRow;
  trait: string;
  ancestry: Ancestry;
  /** r² with the reference, when there is one. */
  r2: number | undefined;
  isReference: boolean;
  /** LD colouring is on for the plot, so r² is a thing the variant can have or lack. */
  ldActive: boolean;
  /** Confirmed effect scale: show OR = exp(β) only when the model is confirmed log-odds (e.g. SAIGE/Regenie logistic/FinnGen). */
  effectScale?: "log_odds";
  /** The best GWAS Catalog claim at this position, when the catalog is loaded and has one. */
  catalog?: CatalogEntry | null;
  onUseAsReference: () => void;
  onClear: () => void;
}) {
  const p = row[ROW_P];
  const ref = row[ROW_REF];
  const alt = row[ROW_ALT];
  const beta = row[ROW_BETA];
  const se = row[ROW_SE];
  const af = row[ROW_AF];
  const atFloor = isPValueUnderflow(p);
  const hasBeta = beta !== null && Number.isFinite(beta);
  const oddsRatio = effectScale === "log_odds" && hasBeta ? formatOddsRatio(beta) : null;
  const hasAf = af !== null && Number.isFinite(af);
  const seUnderflow = atFloor && hasBeta && (se === 0 || se === null);
  const significant = isGenomeWideSignificant(p);
  const variantId = variantIdOf(chrom, row);
  const gene = row[ROW_GENE];
  const rsid = row[ROW_RSID];
  return (
    <section aria-label="Selected variant" className="border-t border-[#e2e4e8] bg-[#faf9fd] px-4 py-3.5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <p className="m-0 text-[10px] font-bold uppercase tracking-[0.12em] text-[#74628f]">Selected variant</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h3 className="m-0 break-words font-mono text-[17px] font-bold leading-[1.25]">
              {labelOfRow(chrom, row)}
            </h3>
            <span className="inline-flex max-w-full items-center break-all rounded-[4px] border border-[#e2e4e8] bg-white px-1.5 py-0.5 font-mono text-[11px] font-medium leading-[1.3] text-[#4b5563]">
              Ref {ref} · Alt {alt}
            </span>
          </div>
          <p className="mb-0 mt-1 break-words font-mono text-[12.5px] text-[#4b5563]">
            {row[ROW_RSID] ?? "No rsID"} ·{" "}
            {gene ? (
              /* The gene's page for THIS phenotype and ancestry, with this variant in view: a bare `/gene/<name>` opened its strongest phenotype. */
              <Link href={geneRegionHref(gene, { trait, ancestry, focus: variantId })} prefetch={false} className="text-foreground hover:underline">
                {gene}
              </Link>
            ) : (
              "no nearby gene"
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link href={variantHref(variantId, trait)} prefetch={false} className={cn(action, focusRing)}>
            This variant across all phenotypes
            <ArrowRightIcon className="size-3.5" aria-hidden="true" />
          </Link>
          <button
            type="button"
            aria-disabled={isReference ? true : undefined}
            title={isReference ? "This variant is the active LD reference" : undefined}
            onClick={isReference ? undefined : onUseAsReference}
            className={cn(
              isReference
                ? "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-[6px] border border-dashed border-[#584199]/35 bg-[#584199]/[.07] px-3 text-[13px] font-semibold text-[#584199] aria-disabled:cursor-default sm:min-h-[38px]"
                : action,
              focusRing,
            )}
          >
            {isReference ? (
              <>
                <span
                  aria-hidden="true"
                  style={{
                    display: "inline-block",
                    width: 8,
                    height: 8,
                    borderRadius: 1,
                    background: LD_REFERENCE_COLOR,
                    transform: "rotate(45deg)",
                    flex: "none",
                  }}
                />
                <CheckIcon className="size-3.5 shrink-0" aria-hidden="true" />
              </>
            ) : null}
            {isReference ? "Current LD reference" : "Use as LD reference"}
          </button>
          <button type="button" onClick={onClear} className={cn(action, focusRing)}>
            Clear
          </button>
        </div>
      </div>
      {/* The old tooltip's "See hits in GWAS catalog", and the dbSNP page the LocusZoom catalog tooltip also offered. */}
      {catalog || rsid ? (
        <p className="mb-0 mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] leading-[1.5] text-[#4b5563]">
          {catalog ? (
            <span>
              In the GWAS Catalog: <span className="font-semibold text-foreground">{catalog.trait}</span>
              {" "}(p = {formatCatalogPValue(catalog.logP)}){catalog.count > 1 ? `, ${catalog.count} entries at this position` : ""}
            </span>
          ) : null}
          {rsid ? (
            <>
              <a href={gwasCatalogUrl(rsid)} target="_blank" rel="noopener noreferrer" className={cn("inline-flex items-center gap-1 rounded font-semibold text-[#2d5da1] hover:text-[#584199] hover:underline", focusRing)}>
                See hits in GWAS Catalog <ExternalLinkIcon className="size-3" aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span>
              </a>
              <a href={dbsnpUrl(rsid)} target="_blank" rel="noopener noreferrer" className={cn("inline-flex items-center gap-1 rounded font-semibold text-[#2d5da1] hover:text-[#584199] hover:underline", focusRing)}>
                dbSNP <ExternalLinkIcon className="size-3" aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span>
              </a>
            </>
          ) : null}
        </p>
      ) : null}
      <dl className="m-0 mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-5">
        <Stat label="P-value">
          <PValueText p={p} atFloor={atFloor} significant={significant} className="text-base" />
        </Stat>
        <Stat
          label="Effect (β)"
          note={
            hasBeta
              ? oddsRatio !== null
                ? `OR ${oddsRatio} · per alt ${alt} (effect allele unverified)`
                : `per alt ${alt} (effect allele unverified)`
              : undefined
          }
          noteTitle={
            hasBeta
              ? oddsRatio !== null
                ? "Odds ratio exp(β) from confirmed log-odds model; effect direction follows source allele orientation (effect allele unverified)."
                : "Effect direction follows source allele orientation (effect allele unverified)."
              : undefined
          }
        >
          <span aria-hidden="true" className="mr-[5px] text-[10px] text-[#4b5563]">{effectGlyph(beta)}</span>
          {formatBeta(beta)}
        </Stat>
        <Stat
          label="Standard error"
          note={seUnderflow ? "Unavailable (p < 10⁻³⁰⁰)" : undefined}
          noteTitle={seUnderflow ? "Standard error is unavailable because the source reports 0 or omits SE when the p-value underflows floating-point precision (< 10⁻³⁰⁰)." : undefined}
        >
          {formatSe(se)}
        </Stat>
        <Stat label="AF" note={hasAf ? `alt allele ${alt}` : undefined}>
          {formatFreq(af)}
        </Stat>
        <Stat label="r² with reference" note={ldActive && isReference ? "Active LD reference" : undefined}>
          {!ldActive ? (
            "—"
          ) : isReference ? (
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                style={{
                  display: "inline-block",
                  width: 9,
                  height: 9,
                  borderRadius: 1,
                  background: LD_REFERENCE_COLOR,
                  transform: "rotate(45deg) scale(1.1)",
                }}
              />
              1.000
            </span>
          ) : r2 === undefined ? (
            <span className="text-sm font-medium text-muted-foreground">not available</span>
          ) : (
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" style={{ display: "inline-block", width: 10, height: 10, borderRadius: 999, background: ldColor(r2) }} />
              {r2.toFixed(3)}
            </span>
          )}
        </Stat>
      </dl>
    </section>
  );
}
