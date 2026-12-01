"use client";

import { useId, useTransition, type ReactNode } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useDataset } from "@/components/DatasetProvider";
import { useDatasetRouter as useRouter } from "@/lib/dataset-router";
import type { CapabilityIssue } from "@/features/visualizations-next/contracts";
import { CapabilityNotice } from "@/features/visualizations-next/components/capability-notice";
import { ConsequenceFilterControls } from "@/features/visualizations-next/phenotype/filtered/consequence-filter-controls";
import { buildAfFilterPresetHref } from "@/features/visualizations-next/phenotype/filtered/filter-state";
import { normalizeAfFilterPreset } from "@/lib/association-filters/presets";
import { CONSEQUENCE_CATEGORY_LABELS, normalizeConsequenceCategory, type ConsequenceCategory } from "@/lib/consequences";
import { cn, focusRing } from "@/lib/utils";

const actionButtonClass = cn(
  "inline-flex min-h-11 shrink-0 items-center justify-center rounded-[6px] bg-[#584199] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-[#4a3783] disabled:pointer-events-none disabled:opacity-50 md:min-h-9",
  focusRing,
);

function PlotIssueCard({
  description,
  caption,
  issue,
  actions,
}: {
  description: string;
  caption: string;
  issue: CapabilityIssue;
  actions?: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="viz-next min-w-0 overflow-hidden rounded-[6px] border border-[#e2e4e8] bg-white"
    >
      <div className="border-b border-[#e2e4e8] px-4 py-3.5">
        <h2 id={headingId} className="text-base font-bold leading-[1.3] text-foreground">
          Manhattan plot
        </h2>
        <p className="mt-[3px] text-xs text-muted-foreground">{description}</p>
      </div>
      <div className="grid min-w-0 gap-4 p-4">
        {actions ? <div className="flex w-full flex-wrap items-start gap-3">{actions}</div> : null}
        <CapabilityNotice issue={issue} />
        <p className="m-0 text-sm leading-6 text-muted-foreground">{caption}</p>
      </div>
    </section>
  );
}

/** An issue cannot render a ready chart or import an alternative renderer. */
export function PlotIssue({ issue, ancestryLabel }: { issue: CapabilityIssue; ancestryLabel: string }) {
  if (issue.code === "source_not_supplied") {
    return <UnavailableFilteredPlot issue={issue} ancestryLabel={ancestryLabel} />;
  }
  if (issue.status === "error" && issue.retryable) {
    return <RetryablePlotIssue issue={issue} ancestryLabel={ancestryLabel} />;
  }
  return (
    <PlotIssueCard
      description={`Genome-wide association for ${ancestryLabel}`}
      caption="This workspace requires the complete validated projection and its exact preset inventory."
      issue={issue}
    />
  );
}

function RetryablePlotIssue({ issue, ancestryLabel }: { issue: CapabilityIssue; ancestryLabel: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <PlotIssueCard
      description={`Genome-wide association for ${ancestryLabel}`}
      caption="This workspace requires the complete validated projection and its exact preset inventory."
      issue={issue}
      actions={(
        <button
          type="button"
          disabled={pending}
          onClick={() => startTransition(() => router.refresh())}
          className={actionButtonClass}
        >
          {pending ? "Retrying…" : "Retry"}
        </button>
      )}
    />
  );
}

function UnavailableFilteredPlot({ issue, ancestryLabel }: { issue: CapabilityIssue; ancestryLabel: string }) {
  const dataset = useDataset();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const [pending, startTransition] = useTransition();
  const preset = normalizeAfFilterPreset(search.get("afFilterPreset"));
  const category = normalizeConsequenceCategory(search.get("csq"));
  const hasActiveFilter = preset !== "all:all" || category !== "all";
  const fullSeriesUnavailable = dataset.source === "public" || (preset !== "all:all" && category === "all");
  const apply = (next: ConsequenceCategory) => startTransition(() => {
    const nextPreset = fullSeriesUnavailable ? "all:all" : preset;
    router.replace(buildAfFilterPresetHref(pathname, new URLSearchParams(search.toString()), nextPreset, null, next), { scroll: false });
  });
  return (
    <PlotIssueCard
      description={
        !hasActiveFilter
          ? `Genome-wide association for ${ancestryLabel}`
          : fullSeriesUnavailable
            ? `${ancestryLabel} · Filters unavailable`
            : `${ancestryLabel} · ${CONSEQUENCE_CATEGORY_LABELS[category]}`
      }
      caption={
        !hasActiveFilter
          ? "Plot summary data was not supplied for this stratum in the current dataset."
          : fullSeriesUnavailable
            ? "AF, variant-class, and consequence filters are unavailable on public summaries. Select Reset to All to restore the unfiltered plot."
            : "Consequence annotations are required to apply LOF and Non-synonymous filters. Select All to restore the plot."
      }
      issue={issue}
      actions={hasActiveFilter ? (
        <>
          {fullSeriesUnavailable ? null : (
            <ConsequenceFilterControls category={category} available={false} apply={apply} pending={pending} />
          )}
          <button
            type="button"
            disabled={pending}
            onClick={() => apply("all")}
            className={actionButtonClass}
          >
            Reset to All
          </button>
        </>
      ) : undefined}
    />
  );
}
