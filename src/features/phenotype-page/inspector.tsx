"use client";
import type { GenomeBuild } from "@/lib/genomics/genome-build";

import { memo, useEffect, useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import Link from "@/components/DatasetLink";
import PValue from "@/components/PValue";
import { ArrowRightIcon, ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react";
import type { Missing } from "@/features/phenotype-page/explorer-state";
import { isGenomeWide, locusLabel, type Locus } from "@/features/phenotype-page/locus";
import { variantHref } from "@/features/phenotype-page/links";
import { geneRegionHref, variantRegionHref } from "@/features/regional-page/links";
import { effectGlyph, formatBeta, formatConsequence, formatCount, formatFreq, formatSe } from "@/features/variant-page/format";
import type { Ancestry } from "@/lib/constants";
import { isPValueUnderflow } from "@/lib/pvalues";
import { cn, focusRing } from "@/lib/utils";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function isFocusableVisible(el: HTMLElement): boolean {
  if (el.hidden || el.getAttribute("aria-hidden") === "true") return false;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") return false;
  const hasLayout = document.documentElement.offsetHeight > 0 || document.body.offsetHeight > 0;
  if (hasLayout && el.offsetParent === null && style.position !== "fixed") return false;
  return true;
}

export type InteractionInspectorContext = { term: string; sourceTest: string | null; samples: number | null; groupLabel: string };

/**
 * The selected locus, as a sticky rail from 1100px and a bottom sheet below it.
 * One element serves both: the sheet is the same `aside` moved by CSS, so there
 * is no second copy of the content to keep in step and no JS measuring the
 * window.
 */
export const Inspector = memo(function Inspector({
  genomeBuild,
  locus,
  consequence,
  missing,
  ancestry,
  trait,
  position,
  total,
  open,
  closeRef,
  onClose,
  onStep,
  onLocate,
  interaction,
  plotMode,
}: {
  genomeBuild: GenomeBuild;
  locus: Locus | null;
  /** Optional VEP/SO consequence term resolved for the selected variant. */
  consequence?: string | null;
  /** A requested variant that matched nothing, and why, so the strongest locus is shown instead. */
  missing: Missing | null;
  ancestry: Ancestry;
  trait: string;
  /** Index of the locus in the table's current rows, or -1 when it is not among them. */
  position: number;
  total: number;
  open: boolean;
  closeRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onStep: (delta: -1 | 1) => void;
  onLocate: () => void;
  interaction?: InteractionInspectorContext;
  /** Active phenotype plot tab so QQ mode can clarify that stepping follows the loci table. */
  plotMode?: "manhattan" | "qq";
}) {
  const asideRef = useRef<HTMLElement | null>(null);
  const headingId = useId();
  const label = interaction ? "Selected interaction variant" : "Selected locus";

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const aside = asideRef.current;
      if (!aside || event.defaultPrevented || event.key !== "Tab") return;
      const controls = Array.from(aside.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(isFocusableVisible);
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (!first || !last) {
        event.preventDefault();
        return;
      }
      const active = document.activeElement;
      if (!active || !aside.contains(active) || !controls.includes(active as HTMLElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  return (
    <aside
      ref={asideRef}
      aria-label={label}
      data-open={open}
      className={cn(
        "fixed inset-x-0 bottom-0 z-[60] max-h-[86vh] overflow-y-auto overflow-x-hidden overscroll-contain rounded-t-md bg-white shadow-[0_-12px_40px_rgba(20,16,40,.28)]",
        "invisible [transform:translateY(104%)] [transition:transform_200ms_ease-out,visibility_0s_linear_200ms] motion-reduce:transition-none",
        "data-[open=true]:visible data-[open=true]:[transform:translateY(0)] data-[open=true]:[transition:transform_200ms_ease-out,visibility_0s] motion-reduce:data-[open=true]:transition-none",
        "min-[1100px]:visible min-[1100px]:sticky min-[1100px]:inset-x-auto min-[1100px]:bottom-auto min-[1100px]:top-20 min-[1100px]:z-auto",
        "min-[1100px]:max-h-[calc(100vh-96px)] min-[1100px]:[transform:none] min-[1100px]:self-start min-[1100px]:rounded-[6px] min-[1100px]:border min-[1100px]:border-[#e2e4e8] min-[1100px]:shadow-none",
      )}
    >
      <div
        role={open ? "dialog" : undefined}
        aria-modal={open ? "true" : undefined}
        aria-labelledby={open ? headingId : undefined}
      >
        <div className="flex justify-center pt-2 min-[1100px]:hidden">
          <span aria-hidden="true" className="h-1 w-10 rounded-[2px] bg-[#d4d7de]" />
        </div>
        {locus === null ? (
          <div className="p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                <h2 id={headingId} className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#74628f]">
                  {label}
                </h2>
                {!interaction && plotMode === "qq" ? (
                  <span className="text-[11px] font-medium text-muted-foreground">
                    · from loci table
                  </span>
                ) : null}
              </div>
              <button
                ref={closeRef}
                type="button"
                aria-label="Close"
                onClick={onClose}
                className={cn("-my-3 -mr-3 inline-flex min-h-11 min-w-11 items-center justify-center text-[#4b5563] min-[1100px]:hidden", focusRing)}
              >
                <XIcon className="size-[18px]" aria-hidden="true" />
              </button>
            </div>
            <p className="mt-3 text-sm text-[#4b5563]">
              {interaction ? "Select an interaction variant in the plot or table." : "No candidate locus selected."}
            </p>
          </div>
        ) : (
          <InspectorBody
            headingId={headingId}
            genomeBuild={genomeBuild}
            locus={locus}
            consequence={consequence}
            missing={missing}
            ancestry={ancestry}
            trait={trait}
            position={position}
            total={total}
            closeRef={closeRef}
            onClose={onClose}
            onStep={onStep}
            onLocate={onLocate}
            interaction={interaction}
            plotMode={plotMode}
          />
        )}
      </div>
    </aside>
  );
});

/**
 * Why the strongest locus is showing instead of the one asked for. The id is a
 * `?focus=` value, so it can be arbitrarily long and has no break opportunities:
 * `break-all` on the id alone keeps it inside the rail without splitting the
 * words around it.
 */
function MissingNote({ missing }: { missing: Missing }) {
  const id = <span className="break-all">&ldquo;{missing.id}&rdquo;</span>;
  switch (missing.reason) {
    case "unavailable":
      return <>No result was supplied for {id} in this stratum, so the strongest locus is shown instead.</>;
    case "ineligible":
      return <>{id} is excluded by the plot&rsquo;s current filters, so the strongest locus is shown instead.</>;
    case "not_a_locus":
      return <>{id} is not a candidate locus in this stratum, so the strongest locus is shown instead.</>;
  }
}

function badgeFor(locus: Locus): { text: string; className: string } {
  if (!locus.isLocus) {
    return isGenomeWide(locus)
      ? { text: "Genome-wide significant · non-lead", className: "bg-[#fee2e2] text-[#b91c1c]" }
      : { text: "Plotted variant, not a candidate locus", className: "bg-[#f4f5f8] text-[#4b5563]" };
  }
  return isGenomeWide(locus)
    ? { text: "Genome-wide significant", className: "bg-[#fee2e2] text-[#b91c1c]" }
    : { text: "Candidate locus", className: "bg-[#fef3c7] text-[#92400e]" };
}

function InspectorBody({
  headingId,
  genomeBuild,
  locus,
  consequence,
  missing,
  ancestry,
  trait,
  position,
  total,
  closeRef,
  onClose,
  onStep,
  onLocate,
  interaction,
  plotMode,
}: {
  headingId: string;
  genomeBuild: GenomeBuild;
  locus: Locus;
  consequence?: string | null;
  missing: Missing | null;
  ancestry: Ancestry;
  trait: string;
  position: number;
  total: number;
  closeRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onStep: (delta: -1 | 1) => void;
  onLocate: () => void;
  interaction?: InteractionInspectorContext;
  plotMode?: "manhattan" | "qq";
}) {
  const badge = interaction ? { text: "Source-reported interaction", className: "bg-[#584199]/[.08] text-[#584199]" } : badgeFor(locus);
  const significant = !interaction && isGenomeWide(locus);
  const formattedConsequence = !interaction ? formatConsequence(consequence ?? locus.consequence) : null;
  const hasCaseControlAf = !interaction && locus.caseAf != null && locus.controlAf != null;
  const promoteMaf = !interaction && locus.af == null && locus.maf != null;
  const showConsequenceChip = hasCaseControlAf && formattedConsequence !== null;
  const canPrev = position > 0;
  const canNext = position >= 0 && position < total - 1;
  const canLocate = Boolean(interaction) || locus.isLocus;
  const prevRef = useRef<HTMLButtonElement | null>(null);
  const nextRef = useRef<HTMLButtonElement | null>(null);
  const pendingStepFocusRef = useRef<"prev" | "next" | null>(null);

  useLayoutEffect(() => {
    const direction = pendingStepFocusRef.current;
    if (!direction) return;
    pendingStepFocusRef.current = null;
    const focusFallback = () => {
      const closeButton = closeRef.current;
      if (closeButton && isFocusableVisible(closeButton)) {
        closeButton.focus();
        if (document.activeElement === closeButton) return;
      }
      const aside = (prevRef.current ?? nextRef.current ?? closeButton)?.closest("aside");
      if (!aside) return;
      for (const candidate of aside.querySelectorAll<HTMLElement>(FOCUSABLE)) {
        if (candidate === closeButton || !isFocusableVisible(candidate)) continue;
        candidate.focus();
        if (document.activeElement === candidate) return;
      }
    };
    if (direction === "prev" && !canPrev) {
      if (canNext && nextRef.current) nextRef.current.focus();
      else focusFallback();
    } else if (direction === "next" && !canNext) {
      if (canPrev && prevRef.current) prevRef.current.focus();
      else focusFallback();
    }
  }, [position, total, canPrev, canNext, closeRef]);

  const handleStep = (delta: -1 | 1) => {
    const button = delta === -1 ? prevRef.current : nextRef.current;
    if (button && document.activeElement === button) {
      pendingStepFocusRef.current = delta === -1 ? "prev" : "next";
    }
    onStep(delta);
  };
  return (
    <>
      <div className="border-b border-[#e2e4e8] bg-[#faf9fd] p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
            <h2 id={headingId} className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#74628f]">{interaction ? "Selected interaction variant" : "Selected locus"}</h2>
            {!interaction && plotMode === "qq" ? (
              <span className="text-[11px] font-medium text-muted-foreground">· from loci table</span>
            ) : null}
          </div>
          <button
            ref={closeRef}
            type="button"
            aria-label="Close"
            onClick={onClose}
            className={cn("-my-3 -mr-3 inline-flex min-h-11 min-w-11 items-center justify-center text-[#4b5563] min-[1100px]:hidden", focusRing)}
          >
            <XIcon className="size-[18px]" aria-hidden="true" />
          </button>
        </div>
        {missing !== null ? (
          <p role="status" className="mt-3 rounded border border-[#e9d9a6] bg-caution-soft px-2.5 py-2 text-xs leading-[1.45] text-[#7a4a06]">
            <MissingNote missing={missing} />
          </p>
        ) : null}
        <div className="mt-2.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <h3 className="break-words font-mono text-[19px] font-bold leading-[1.25]">{locusLabel(locus)}</h3>
          <span className="font-sans text-[11px] font-medium uppercase tracking-[0.04em] text-muted-foreground">REF/ALT</span>
        </div>
        <p className="mt-1.5 break-words font-mono text-[12.5px] text-[#4b5563]">
          {locus.rsids.length > 0 ? locus.rsids.slice(0, 3).join(", ") : "No rsID"}
          {locus.rsids.length > 3 ? (
            <span className="ml-1 font-sans text-[11px] font-medium text-muted-foreground" title={locus.rsids.join(", ")}>
              +{locus.rsids.length - 3}
            </span>
          ) : null} ·{" "}
          {locus.genes.length > 0 ? (
            <>
              <span className="font-sans text-[11.5px] font-medium text-muted-foreground">Nearest gene: </span>
              {interaction ? (
                locus.genes.join(", ")
              ) : (
                locus.genes.map((gene, index) => (
                  <span key={`${gene}-${index}`}>
                    {index > 0 ? ", " : ""}
                    <Link
                      href={geneRegionHref(gene, { trait, ancestry, focus: locus.id })}
                      prefetch={false}
                      className={cn("text-[#2d5da1] hover:text-[#584199] hover:underline", focusRing)}
                    >
                      {gene}
                    </Link>
                  </span>
                ))
              )}
            </>
          ) : (
            "no nearby gene"
          )}
        </p>
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <p className={cn("inline-flex items-center gap-1.5 rounded px-2 py-[3px] text-xs font-semibold", badge.className)}>
            {badge.text}
          </p>
          {showConsequenceChip ? (
            <span className="inline-flex items-center rounded bg-[#f4f5f8] px-2 py-[3px] text-xs font-medium text-[#4b5563]">
              {formattedConsequence}
            </span>
          ) : null}
        </div>
      </div>

      <div className="p-4">
        <dl className="m-0 grid grid-cols-2 gap-2.5">
          <Stat label={interaction ? "Interaction p-value" : "P-value"}>
            <PValue
              pval={locus.atFloor || isPValueUnderflow(locus.p) ? 0 : locus.p}
              significant={significant}
              typographic
              size="stat"
              className="text-lg"
            />
          </Stat>
          <Stat label={interaction ? "Interaction β" : "Effect (β)"}>
            {locus.beta === null ? (
              formatBeta(null)
            ) : (
              <>
                <span aria-hidden="true" className="mr-[5px] text-[10px] text-[#4b5563]">{effectGlyph(locus.beta)}</span>
                {formatBeta(locus.beta)}
              </>
            )}
          </Stat>
          <Stat label="Standard error" small>{formatSe(locus.se)}</Stat>
          {promoteMaf ? (
            <Stat label="MAF" small>{formatFreq(locus.maf)}</Stat>
          ) : (
            <Stat label={interaction ? "Source AF" : "AF"} small>{formatFreq(locus.af)}</Stat>
          )}
          <Stat label={interaction ? "Samples (N)" : "Significant in locus"} small>{interaction ? (interaction.samples === null ? "Not supplied" : formatCount(interaction.samples)) : locus.sig === null ? "—" : formatCount(locus.sig)}</Stat>
          {hasCaseControlAf ? (
            <Stat label="Case / Control AF" smaller>
              {formatFreq(locus.caseAf)} / {formatFreq(locus.controlAf)}
            </Stat>
          ) : formattedConsequence ? (
            <Stat label="Consequence" smaller mono={false}>
              {formattedConsequence}
            </Stat>
          ) : (
            <Stat label={`Position (${genomeBuild})`} smaller>chr{locus.chrom}:{locus.pos.toLocaleString("en-US")}</Stat>
          )}
        </dl>
        {/* The way to the variants around this one: the regional plot, ±200 kb with this variant selected. */}
        {interaction ? <div className="mt-4 border-t border-[#e2e4e8] pt-3 text-xs leading-5 text-muted-foreground"><p className="font-semibold text-foreground">Genotype × {interaction.term}</p><p>{interaction.groupLabel}</p><p className="break-words">Source test: {interaction.sourceTest ?? "Not supplied"}</p><p className="mt-2">Interaction regional and variant-wide drill-down are unavailable here.</p></div> : <><Link
          href={variantRegionHref(trait, ancestry, { chrom: locus.chrom, pos: locus.pos, id: locus.id }, genomeBuild)}
          prefetch={false}
          className={cn(
            "mt-3.5 flex min-h-11 items-center justify-between gap-2 rounded-[6px] border border-[#584199] bg-[#584199] px-3 text-[13px] font-semibold text-white hover:border-[#4a3783] hover:bg-[#4a3783] hover:no-underline sm:min-h-[38px]",
            focusRing,
          )}
        >
          Regional plot around this variant
          <ArrowRightIcon className="size-3.5 text-white" aria-hidden="true" />
        </Link>
        <Link
          href={variantHref(locus.id, trait)}
          prefetch={false}
          className={cn(
            "mt-2 flex min-h-11 items-center justify-between gap-2 rounded-[6px] border border-[#e2e4e8] bg-white px-3 text-[13px] font-semibold text-foreground hover:bg-muted hover:no-underline sm:min-h-[38px]",
            focusRing,
          )}
        >
          This variant across all phenotypes
          <ArrowRightIcon className="size-3.5" aria-hidden="true" />
        </Link>
        </>}
        <p className="mt-3 text-[11px] leading-[1.5] text-muted-foreground">
          {interaction ? "β is the supplied interaction coefficient. Covariate coding, reference group and outcome scale are not inferred." : "Effect direction follows source allele orientation (effect allele unverified)."}
        </p>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-[#e2e4e8] bg-[#f8fafc] px-3 py-2.5">
        <StepButton buttonRef={prevRef} label={interaction ? "Previous interaction variant" : "Previous locus"} disabled={!canPrev} onClick={() => handleStep(-1)}>
          <ChevronLeftIcon className="size-4" aria-hidden="true" />
        </StepButton>
        <div className="min-w-0 text-center">
          <div className="font-mono text-xs tabular-nums text-[#4b5563]">
            {position >= 0 ? `${formatCount(position + 1)} of ${formatCount(total)}` : "Not in the table’s rows"}
          </div>
          {canLocate ? (
            <button
              type="button"
              onClick={onLocate}
              className={cn("inline-flex min-h-11 items-center px-1.5 text-xs font-semibold text-[#2d5da1] hover:text-[#584199] hover:underline sm:min-h-8", focusRing)}
            >
              Locate in table
            </button>
          ) : null}
        </div>
        <StepButton buttonRef={nextRef} label={interaction ? "Next interaction variant" : "Next locus"} disabled={!canNext} onClick={() => handleStep(1)}>
          <ChevronRightIcon className="size-4" aria-hidden="true" />
        </StepButton>
      </div>
    </>
  );
}

function Stat({
  label,
  small = false,
  smaller = false,
  mono = true,
  children,
}: {
  label: string;
  small?: boolean;
  smaller?: boolean;
  mono?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0 rounded-[6px] border border-[#e2e4e8] px-3 py-2.5">
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "mt-1.5 font-semibold",
          mono ? "font-mono tabular-nums" : "leading-snug",
          smaller ? "text-[13px]" : small ? "text-base" : "text-lg",
        )}
      >
        {children}
      </dd>
    </div>
  );
}

function StepButton({ buttonRef, label, disabled, onClick, children }: { buttonRef?: RefObject<HTMLButtonElement | null>; label: string; disabled: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "inline-flex min-h-11 min-w-11 items-center justify-center rounded-[6px] border border-[#e2e4e8] bg-white sm:min-h-[38px] sm:min-w-[38px]",
        "hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-white",
        focusRing,
      )}
    >
      {children}
    </button>
  );
}
