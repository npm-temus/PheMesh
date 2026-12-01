"use client";
import type { GenomeBuild } from "@/lib/genomics/genome-build";

import { memo, type RefObject } from "react";
import Link from "@/components/DatasetLink";
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from "lucide-react";
import { CANDIDATE_TEXT } from "@/features/phenotype-page/answer";
import { isGenomeWide, locusLabel, type Locus } from "@/features/phenotype-page/locus";
import { variantHref } from "@/features/phenotype-page/links";
import { geneRegionHref, variantRegionHref } from "@/features/regional-page/links";
import {
  PAGE_SIZES,
  SORT_KEYS,
  SORT_LABEL,
  isPageSize,
  isSortKey,
  type Page,
  type PageSize,
  type TableFilter,
} from "@/features/phenotype-page/table-model";
import { PAGER_ICON_BUTTON, SELECTED_ROW, TABLE_SELECT } from "@/features/variant-page/controls";
import { ExportMenu, type ExportItem } from "@/features/variant-page/export-menu";
import { formatBeta, formatCount, formatFreq, formatSe } from "@/features/variant-page/format";
import { PValueText } from "@/features/variant-page/p-value-text";
import type { Ancestry } from "@/lib/constants";
import { cn, focusRing } from "@/lib/utils";

/**
 * Column templates are literals so Tailwind can see them. They are keyed to the
 * CONTAINER's width, not the viewport's: with the inspector rail the table gets
 * ~350px less than the window, and a viewport breakpoint would pick the wide
 * layout for a column that cannot hold it.
 */
const COLS =
  "grid-cols-[minmax(0,1.2fr)_minmax(0,.9fr)_120px_128px_60px] @min-[700px]:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_140px_140px_66px] @min-[900px]:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_150px_150px_72px_84px]";
const SIG_CELL = "hidden @min-[900px]:block";
/**
 * Pale on purpose: muted and red p-value text must keep 4.5:1 on a row, and the
 * first draft's tints (brand at 7%, #f7f6fb) measured 4.33-4.50. The selected row
 * uses the variant page's shared `SELECTED_ROW` tint. contrast.test.ts pins the
 * maths and these class names.
 */
const ROW_HOVER = "hover:bg-[#f9f8fc]";

function RsCell({ rsids }: { rsids: readonly string[] }) {
  if (rsids.length === 0) return <>—</>;
  return (
    <span title={rsids.length > 1 ? rsids.join(", ") : undefined}>
      {rsids[0]}
      {rsids.length > 1 ? ` +${rsids.length - 1}` : ""}
    </span>
  );
}

/**
 * Each nearest gene opens ITS page for this phenotype, with this locus selected: the gene page plots the
 * phenotype across the gene and widens the window to contain the locus, as the old Top hits page's gene links
 * (`/region/<pheno>/gene/<gene>?include=<chrom>-<pos>`) did.
 */
function GeneCell({ genes, hrefFor }: { genes: readonly string[]; hrefFor: (gene: string) => string }) {
  if (genes.length === 0) return <>—</>;
  return (
    <>
      {genes.map((gene, index) => (
        <span key={`${gene}-${index}`}>
          {index > 0 ? ", " : ""}
          <Link
            href={hrefFor(gene)}
            prefetch={false}
            onClick={(event) => event.stopPropagation()}
            className="text-foreground hover:underline"
          >
            {gene}
          </Link>
        </span>
      ))}
    </>
  );
}

