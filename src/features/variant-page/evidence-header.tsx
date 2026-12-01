import { ExportMenu, type ExportItem } from "@/features/variant-page/export-menu";
import type { Verdict } from "@/features/variant-page/verdict";
import { PValueText } from "@/features/variant-page/p-value-text";

/* The design says all three "record the release and thresholds". Only the JSON does: a CSV or TSV has the release in
   a column and no threshold at all, so the note says which file records what. */
export const EXPORT_NOTE =
  "Files hold every phenotype, whatever the search and filters. The JSON file also records the release and each ancestry\u2019s threshold.";

export const SINGLE_COHORT_EXPORT_NOTE =
  "Files hold every phenotype, whatever the search and filters. The JSON file also records the release and Bonferroni threshold.";

/**
 * The card's answer: how many results pass, the rule they were held to, and which
 * ancestries have nothing to say. When none passes it names the nearest miss
 * instead of an empty heading.
 */
export function EvidenceHeader({
  verdict,
  exportItems,
  singleCohort = false,
  conditionalMainEffect = false,
}: {
  verdict: Verdict;
  exportItems: readonly ExportItem[];
  singleCohort?: boolean;
  /** True when supplied PheWAS hypotheses include conditional main effects (`ADD-CONDTL`). */
  conditionalMainEffect?: boolean;
}) {
  const { closest } = verdict;
  const omitCohortName = singleCohort || Boolean(closest?.singleCohort);
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 px-5 pb-4 pt-[18px]">
      <div className="min-w-0 max-w-[780px] flex-[1_1_360px]">
        <div className="mb-1.5 flex flex-wrap items-center gap-2">
          <p className="text-xs font-bold uppercase leading-normal tracking-[0.08em] text-[#584199]">Evidence</p>
          {conditionalMainEffect ? (
            <span
              title="Includes main genotype effects estimated conditionally in a genotype-by-environment interaction model (at covariate reference E = 0), rather than a standard marginal additive GWAS."
              className="inline-flex min-h-5 items-center rounded-[4px] border border-[#e9d9a6] bg-caution-soft px-2 py-0.5 text-[11px] font-semibold leading-none text-[#7a4a06]"
            >
              Conditional main effect · ADD-CONDTL
            </span>
          ) : null}
        </div>
        <h2 id="evidence-heading" className="text-[22px] font-bold leading-[1.25]">{verdict.headline}</h2>
        {closest ? (
          <p className="mt-1.5 text-sm leading-[1.55]">
            Closest: <b>{closest.label}</b>
            {omitCohortName ? null : <> in {closest.ancestryLabel}</>}, p{closest.atFloor ? " " : " = "}
            <PValueText p={closest.p} atFloor={closest.atFloor} typographic className="font-sans text-sm" />
            {closest.threshold === null ? null : (
              <>
                {" "}(threshold <PValueText p={closest.threshold} atFloor={false} typographic className="font-sans text-sm" />)
              </>
            )}
            .
          </p>
        ) : null}
        <p className="mt-2 text-[13px] leading-[1.6] text-foreground/70">{verdict.rule}</p>
        {verdict.absent ? <p className="mt-1 text-[13px] leading-[1.6] text-foreground/70">{verdict.absent}</p> : null}
      </div>
      {/* ml-auto keeps the button (and the right-anchored menu under it) at the right edge when it wraps onto a line of its own. */}
      <ExportMenu items={exportItems} note={singleCohort ? SINGLE_COHORT_EXPORT_NOTE : EXPORT_NOTE} className="ml-auto" />
    </div>
  );
}
