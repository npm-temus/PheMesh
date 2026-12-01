import type { ReactNode } from "react";
import Link from "@/components/DatasetLink";
import { ArrowRightIcon } from "lucide-react";
import { CANDIDATE_TEXT, GENOME_WIDE_TEXT } from "@/features/phenotype-page/answer";
import { HowToRead } from "@/features/phenotype-page/how-to-read";
import { howToReadNotes } from "@/features/phenotype-page/reading-notes";
import { missingEvidenceText, type Stratum } from "@/features/phenotype-page/strata";
import { formatCount } from "@/features/variant-page/format";
import { PValueText } from "@/features/variant-page/p-value-text";
import { lambdaCaveat, type AncestryLookup } from "@/lib/ancestry";
import { cn, formatCategoryLabel } from "@/lib/utils";

export type RelatedLink = Readonly<{ label: string; href: string }>;

type Cell = Readonly<{ content: ReactNode; muted: boolean }>;

const DASH = "—";

function cellsFor(strata: readonly Stratum[], pick: (stratum: Stratum) => ReactNode): Cell[] {
  return strata.map((stratum) =>
    stratum.status === "missing" ? { content: "Not analyzed", muted: true } : { content: pick(stratum), muted: false });
}

/**
 * Whether this stratum's λGC cell carries the pooled asterisk. The footnote is
 * drawn under exactly this condition: the details strip only footnotes the
 * stratum being viewed, but this table shows every stratum's λ, so a pooled one
 * is starred whichever stratum the page is on.
 */
const starred = (stratum: Stratum): boolean =>
  stratum.status !== "missing" && stratum.lambda !== null && stratum.pooled;

/**
 * "About this phenotype": the strata side by side, the phenotypes that
 * share this one's category, and the reading notes. A server component, so none
 * of it ships as client JS except the notes' own toggle.
 */