const DesktopLociRow = memo(function DesktopLociRow({
  locus,
  selected,
  mafOnly,
  trait,
  ancestry,
  genomeBuild,
  onSelect,
}: {
  locus: Locus;
  selected: boolean;
  mafOnly: boolean;
  trait: string;
  ancestry: Ancestry;
  genomeBuild: GenomeBuild;
  onSelect: (id: string, opener?: HTMLElement) => void;
}) {
  const significant = isGenomeWide(locus);
  const label = locusLabel(locus);
  return (
    <div
      role="row"
      aria-current={selected ? "true" : undefined}
      onClick={(event) => {
        const button = event.currentTarget.querySelector<HTMLButtonElement>("button");
        onSelect(locus.id, button ?? event.currentTarget);
      }}
      className={cn(
        "grid cursor-pointer items-center gap-x-3.5 border-t border-[#eceef2] px-4 py-2.5 [content-visibility:auto] [contain-intrinsic-size:auto_56px]",
        ROW_HOVER,
        COLS,
        selected && SELECTED_ROW,
      )}
    >
      <div role="cell" className="min-w-0">
        <Link
          href={variantHref(locus.id, trait)}
          prefetch={false}
          onClick={(event) => event.stopPropagation()}
          className={cn("break-words font-mono text-[12.5px] font-medium text-[#2d5da1] hover:text-[#584199]", focusRing)}
        >
          {label}
        </Link>
        <div className="mt-0.5 font-mono text-[11.5px] text-muted-foreground"><RsCell rsids={locus.rsids} /></div>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
          <button
            type="button"
            aria-pressed={selected}
            aria-label={`Inspect ${label}`}
            onClick={(event) => {
              event.stopPropagation();
              onSelect(locus.id, event.currentTarget);
            }}
            className={cn(
              "inline-flex min-h-6 items-center rounded px-1.5 text-xs font-semibold transition-colors",
              selected
                ? "bg-[#584199]/10 text-[#584199]"
                : "text-[#4b5563] hover:bg-[#584199]/[.06] hover:text-[#584199]",
              focusRing,
            )}
          >
            {selected ? "Inspecting" : "Inspect"}
          </button>
          <Link
            href={variantRegionHref(trait, ancestry, { chrom: locus.chrom, pos: locus.pos, id: locus.id }, genomeBuild)}
            prefetch={false}
            onClick={(event) => event.stopPropagation()}
            className={cn("inline-flex min-h-6 items-center text-xs font-semibold text-[#2d5da1] hover:text-[#584199] hover:underline", focusRing)}
          >
            Regional plot
          </Link>
        </div>
      </div>
      <div role="cell" className="min-w-0 break-words font-mono text-[12.5px]">
        <GeneCell genes={locus.genes} hrefFor={(gene) => geneRegionHref(gene, { trait, ancestry, focus: locus.id })} />
      </div>
      <div role="cell" className="text-right">
        <PValueText p={locus.p} atFloor={locus.atFloor} significant={significant} className={cn("text-sm", !significant && "font-medium")} />
      </div>
      <div role="cell" className="whitespace-nowrap text-right font-mono text-[12.5px]">
        {formatBeta(locus.beta)} <span className="text-muted-foreground">({formatSe(locus.se)})</span>
      </div>
      <div role="cell" className="text-right font-mono text-[12.5px]">
        {mafOnly ? (
          formatFreq(locus.maf)
        ) : locus.af != null ? (
          formatFreq(locus.af)
        ) : locus.maf != null ? (
          <span title="Minor allele frequency (source AF not supplied)">
            {formatFreq(locus.maf)}{" "}
            <span className="font-sans text-[10px] font-medium text-muted-foreground">MAF</span>
          </span>
        ) : (
          formatFreq(null)
        )}
      </div>
      <div role="cell" className={cn("text-right font-mono text-[12.5px]", SIG_CELL)}>
        {locus.sig === null ? "—" : formatCount(locus.sig)}
      </div>
    </div>
  );
});

