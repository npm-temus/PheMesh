"use client";

import { useId, useMemo, useState } from "react";
import Link from "@/components/DatasetLink";
import { useDatasetRouter as useRouter } from "@/lib/dataset-router";
import { ChevronLeftIcon, ChevronRightIcon, ChevronsLeftIcon, ChevronsRightIcon, SearchIcon } from "lucide-react";
import { useAncestries } from "@/components/AncestryProvider";
import { DatasetGroupName } from "@/components/DatasetProvider";
import PValue from "@/components/PValue";
import { isGenomeWideSignificant } from "@/lib/constants";
import type { GeneLocusAssociationRow } from "@/features/visualizations-next/gene-locus/contracts";
import { buildGenePhenotypeHref, buildGeneSelectionHref, buildGeneVariantHref, geneSelectionState } from "@/features/visualizations-next/gene-locus/state";
import { GENE_REGIONAL_PLOT_ID } from "@/features/regional-page/gene-region";
import { PAGER_ICON_BUTTON, SELECTED_ROW } from "@/features/variant-page/controls";
import { formatBeta, formatFreq, formatSe } from "@/features/variant-page/format";
import { wordMatcher } from "@/lib/search-text";
import { cn, focusRing, preferredScrollBehavior } from "@/lib/utils";

export const GENE_LOCUS_TABLE_PAGE_SIZE = 25;

type GeneTableSort = "p" | "phenotype" | "effect";

const COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const toolbarControl = "min-h-11 rounded-[6px] border border-[#e2e4e8] bg-white px-3 text-[13px] sm:min-h-[38px]";

/*
 * Styled like the Variants and Top loci tables around it, with their class strings, and NOT with the
 * shadcn `Button`/`Table`/`EvidenceRail` this component used to be built from. Those take their radius,
 * border colour, card and accent tokens from `.viz-next`, which this page is not inside: out here a
 * `rounded-md` is 0px, a bare `border` is near-black `currentColor`, and `bg-card` is nothing. The result
 * was square, heavy-ruled buttons and a thick box that looked like another site. `gene-associations-card.test.tsx`
 * pins that those imports do not come back.
 */
/* Seven columns, so the gap between them is 16px (the loci table's is 14px), not the 32px of the five-column tables, while the first and last keep the card's 16px edge.
   The old table fit a ~1000px window on one line, so this one has to as well: the estimate/SE may wrap and the lead variant may break after its
   position when the card is tight, and nothing else breaks (a MAF of 9.9e-5 must never split at its minus sign). */
const head = "whitespace-nowrap px-2 py-2 text-xs font-semibold text-[#4b5563] first:pl-4 last:pr-4";
const cell = "border-t border-[#eceef2] px-2 py-2.5 align-middle first:pl-4 last:pr-4";
/* In-page actions: a bordered control that shows when it is the one in force. 44px to touch, 32px with a pointer. */
const rowAction =
  "inline-flex min-h-11 items-center justify-center whitespace-nowrap rounded-[6px] border border-[#e2e4e8] bg-white px-2.5 text-xs font-semibold hover:bg-[#f9f8fc] aria-pressed:border-[#584199]/40 aria-pressed:bg-[#584199]/[.035] aria-pressed:text-[#584199] sm:min-h-8";
/* Navigations away, set under the thing each goes to as the loci table sets its "Regional plot" link under the variant:
   the phenotype's Manhattan under the phenotype, the variant's PheWAS under the variant. */
const cellLink =
  "inline-flex min-h-8 items-center whitespace-nowrap rounded font-sans text-xs font-semibold text-[#2d5da1] hover:text-[#584199] hover:underline sm:min-h-6";

/**
 * A variant id that may break after its position (`1:177929986:` / `G:C`) when its column is tight, and nowhere else: a break before the
 * last allele (`1:177929986:G:` / `C`) reads as a mistake. `<wbr>` rather than a zero-width space, so copying the id still gives the plain id.
 */
function BreakableId({ id }: { id: string }) {
  const [chrom, position, ...alleles] = id.split(":");
  if (position === undefined || alleles.length === 0) return <>{id}</>;
  return (
    <>
      {chrom}:{position}:<wbr />
      {alleles.join(":")}
    </>
  );
}

function Swatch({ ancestry }: { ancestry: GeneLocusAssociationRow["ancestry"] }) {
  const ancestries = useAncestries();
  return <span aria-hidden="true" className="mr-1.5 inline-block h-2.5 w-2.5 rounded-[1px] align-middle" style={{ backgroundColor: ancestries.color(ancestry) }} />;
}

