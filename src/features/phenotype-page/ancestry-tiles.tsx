import Link from "@/components/DatasetLink";
import type { CSSProperties } from "react";
import { missingEvidenceText, type Stratum } from "@/features/phenotype-page/strata";
import { TilePending } from "@/features/phenotype-page/tile-pending";
import { formatCount } from "@/features/variant-page/format";
import { PValueText } from "@/features/variant-page/p-value-text";
import type { Ancestry } from "@/lib/ancestry";
import { cn } from "@/lib/utils";

/**
 * Two tiles across on a narrow screen and balanced rows on a wide one:
 * 1..4 stay on a single row, 6 and 9 use a 3-column grid (matching Ancestry × Sex
 * matrices like CLSA without stranding two stretched tiles on a second row),
 * 5 splits 3 + 2 via a 6-track grid, and 7 splits 4 + 3 via a 12-track grid.
 * Literal class names, so Tailwind sees every token.
 */
function wideColumns(count: number): string {
  if (count <= 1) return "min-[900px]:grid-cols-1";
  if (count === 2) return "min-[900px]:grid-cols-2";
  if (count === 3 || count === 6 || count === 9) return "min-[900px]:grid-cols-3";
  if (count === 5) return "min-[900px]:grid-cols-6";
  if (count === 7) return "min-[900px]:grid-cols-12";
  if (count >= 10 && count % 3 === 0 && count % 4 !== 0) return "min-[900px]:grid-cols-3";
  return "min-[900px]:grid-cols-4";
}

const gridFor = (count: number) =>
  `grid ${count <= 1 ? "grid-cols-1" : "grid-cols-2"} gap-px overflow-hidden rounded-[6px] border border-[#e2e4e8] bg-[#e2e4e8] shadow-[0_1px_2px_rgba(16,24,40,0.04)] ${wideColumns(count)}`;

/**
 * Span classes so every row is balanced and the grid's grey gap background never
 * shows through on narrow (2-col) or wide layouts.
 * Literal class names so Tailwind sees every token.
 */
function tileSpan(index: number, count: number): string | false {
  const fillsNarrow = index === count - 1 && count > 1 && count % 2 === 1;
  if (count <= 4) {
    return fillsNarrow ? "col-span-2 min-[900px]:col-span-1" : false;
  }
  if (count === 5) {
    if (index < 3) return "min-[900px]:col-span-2";
    return fillsNarrow ? "col-span-2 min-[900px]:col-span-3" : "min-[900px]:col-span-3";
  }
  if (count === 6 || count === 8) return false;
  if (count === 7) {
    if (index < 4) return "min-[900px]:col-span-3";
    return fillsNarrow ? "col-span-2 min-[900px]:col-span-4" : "min-[900px]:col-span-4";
  }
  if (count === 9 || (count >= 10 && count % 3 === 0 && count % 4 !== 0)) {
    return fillsNarrow ? "col-span-2 min-[900px]:col-span-1" : false;
  }
  const rem = count % 4;
  if (rem === 1 && index === count - 1) return "col-span-2 min-[900px]:col-span-4";
  if (rem === 2 && index >= count - 2) return "min-[900px]:col-span-2";
  if (rem === 3 && index === count - 1) return "col-span-2 min-[900px]:col-span-2";
  return false;
}

/** Softens the divider inside compound labels (e.g. "All ancestries · Female") without changing the text. */
function StratumLabel({ label }: { label: string }) {
  const parts = label.split(" · ");
  if (parts.length === 1) return <>{label}</>;
  return (
    <>
      {parts.map((part, index) => (
        <span key={`${part}-${index}`}>
          {index > 0 ? <span className="font-normal text-muted-foreground"> · </span> : null}
          {part}
        </span>
      ))}
    </>
  );
}

/** Best p for a tile: proper superscript notation ("< 10⁻³⁰⁰" or "1.09 × 10⁻¹⁹"), never "0". */
function BestP({ stratum, sizeClass = "text-[11.5px]" }: { stratum: Stratum; sizeClass?: string }) {
  const lead = stratum.lead;
  if (!lead) return <span className="whitespace-nowrap">No loci</span>;
  return (
    <span className="inline-flex items-baseline whitespace-nowrap font-medium text-[#4b5563]">
      {"Best p "}
      <PValueText p={lead.p} atFloor={lead.atFloor} typographic className={cn("ml-1 font-medium text-[#4b5563]", sizeClass)} />
    </span>
  );
}