export function AboutSection({
  strata,
  related,
  ancestryLabel,
  ancestries,
  category,
  publicSummary = false,
  analysisGroups = false,
}: {
  strata: readonly Stratum[];
  related: readonly RelatedLink[];
  ancestryLabel: string;
  /** Names the release's strata in the reading notes and the pooled-λ footnote. */
  ancestries: AncestryLookup;
  category?: string | null;
  publicSummary?: boolean;
  analysisGroups?: boolean;
}) {
  const formattedCategory = category?.trim() ? formatCategoryLabel(category.trim()) : null;
  const compactGrid = strata.length <= 2;
  const metrics: ReadonlyArray<Readonly<{ key: string; label: ReactNode; ariaLabel?: string; cells: Cell[] }>> = [
    ...([ ["Samples", "numSamples"], ["Cases", "numCases"], ["Controls", "numControls"] ] as const)
      .filter(([, field]) => strata.some((s) => s.status !== "missing" && s[field] != null))
      .map(([label, field]) => ({ key: label, label, cells: cellsFor(strata, (s) => s[field] == null ? DASH : formatCount(s[field])) })),
    { key: "Variants tested", label: "Variants tested", cells: cellsFor(strata, (s) => (s.tested === null ? DASH : formatCount(s.tested))) },
    { key: `Loci ≤ ${GENOME_WIDE_TEXT}`, label: `Loci ≤ ${GENOME_WIDE_TEXT}`, cells: cellsFor(strata, (s) => (s.status === "ok" ? formatCount(s.genomeWide) : DASH)) },
    { key: `Loci ≤ ${CANDIDATE_TEXT}`, label: `Loci ≤ ${CANDIDATE_TEXT}`, cells: cellsFor(strata, (s) => (s.status === "ok" && s.candidateSupplied !== false ? formatCount(s.candidate) : DASH)) },
    {
      key: "Best p-value",
      label: "Best p-value",
      cells: cellsFor(strata, (s) =>
        s.lead ? (
          <PValueText p={s.lead.p} atFloor={s.lead.atFloor} typographic className="text-[12.5px] font-normal text-foreground" />
        ) : DASH,
      ),
    },
    {
      key: "lambda",
      label: <>λ<sub>GC</sub> (median)</>,
      ariaLabel: "λGC (median)",
      cells: cellsFor(strata, (s) => (s.lambda === null ? DASH : `${s.lambda.toFixed(3)}${starred(s) ? "*" : ""}`)),
    },
  ];
  const anyNull = strata.some((s) => s.status === "null");
  return (
    <section aria-labelledby="about-heading" className="grid min-w-0 gap-4">
      <h2 id="about-heading" className="text-[22px] font-bold">About this phenotype</h2>
      <div className={cn("grid min-w-0 items-start gap-4", compactGrid && "min-[1000px]:grid-cols-2")}>
        <div className="grid min-w-0 gap-2">
          <div
            role="region"
            aria-label={`Association summary by ${analysisGroups ? "analysis group" : "ancestry"} scroll region`}
            tabIndex={0}
            className="overflow-x-auto rounded-[6px] border border-[#e2e4e8] bg-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#584199]"
          >
            <table className={cn("w-full border-collapse text-[13px]", !compactGrid && "min-w-[560px]")}>
              <caption className="sr-only">Association summary for each {analysisGroups ? "analysis group" : "ancestry"}</caption>
              <thead>
                <tr className="bg-[#f6f7f9] text-xs font-semibold text-[#4b5563]">
                  <th scope="col" className="px-4 py-2.5 text-left font-semibold">Metric</th>
                  {strata.map((stratum) => (
                    <th key={stratum.ancestry} scope="col" className="px-3 py-2.5 text-right font-semibold">
                      <span className="inline-flex items-center justify-end gap-1.5">
                        <span aria-hidden="true" className="size-2 rounded-full" style={{ background: stratum.color }} />
                        {stratum.label}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {metrics.map((metric) => (
                  <tr key={metric.key} className="border-t border-[#eceef2]">
                    <th scope="row" aria-label={metric.ariaLabel} className="px-4 py-2.5 text-left font-normal text-[#4b5563]">{metric.label}</th>
                    {metric.cells.map((cell, index) => (
                      <td
                        key={strata[index].ancestry}
                        className={`px-3 py-2.5 text-right font-mono text-[12.5px] tabular-nums ${cell.muted ? "text-muted-foreground" : "text-foreground"}`}
                      >
                        {cell.content}
                      </td>
                    ))}
                  </tr>
                ))}
                {anyNull ? (
                  <tr className="border-t border-[#eceef2]">
                    <th scope="row" className="px-4 py-2.5 text-left font-normal text-[#4b5563]">Status</th>
                    {strata.map((s) => (
                      <td key={s.ancestry} className="px-3 py-2.5 text-right text-xs text-muted-foreground">
                        {s.status === "ok" ? "" : missingEvidenceText(s.status)}
                      </td>
                    ))}
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          {strata.filter(starred).map((stratum) => (
            <p key={stratum.ancestry} className="text-xs leading-[1.5] text-muted-foreground">* {lambdaCaveat(ancestries, stratum.ancestry)}</p>
          ))}
        </div>

        <div className="rounded-[6px] border border-[#e2e4e8] bg-white">
          <h3 className="px-4 pb-1 pt-3.5 text-sm font-bold">
            {formattedCategory ? `More in ${formattedCategory}` : "Related phenotypes"}
          </h3>
          <p className="px-4 pb-2 text-xs text-muted-foreground">
            {formattedCategory ? `Ranked by code proximity & signal · ${ancestryLabel}` : `Same category · ${ancestryLabel}`}
          </p>
          {related.length > 0 ? (
            <ul className="m-0 list-none p-0 px-2 pb-2">
              {related.map((item) => (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    prefetch={false}
                    className="flex min-h-11 items-center justify-between gap-2 rounded px-2 text-[13px] font-medium text-[#2d5da1] hover:bg-muted hover:text-[#584199] hover:no-underline sm:min-h-9"
                  >
                    <span className="first-letter:uppercase">{item.label}</span>
                    <ArrowRightIcon className="size-3.5 flex-none" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-4 pb-4 text-sm text-muted-foreground">No other phenotype shares this category in {ancestryLabel}.</p>
          )}
        </div>
      </div>

      <HowToRead notes={howToReadNotes(ancestries, publicSummary)} />
    </section>
  );
}