export function GenePhenotypeTable({
  canonicalGeneName,
  rows,
  plotted = null,
  canPlot = true,
}: {
  canonicalGeneName: string;
  rows: readonly GeneLocusAssociationRow[];
  /** The phenotype and ancestry the regional plot shows, so its row says so. */
  plotted?: { trait: string; ancestry: GeneLocusAssociationRow["ancestry"] } | null;
  /** A plot could be drawn for a row: false where the gene has no coordinates or no plottable chromosome, and the button would do nothing. */
  canPlot?: boolean;
}) {
  const ancestries = useAncestries();
  const router = useRouter();
  const noteId = useId();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<GeneTableSort>("p");
  const [page, setPage] = useState(0);
  const hasFilter = query.trim().length > 0;
  const filtered = useMemo(() => {
    const matches = wordMatcher<GeneLocusAssociationRow>(
      query,
      (row) => `${row.trait_label ?? ""} ${row.trait} ${ancestries.label(row.ancestry)} ${row.ancestry} ${row.best_variant_id ?? ""}`,
    );
    const matched = hasFilter ? rows.filter(matches) : [...rows];
    if (sort === "phenotype") {
      matched.sort((a, b) =>
        COLLATOR.compare(a.trait_label ?? a.trait, b.trait_label ?? b.trait) || a.best_pval - b.best_pval,
      );
    } else if (sort === "effect") {
      matched.sort((a, b) => {
        const absA = a.beta === null ? -1 : Math.abs(a.beta);
        const absB = b.beta === null ? -1 : Math.abs(b.beta);
        return absB - absA || a.best_pval - b.best_pval;
      });
    } else {
      matched.sort((a, b) => a.best_pval - b.best_pval);
    }
    return matched;
  }, [rows, query, hasFilter, sort, ancestries]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / GENE_LOCUS_TABLE_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const start = currentPage * GENE_LOCUS_TABLE_PAGE_SIZE;
  const end = Math.min(filtered.length, start + GENE_LOCUS_TABLE_PAGE_SIZE);
  const pageRows = filtered.slice(start, end);
  const range = filtered.length === 0
    ? hasFilter
      ? `0 matching of ${rows.length.toLocaleString("en-US")} exact rows`
      : "0 exact rows"
    : hasFilter
      ? `Rows ${(start + 1).toLocaleString("en-US")}-${end.toLocaleString("en-US")} of ${filtered.length.toLocaleString("en-US")} matching (${rows.length.toLocaleString("en-US")} total) exact rows`
      : `Rows ${(start + 1).toLocaleString("en-US")}-${end.toLocaleString("en-US")} of ${filtered.length.toLocaleString("en-US")} exact rows`;

  /* The old gene page's row was a link to the plot of that phenotype in this gene. Here it picks the
     phenotype in the URL and brings the plot below this table into view. */
  const showRegional = (row: GeneLocusAssociationRow) => {
    router.replace(buildGeneSelectionHref(canonicalGeneName, geneSelectionState(row)), { scroll: false });
    const target = document.getElementById(GENE_REGIONAL_PLOT_ID);
    const behavior = preferredScrollBehavior();
    target?.scrollIntoView({ behavior, block: "start" });
  };

  return (
    <>
      {rows.length > 1 ? (
        <div className="flex flex-wrap items-center gap-3 border-b border-[#e2e4e8] bg-[#fafbfc] px-4 py-3">
          <label className="relative min-w-[200px] flex-1">
            <span className="sr-only">Filter phenotype associations</span>
            <SearchIcon aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={query}
              onChange={(event) => { setQuery(event.target.value); setPage(0); }}
              placeholder="Filter phenotypes, groups or lead variants"
              className={cn(toolbarControl, "w-full pl-9", focusRing)}
            />
          </label>
          <label className="flex items-center gap-2 text-xs text-[#4b5563]">
            Sort
            <select
              value={sort}
              onChange={(event) => { setSort(event.target.value as GeneTableSort); setPage(0); }}
              className={cn(toolbarControl, focusRing)}
            >
              <option value="p">Best p-value</option>
              <option value="phenotype">Phenotype A-Z</option>
              <option value="effect">Largest effect</option>
            </select>
          </label>
        </div>
      ) : null}
      {/* `relative` is load-bearing: the visually hidden text in the table (the Actions heading, every p-value's spoken form) is
          absolutely positioned, and with no positioned ancestor it escapes this scroller's clip and widens the whole PAGE by the
          width of the table (373px of sideways scroll at 401px wide). The shadcn wrapper this replaced had it for that reason. */}
      <div role="region" aria-label="Gene phenotype associations scroll region" tabIndex={0} className="relative overflow-x-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#584199]">
        <table aria-label={`Phenotype associations for ${canonicalGeneName}`} aria-describedby={noteId} className="w-full border-collapse text-left" style={{ minWidth: 840 }}>
          <thead className="bg-[#f6f7f9]">
            <tr>
              <th scope="col" className={head}>Phenotype</th>
              <th scope="col" className={head}><DatasetGroupName /></th>
              <th scope="col" className={cn(head, "text-right")}>Best p</th>
              <th scope="col" className={cn(head, "text-right")}>Effect (SE)</th>
              <th scope="col" className={cn(head, "text-right")}>AF</th>
              <th scope="col" className={head}>Lead variant</th>
              <th scope="col" className={head}><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {pageRows.map((row) => {
              const isPlotted = plotted !== null && plotted.trait === row.trait && plotted.ancestry === row.ancestry;
              const phewasHref = buildGeneVariantHref(row);
              return (
                <tr key={`${row.trait}:${row.ancestry}`} data-plotted={isPlotted ? "true" : undefined} className={cn("hover:bg-[#f9f8fc]", isPlotted && SELECTED_ROW)}>
                  <td className={cell}>
                    <span className="text-sm font-medium">{row.trait_label ?? row.trait}</span>
                    {isPlotted ? (
                      <span className="ml-2 inline-block rounded-[4px] bg-[#584199]/[.08] px-1.5 py-px align-middle text-[10px] font-bold uppercase tracking-[0.06em] text-[#584199]">
                        Plotted
                      </span>
                    ) : null}
                    <div>
                      <Link prefetch={false} className={cn(cellLink, focusRing)} href={buildGenePhenotypeHref(row)}>Phenotype Manhattan</Link>
                    </div>
                  </td>
                  <td className={cn(cell, "whitespace-nowrap text-sm")}>
                    <Swatch ancestry={row.ancestry} />
                    {ancestries.label(row.ancestry)}
                  </td>
                  <td className={cn(cell, "text-right")}><PValue pval={row.best_pval} size="table" significant={isGenomeWideSignificant(row.best_pval)} /></td>
                  <td className={cn(cell, "text-right font-mono text-[12.5px]")}>
                    {formatBeta(row.beta)} <span className="text-muted-foreground">({formatSe(row.se)})</span>
                  </td>
                  <td className={cn(cell, "whitespace-nowrap text-right font-mono text-[12.5px]")}>{formatFreq(row.af)}</td>
                  <td className={cn(cell, "font-mono text-[12.5px]")}>
                    {row.best_variant_id ? <BreakableId id={row.best_variant_id} /> : "—"}
                    {/* Only where a lead variant is known. Most rows have none, and a link to
                        `/variant/null` is worse than no link. */}
                    {phewasHref ? (
                      <div>
                        <Link prefetch={false} className={cn(cellLink, focusRing)} href={phewasHref}>Variant PheWAS</Link>
                      </div>
                    ) : null}
                  </td>
                  <td className={cell}>
                    {canPlot ? (
                      <button type="button" aria-pressed={isPlotted} onClick={() => showRegional(row)} className={cn(rowAction, focusRing)}>Regional plot</button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {hasFilter && pageRows.length === 0 ? (
        <p className="m-0 border-t border-[#eceef2] px-4 py-6 text-center text-sm text-[#4b5563]">
          No phenotype associations match this filter.
        </p>
      ) : null}

      <div role="group" aria-label="Gene association table pagination" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-t border-[#e2e4e8] px-4 py-3 text-[13px]">
        <p aria-live="polite" className="m-0 text-[#4b5563]">{range}</p>
        {/* One page has nothing to turn, and four disabled buttons under three rows was most of what looked unlike the cards above. */}
        {pageCount > 1 ? (
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" aria-label="First page" disabled={currentPage === 0} onClick={() => setPage(0)} className={PAGER_ICON_BUTTON}>
              <ChevronsLeftIcon className="size-4" aria-hidden="true" />
            </button>
            <button type="button" aria-label="Previous page" disabled={currentPage === 0} onClick={() => setPage((value) => Math.max(0, value - 1))} className={PAGER_ICON_BUTTON}>
              <ChevronLeftIcon className="size-4" aria-hidden="true" />
            </button>
            <span className="min-w-20 text-center font-mono text-[12.5px]">{(currentPage + 1).toLocaleString("en-US")} / {pageCount.toLocaleString("en-US")}</span>
            <button type="button" aria-label="Next page" disabled={currentPage >= pageCount - 1} onClick={() => setPage((value) => Math.min(pageCount - 1, value + 1))} className={PAGER_ICON_BUTTON}>
              <ChevronRightIcon className="size-4" aria-hidden="true" />
            </button>
            <button type="button" aria-label="Last page" disabled={currentPage >= pageCount - 1} onClick={() => setPage(pageCount - 1)} className={PAGER_ICON_BUTTON}>
              <ChevronsRightIcon className="size-4" aria-hidden="true" />
            </button>
          </div>
        ) : null}
      </div>

      <div className="border-t border-[#e2e4e8] px-4 pb-3.5 pt-3 text-xs leading-[1.55] text-muted-foreground">
        <p id={noteId} className="m-0">
          Source-qualified phenotype associations materialized for this gene label; every accepted exact row is reachable without sampling. Plotting a row preserves this gene page; phenotype Manhattan and variant PheWAS are separate actions.
        </p>
      </div>
    </>
  );
}