const MobileLociRow = memo(function MobileLociRow({
  locus,
  selected,
  mafOnly,
  onSelect,
}: {
  locus: Locus;
  selected: boolean;
  mafOnly: boolean;
  onSelect: (id: string, opener?: HTMLElement) => void;
}) {
  const significant = isGenomeWide(locus);
  return (
    <li className="border-t border-[#eceef2] [content-visibility:auto] [contain-intrinsic-size:auto_56px]">
      <button
        type="button"
        aria-pressed={selected}
        onClick={(event) => onSelect(locus.id, event.currentTarget)}
        className={cn(
          "block min-h-14 w-full px-4 py-3 text-left",
          selected ? SELECTED_ROW : "bg-transparent",
          focusRing,
        )}
      >
        <span className="flex items-start justify-between gap-3">
          <span className="min-w-0 break-words font-mono text-[13.5px] font-semibold">{locusLabel(locus)}</span>
          <PValueText
            p={locus.p}
            atFloor={locus.atFloor}
            significant={significant}
            typographic
            className={cn("flex-none text-[13px]", !significant && "font-medium")}
          />
        </span>
        <span className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
          <span className="font-mono">{locus.genes.join(", ") || "—"}</span>
          <span className="font-mono">{formatBeta(locus.beta)}</span>
          {mafOnly || (locus.af == null && locus.maf != null) ? (
            <span>MAF {formatFreq(locus.maf)}</span>
          ) : (
            <span>AF {formatFreq(locus.af)}</span>
          )}
        </span>
      </button>
    </li>
  );
});

