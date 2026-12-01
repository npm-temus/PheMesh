import { ArrowRight } from "lucide-react";
import DatasetLink from "@/components/DatasetLink";
import PValue from "@/components/PValue";
import SectionHeader from "@/components/SectionHeader";
import { isGenomeWideSignificant } from "@/lib/constants";
import type { HomeTopSignal } from "@/lib/pheweb/home-summary";
import { cn, focusRing, formatCategoryLabel } from "@/lib/utils";

export interface StrongestSignalsProps {
  signals: readonly HomeTopSignal[];
  publicSource: boolean;
  /** Append `?ancestry=` on phenotype links so multi-stratum datasets open the winning stratum. */
  multiStratum?: boolean;
  /** Gate the `/top-hits` header action on dataset capability. */
  supportsTopHits?: boolean;
}

/**
 * Compact preview of the phenotypes carrying the strongest genome-wide
 * association signals in the active dataset. Renders a single semantic table
 * (multi-column on desktop, stacked rows on mobile with explicit ARIA table
 * roles so CSS display:block never drops semantics in WebKit) so links are
 * never duplicated in the accessibility tree.
 */
export function StrongestSignals({
  signals,
  publicSource,
  multiStratum,
  supportsTopHits = true,
}: StrongestSignalsProps) {
  if (signals.length === 0) return null;

  const prefetch = publicSource ? false : undefined;
  const includeAncestry =
    multiStratum ?? new Set(signals.map((sig) => sig.ancestry)).size > 1;

  return (
    <section
      aria-label="Strongest signals"
      className="app-container border-t border-[#e8e5f0] py-12"
    >
      <SectionHeader
        eyebrow="Lead associations"
        title="Strongest signals"
        description="Phenotypes with the strongest genome-wide association signals in this dataset."
        action={
          supportsTopHits ? (
            <DatasetLink
              href="/top-hits"
              prefetch={prefetch}
              className={cn(
                "group inline-flex items-center gap-1.5 rounded-sm text-[13.5px] font-semibold text-[#584199] transition-colors hover:text-[#44317a]",
                focusRing,
              )}
            >
              <span>All top hits</span>
              <ArrowRight
                size={15}
                aria-hidden="true"
                className="transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:group-hover:translate-x-0"
              />
            </DatasetLink>
          ) : undefined
        }
      />

      <div className="mt-6 overflow-hidden rounded-md border border-[#dcd9e4] bg-white shadow-[0_1px_2px_rgba(24,14,56,0.03)]">
        <table role="table" className="w-full border-collapse text-left">
          <caption className="sr-only">
            Phenotypes with the strongest genome-wide association signals
          </caption>
          <thead role="rowgroup" className="hidden border-b border-[#e8e5f0] bg-[#faf9fc] md:table-header-group">
            <tr role="row">
              <th
                scope="col"
                role="columnheader"
                className="px-4 py-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground"
              >
                Phenotype
              </th>
              <th
                scope="col"
                role="columnheader"
                className="px-4 py-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground"
              >
                Category
              </th>
              <th
                scope="col"
                role="columnheader"
                className="px-4 py-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground"
              >
                Lead variant / gene
              </th>
              <th
                scope="col"
                role="columnheader"
                className="px-4 py-3 text-right text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground"
              >
                P-value
              </th>
              <th
                scope="col"
                role="columnheader"
                className="px-4 py-3 text-right text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground"
              >
                Loci
              </th>
            </tr>
          </thead>
          <tbody role="rowgroup" className="divide-y divide-[#ece9f2]">
            {signals.map((sig) => {
              const categoryLabel = sig.category ? formatCategoryLabel(sig.category) : null;
              const variantLabel = sig.rsid ?? sig.variantId;
              const phenoHref =
                includeAncestry && sig.ancestry
                  ? `/pheno/${encodeURIComponent(sig.trait)}?ancestry=${encodeURIComponent(sig.ancestry)}`
                  : `/pheno/${encodeURIComponent(sig.trait)}`;
              return (
                <tr
                  key={`${sig.trait}|${sig.ancestry}`}
                  role="row"
                  className="block px-4 py-3.5 transition-colors hover:bg-[#f8f6fc] md:table-row md:p-0"
                >
                  <td role="cell" className="block md:table-cell md:px-4 md:py-3.5 md:align-middle">
                    <DatasetLink
                      href={phenoHref}
                      prefetch={prefetch}
                      className={cn(
                        "rounded-sm text-[14px] font-semibold text-foreground transition-colors hover:text-[#584199] hover:underline underline-offset-2",
                        focusRing,
                      )}
                    >
                      {sig.traitLabel}
                    </DatasetLink>
                  </td>

                  <td role="cell" className="mt-1.5 block md:mt-0 md:table-cell md:px-4 md:py-3.5 md:align-middle">
                    {categoryLabel ? (
                      <span className="inline-flex items-center rounded-md border border-[#e6e2f0] bg-[#f5f3fa] px-2.5 py-0.5 text-[11.5px] font-medium text-[#544675]">
                        {categoryLabel}
                      </span>
                    ) : (
                      <span
                        className="hidden text-sm text-muted-foreground md:inline"
                        aria-hidden="true"
                      >
                        &mdash;
                      </span>
                    )}
                  </td>

                  <td role="cell" className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[13px] md:mt-0 md:table-cell md:px-4 md:py-3.5 md:align-middle">
                    <span className="text-[11px] font-semibold uppercase tracking-[0.04em] text-muted-foreground md:hidden">
                      Lead
                    </span>
                    <div className="inline-flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      {sig.nearestGene ? (
                        <>
                          <DatasetLink
                            href={`/gene/${encodeURIComponent(sig.nearestGene)}`}
                            prefetch={prefetch}
                            className={cn(
                              "rounded-sm font-mono text-[13px] font-semibold text-[#584199] hover:underline underline-offset-2",
                              focusRing,
                            )}
                          >
                            {sig.nearestGene}
                          </DatasetLink>
                          <span aria-hidden="true" className="text-foreground/30">
                            &middot;
                          </span>
                        </>
                      ) : null}
                      <DatasetLink
                        href={`/variant/${encodeURIComponent(sig.variantId)}`}
                        prefetch={prefetch}
                        className={cn(
                          "rounded-sm font-mono text-[12.5px] text-foreground/75 transition-colors hover:text-[#584199] hover:underline underline-offset-2",
                          focusRing,
                        )}
                      >
                        {variantLabel}
                      </DatasetLink>
                    </div>
                  </td>

                  <td role="cell" className="mt-2 inline-flex items-baseline gap-2 pr-4 md:mt-0 md:table-cell md:whitespace-nowrap md:px-4 md:py-3.5 md:text-right md:align-middle">
                    <span className="text-[11px] font-semibold uppercase tracking-[0.04em] text-muted-foreground md:hidden">
                      P-value
                    </span>
                    <PValue
                      pval={sig.pval}
                      size="table"
                      significant={isGenomeWideSignificant(sig.pval)}
                    />
                  </td>

                  <td role="cell" className="mt-2 inline-flex items-center gap-1.5 md:mt-0 md:table-cell md:whitespace-nowrap md:px-4 md:py-3.5 md:text-right md:align-middle">
                    {sig.numPeaks > 0 ? (
                      <span
                        className="inline-flex items-center rounded-md border border-[#584199]/15 bg-[#584199]/[0.07] px-2 py-0.5 font-mono text-[12px] font-semibold tabular-nums text-[#4b3588]"
                        title={`${sig.numPeaks.toLocaleString("en-US")} genome-wide significant ${sig.numPeaks === 1 ? "locus" : "loci"}`}
                      >
                        {sig.numPeaks.toLocaleString("en-US")}
                        <span className="ml-1 font-sans text-[11px] font-medium text-[#4b3588]/80 md:hidden">
                          {sig.numPeaks === 1 ? "locus" : "loci"}
                        </span>
                      </span>
                    ) : (
                      <span
                        className="hidden text-sm text-muted-foreground md:inline"
                        aria-hidden="true"
                      >
                        &mdash;
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