/**
 * The strata as links, not buttons. Choosing one builds a different
 * Manhattan artifact on the server, so it is a navigation, and the URL it lands
 * on is the shareable state. A stratum with no result for this phenotype is shown
 * but disabled, and says why, rather than vanishing: that it was never run is
 * itself something to know.
 *
 * The links do not prefetch and the target is dynamic, so a stratum that has
 * never been scanned takes seconds to arrive; its tile shows a spinner meanwhile.
 *
 * When a dataset has a single cohort, renders a compact horizontal summary bar
 * with no redundant "Viewing" pill. Multi-stratum releases share a three-band
 * rhythm (identity + status pill, hero locus count, QC summary) so switching
 * strata never shifts layout height, and compound labels never collide with the
 * metric or separate from their colour dot.
 */
export function AncestryTiles({
  strata,
  active,
  hrefFor,
  groupLabel = "Ancestry",
}: {
  strata: readonly Stratum[];
  active: Ancestry;
  hrefFor: (ancestry: Ancestry) => string;
  groupLabel?: string;
}) {
  if (strata.length === 1) {
    const stratum = strata[0];
    const usable = stratum.status === "ok";
    const style = { "--accent": stratum.color } as CSSProperties;
    return (
      <div role="region" aria-label={groupLabel} className={gridFor(1)}>
        <div
          data-status={usable ? undefined : stratum.status}
          style={style}
          className={cn(
            "@container flex min-h-11 min-w-0 flex-wrap items-center gap-x-3.5 gap-y-1.5 px-3.5 py-2.5 text-left min-[640px]:px-4",
            usable
              ? "bg-[#f9f8fc] text-foreground shadow-[inset_3px_0_0_var(--accent)]"
              : "bg-[#fafbfc] text-[#4b5563]",
          )}
        >
          <span className="inline-flex min-w-0 items-center gap-2 text-[13px] font-semibold leading-[18px] tracking-[-0.005em]">
            <span
              aria-hidden="true"
              className={cn("size-2.5 flex-none rounded-full", !usable && "opacity-45")}
              style={{ background: stratum.color }}
            />
            <span className="min-w-0 break-words">
              <StratumLabel label={stratum.label} />
            </span>
          </span>
          <span aria-hidden="true" className="hidden h-4 w-px bg-[#e2e4e8] sm:inline-block" />
          {usable ? (
            <span className="inline-flex items-baseline gap-x-1.5">
              <span className="text-[19px] font-bold leading-none tracking-[-0.02em] tabular-nums text-[#584199]">
                {formatCount(stratum.genomeWide)}
              </span>
              {" "}
              <span className="text-[13px] font-medium text-[#4b5563]">
                genome-wide {stratum.genomeWide === 1 ? "locus" : "loci"}
              </span>
            </span>
          ) : (
            <span className="text-[19px] font-bold leading-none text-[#4b5563]" aria-hidden="true">—</span>
          )}
          <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs leading-4 tabular-nums text-muted-foreground min-[820px]:ml-auto">
            {usable ? (
              <>
                {stratum.tested === null ? null : (
                  <>
                    <span className="whitespace-nowrap">{formatCount(stratum.tested)} variants tested</span>
                    <span aria-hidden="true">·</span>
                  </>
                )}
                <span className="inline-flex flex-wrap items-baseline gap-x-2">
                  <BestP stratum={stratum} sizeClass="text-xs" />
                  {stratum.lambda === null ? null : (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="whitespace-nowrap">λ {stratum.lambda.toFixed(3)}</span>
                    </>
                  )}
                </span>
              </>
            ) : (
              <>
                {stratum.tested === null ? null : (
                  <>
                    <span className="whitespace-nowrap">{formatCount(stratum.tested)} variants tested</span>
                    <span aria-hidden="true">·</span>
                  </>
                )}
                <span>{missingEvidenceText(stratum.status)}</span>
              </>
            )}
          </span>
        </div>
      </div>
    );
  }

  return (
    <nav aria-label={groupLabel} className={gridFor(strata.length)}>
      {strata.map((stratum, index) => {
        const { ancestry, color } = stratum;
        const isActive = ancestry === active;
        const usable = stratum.status === "ok";
        const span = tileSpan(index, strata.length);
        const body = (
          <>
            <span className="flex min-h-[18px] items-start justify-between gap-2 text-[13px] font-semibold leading-[18px] tracking-[-0.005em]">
              <span className="flex min-w-0 items-start gap-2">
                <span
                  aria-hidden="true"
                  className={cn("mt-[4px] size-2.5 flex-none rounded-full", !usable && "opacity-45")}
                  style={{ background: color }}
                />
                <span className="min-w-0 break-words">
                  <StratumLabel label={stratum.label} />
                </span>
              </span>
              {/* The slot the Viewing pill takes: a tile that is not shown is the only kind that can be slow to open. */}
              <span className="flex flex-none items-center self-center">
                {isActive ? (
                  <span className="inline-flex items-center rounded-md bg-[#584199]/[.08] px-2 py-[3px] text-[10px] font-semibold uppercase leading-none tracking-[0.05em] text-[#584199] ring-1 ring-inset ring-[#584199]/15">
                    Viewing
                  </span>
                ) : usable ? (
                  <TilePending />
                ) : (
                  <span className="sr-only">Unavailable</span>
                )}
              </span>
            </span>
            {usable ? (
              <span className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5">
                <span
                  className={cn(
                    "text-[22px] font-bold leading-none tracking-[-0.02em] tabular-nums transition-colors duration-150",
                    isActive
                      ? "text-[#584199]"
                      : stratum.genomeWide === 0
                        ? "text-[#4b5563] group-hover:text-[#584199]"
                        : "text-foreground group-hover:text-[#584199]",
                  )}
                >
                  {formatCount(stratum.genomeWide)}
                </span>
                {" "}
                <span className="text-xs font-medium text-[#4b5563]">genome-wide {stratum.genomeWide === 1 ? "locus" : "loci"}</span>
              </span>
            ) : (
              <span className="mt-0.5 text-[22px] font-bold leading-none text-[#9ca3af]" aria-hidden="true">—</span>
            )}
            {/* Two groups, so a line breaks between them (tested / best p and λ) and never leaves λ on a line alone. */}
            <span className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-[11.5px] leading-4 tabular-nums text-muted-foreground @min-[21rem]:gap-x-1.5">
              {usable ? (
                <>
                  {stratum.tested === null ? null : (
                    <>
                      <span className="whitespace-nowrap">{formatCount(stratum.tested)} variants tested</span>
                      <span aria-hidden="true" className="hidden @min-[21rem]:inline">·</span>
                    </>
                  )}
                  <span className="flex flex-wrap items-baseline gap-x-1.5">
                    <BestP stratum={stratum} />
                    {stratum.lambda === null ? null : (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="whitespace-nowrap">λ {stratum.lambda.toFixed(3)}</span>
                      </>
                    )}
                  </span>
                </>
              ) : (
                <>
                  {stratum.tested === null ? null : (
                    <>
                      <span className="whitespace-nowrap">{formatCount(stratum.tested)} variants tested</span>
                      <span aria-hidden="true" className="hidden @min-[18rem]:inline">·</span>
                    </>
                  )}
                  <span>{missingEvidenceText(stratum.status)}</span>
                </>
              )}
            </span>
          </>
        );
        const cell = cn(
          "@container group grid min-h-11 min-w-0 content-start gap-y-1.5 px-3 py-2.5 text-left min-[640px]:px-4 min-[640px]:py-3",
          "focus-visible:outline-2 focus-visible:-outline-offset-[3px] focus-visible:outline-[#584199]",
          span,
        );
        const style = { "--accent": color } as CSSProperties;
        if (!usable) {
          return (
            <span key={ancestry} data-status={stratum.status} className={cn(cell, "bg-[#fafbfc] text-[#4b5563]")}>
              {body}
            </span>
          );
        }
        return (
          <Link
            key={ancestry}
            href={hrefFor(ancestry)}
            prefetch={false}
            scroll={false}
            aria-current={isActive ? "page" : undefined}
            style={style}
            className={cn(
              cell,
              "text-foreground transition-[background-color,box-shadow] duration-150 hover:no-underline",
              isActive
                ? "bg-[#f9f8fc] shadow-[inset_0_3px_0_var(--accent)]"
                : "bg-white hover:bg-[#f9f8fc] hover:text-foreground hover:shadow-[inset_0_2px_0_color-mix(in_srgb,var(--accent)_45%,transparent)]",
            )}
          >
            {body}
          </Link>
        );
      })}
    </nav>
  );
}

/**
 * Four cells (the usual number; a loading state cannot know a release's count) as tall as
 * the real tiles, so the page does not jump when they arrive.
 * Each is a size container with the real tile's padding, so heights track whether
 * the QC summary wraps to two lines on narrow tiles (under 18rem) or sits on one.
 */
export function AncestryTilesSkeleton() {
  return (
    <div aria-hidden="true" className={gridFor(4)}>
      {Array.from({ length: 4 }, (_, index) => (
        <div key={index} className="@container bg-white px-3 py-2.5 min-[640px]:px-4 min-[640px]:py-3">
          <div className="h-[86px] @min-[18rem]:h-[70px]" />
        </div>
      ))}
    </div>
  );
}