export const LociTable = memo(function LociTable({
  genomeBuild,
  publicSource,
  ancestry,
  trait,
  candidate,
  cap,
  loaded,
  mafOnly,
  filter,
  page,
  total,
  pageSize,
  selectedId,
  ancestryLabel,
  exportItems,
  exportNote,
  sectionRef,
  onFilterChange,
  onPageChange,
  onPageSizeChange,
  onSelect,
}: {
  genomeBuild: GenomeBuild;
  publicSource: boolean;
  ancestry: Ancestry;
  trait: string;
  /** Candidate loci in the release, which may exceed `loaded`. */
  candidate: number;
  cap: number;
  loaded: number;
  /** Whether the full stratum supplies MAF without source AF; avoids flipping the header to AF on 0-match searches. */
  mafOnly: boolean;
  filter: TableFilter;
  page: Page;
  /** Rows after search, before paging. */
  total: number;
  pageSize: PageSize;
  selectedId: string | null;
  ancestryLabel: string;
  exportItems: readonly ExportItem[];
  exportNote: string;
  sectionRef: RefObject<HTMLElement | null>;
  onFilterChange: (patch: Partial<TableFilter>) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: PageSize) => void;
  onSelect: (id: string, opener?: HTMLElement) => void;
}) {
  const searching = filter.query.trim() !== "";
  const first = total === 0 ? 0 : page.start + 1;
  const last = page.start + page.rows.length;
  const truncated = candidate > loaded;

  return (
    <section
      id="candidate-loci"
      ref={sectionRef}
      aria-labelledby="loci-heading"
      className="min-w-0 scroll-mt-20 rounded-[6px] border border-[#e2e4e8] bg-white"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 pb-3 pt-3.5">
        <div className="min-w-0">
          <h2 id="loci-heading" className="text-base font-bold leading-[1.3]">Top loci</h2>
          <p className="mt-[3px] text-xs text-muted-foreground">
            {formatCount(candidate)} {publicSource ? "reported candidate" : "candidate"} {candidate === 1 ? "locus" : "loci"} at p ≤ {CANDIDATE_TEXT} in {ancestryLabel}.{publicSource ? "" : " Plot filters do not apply to this table."}
          </p>
        </div>
        <ExportMenu items={exportItems} note={exportNote} />
      </div>

      <div className="flex flex-wrap items-center gap-2 px-4 pb-3">
        <div className="relative min-w-0 flex-[1_1_240px]">
          <SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input
            type="search"
            aria-label="Search candidate loci"
            maxLength={200}
            placeholder="Search gene, rsID or variant…"
            value={filter.query}
            onChange={(event) => onFilterChange({ query: event.target.value })}
            className={cn(
              "min-h-11 w-full rounded-[6px] border border-[#e2e4e8] bg-white pl-9 pr-3 text-sm focus-visible:border-[#584199] sm:min-h-[38px]",
              focusRing,
            )}
          />
        </div>
        <label className="inline-flex items-center gap-2 text-[13px] text-[#4b5563]">
          Sort
          <select
            aria-label="Sort loci"
            value={filter.sort}
            onChange={(event) => { if (isSortKey(event.target.value)) onFilterChange({ sort: event.target.value }); }}
            className={TABLE_SELECT}
          >
            {SORT_KEYS.map((key) => (
              <option key={key} value={key}>
                {key === "af" && mafOnly ? "Highest MAF" : SORT_LABEL[key]}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="@container border-t border-[#e2e4e8]">
        <div role="table" aria-label="Candidate loci" className="hidden sm:block">
          <div role="row" className={cn("grid items-end gap-x-3.5 bg-[#f6f7f9] px-4 py-2 text-xs font-semibold text-[#4b5563]", COLS)}>
            <div role="columnheader">Variant</div>
            <div role="columnheader" aria-sort={filter.sort === "gene" ? "ascending" : undefined}>Nearest gene</div>
            <div role="columnheader" aria-sort={filter.sort === "pval" ? "ascending" : undefined} className="text-right">P-value</div>
            <div role="columnheader" className="text-right">Effect (SE)</div>
            <div role="columnheader" aria-sort={filter.sort === "af" ? "descending" : undefined} className="text-right">{mafOnly ? "MAF" : "AF"}</div>
            <div role="columnheader" className={cn("text-right", SIG_CELL)}>Sig. in locus</div>
          </div>
          {page.rows.map((locus) => (
            <DesktopLociRow
              key={locus.id}
              locus={locus}
              selected={locus.id === selectedId}
              mafOnly={mafOnly}
              trait={trait}
              ancestry={ancestry}
              genomeBuild={genomeBuild}
              onSelect={onSelect}
            />
          ))}
        </div>

        <ul className="m-0 list-none p-0 sm:hidden">
          {page.rows.map((locus) => (
            <MobileLociRow
              key={locus.id}
              locus={locus}
              selected={locus.id === selectedId}
              mafOnly={mafOnly}
              onSelect={onSelect}
            />
          ))}
        </ul>

        {total === 0 ? (
          <div className="border-t border-[#eceef2] px-4 py-10 text-center text-sm text-[#4b5563]">
            {loaded === 0
              ? "No candidate loci in this stratum."
              : truncated
                ? `No matches within the top ${formatCount(loaded)} loaded loci (of ${formatCount(candidate)} candidate loci).`
                : "No candidate loci match your search."}
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-t border-[#e2e4e8] px-4 py-3 text-[13px]">
        <p aria-live="polite" className="m-0 text-[#4b5563]">
          {total === 0 ? "0 results" : `Rows ${first}-${last} of ${formatCount(total)}${searching ? " matching" : ""} loci`}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-2 text-[#4b5563]">
            Rows
            <select
              aria-label="Rows per page"
              disabled={loaded === 0}
              value={pageSize}
              onChange={(event) => { const next = Number(event.target.value); if (isPageSize(next)) onPageSizeChange(next); }}
              className={cn(TABLE_SELECT, "pr-7")}
            >
              {PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
            </select>
          </label>
          <button
            type="button"
            aria-label="Previous page"
            disabled={loaded === 0 || page.page <= 1}
            onClick={() => onPageChange(page.page - 1)}
            className={PAGER_ICON_BUTTON}
          >
            <ChevronLeftIcon className="size-4" aria-hidden="true" />
          </button>
          <span className="min-w-20 text-center font-mono text-[12.5px]">{page.page} / {page.pages}</span>
          <button
            type="button"
            aria-label="Next page"
            disabled={loaded === 0 || page.page >= page.pages}
            onClick={() => onPageChange(page.page + 1)}
            className={PAGER_ICON_BUTTON}
          >
            <ChevronRightIcon className="size-4" aria-hidden="true" />
          </button>
        </div>
      </div>
      <p className="m-0 px-4 pb-3.5 text-xs leading-[1.55] text-muted-foreground">
        Each row is a locus’s strongest association. “Sig. in locus” counts its genome-wide-significant variants.
        {truncated ? ` Search and paging cover the strongest ${formatCount(loaded)} of ${formatCount(candidate)} loci (cap ${formatCount(cap)}).` : ""}
      </p>
    </section>
  );
});
