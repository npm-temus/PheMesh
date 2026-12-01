"use client";

import { memo, useEffect, useId, useRef, useState, useTransition, type FormEvent } from "react";
import { AlertTriangleIcon, XIcon } from "lucide-react";
import { usePathname, useSearchParams } from "next/navigation";
import { useDatasetRouter as useRouter } from "@/lib/dataset-router";
import { thresholdParts } from "@/features/phenotype-page/answer";
import { LocusPlot, type StepAction } from "@/features/phenotype-page/locus-plot";
import type { Locus } from "@/features/phenotype-page/locus";
import { plotSubtitle, plotWarningHeading } from "@/features/phenotype-page/plot-copy";
import { ExportMenu, type ExportItem } from "@/features/variant-page/export-menu";
import { formatCount } from "@/features/variant-page/format";
import type { CapabilityResult } from "@/features/visualizations-next/contracts";
import { ConsequenceFilterControls } from "@/features/visualizations-next/phenotype/filtered/consequence-filter-controls";
import type { FilteredWorkspaceData } from "@/features/visualizations-next/phenotype/filtered/contracts";
import { buildAfFilterPresetHref } from "@/features/visualizations-next/phenotype/filtered/filter-state";
import { afFilterPresetById, afFilterPresetForClass, afFilterPresetForBounds, type AfFilterPreset, type AfFilterPresetId, type FilterableVariant } from "@/lib/association-filters/presets";
import { FULL_AF_RANGE, parseAfBound, validAfBounds } from "@/lib/association-filters/frequency";
import type { VariantClass } from "@/lib/association-filters/variant-class";
import type { ManhattanPointModel } from "@/features/visualizations-next/phenotype/manhattan/contracts";
import { cn, focusRing } from "@/lib/utils";
import { GENOME_WIDE_SIG, PEAK_PVAL_THRESHOLD } from "@/lib/constants";

type Ready = Extract<CapabilityResult<FilteredWorkspaceData>, { status: "ready" }>;

const CLASSES: ReadonlyArray<readonly [VariantClass, string]> = [
  ["all", "All"],
  ["snv", "SNVs"],
  ["indel", "Indels"],
];

const control = "min-h-11 sm:min-h-[38px]";

/**
 * The Manhattan plot and the controls that decide what it draws.
 *
 * The variant-class, AF and consequence controls change WHICH artifact the
 * server builds, so each is a URL change through the router rather than client
 * state, and takes a moment: `useTransition` keeps the old plot on screen,
 * dimmed and labelled "Updating", until the new one arrives. The plot always
 * shows the whole genome: there is no chromosome zoom.
 */
export const PlotCard = memo(function PlotCard({
  result,
  ancestryLabel,
  selectedId,
  focusId,
  selectedVariant,
  lookup,
  exportRootId,
  ariaLabel,
  dataExportItems,
  onLayout,
  onSelectPoint,
  onStep,
  onActivate,
}: {
  result: Ready;
  ancestryLabel: string;
  selectedId: string | null;
  /**
   * The reader's explicit selection, or null: not the default strongest locus,
   * and not an entry `?focus=` that matched nothing. The address bar does not
   * follow the selection, so a filter change carries it as `focus` itself.
   */
  focusId: string | null;
  /** The selected variant's alleles and AF, so a filter change keeps `focus` only if it stays eligible. */
  selectedVariant: FilterableVariant | null;
  lookup: (variantId: string) => Locus | undefined;
  exportRootId: string;
  ariaLabel: string;
  dataExportItems: readonly ExportItem[];
  onLayout: (layout: { width: number; height: number }) => void;
  onSelectPoint: (point: ManhattanPointModel, opener?: HTMLElement) => void;
  onStep: (action: StepAction) => void;
  onActivate: (opener?: HTMLElement) => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const [pending, startTransition] = useTransition();

  const { model, filter } = result.data;
  const preset = afFilterPresetById(filter.preset);
  const counts = filter.counts;

  const apply = (next: AfFilterPresetId, consequence = filter.consequenceCategory) => {
    /* The router's URL (`useSearchParams`) does not follow the selection, so
       `focus` comes from `focusId`. `plot` and `qqRank` belong to a chart
       selector that no longer exists, and `buildAfFilterPresetHref`'s default
       allowlist would otherwise re-emit them on every filter change. */
    const params = new URLSearchParams(search.toString());
    params.delete("plot");
    params.delete("qqRank");
    if (focusId) params.set("focus", focusId);
    else params.delete("focus");
    startTransition(() => {
      router.replace(buildAfFilterPresetHref(pathname, params, next, selectedVariant, consequence), { scroll: false });
    });
  };

  const filtered = filter.preset !== "all:all" || filter.consequenceCategory !== "all";
  const warnings = result.metadata.warnings ?? [];
  const hasSummaryBins = (model.summaryBins?.length ?? 0) > 0;
  const effectiveDataExportItems = counts.eligibleVariants > 0 || hasSummaryBins ? dataExportItems : [];

  return (
    <section
      aria-labelledby="plot-heading"
      aria-busy={pending}
      className="min-w-0 overflow-hidden rounded-[6px] border border-[#e2e4e8] bg-white"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b border-[#e2e4e8] px-4 py-3.5">
        <div className="min-w-0">
          <h2 id="plot-heading" className="text-base font-bold leading-[1.3]">Manhattan plot</h2>
          <p className="mt-[3px] text-xs text-muted-foreground">{plotSubtitle(ancestryLabel, filter, formatCount)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-[#4b5563]">
          {[
            { label: "Genome-wide", parts: thresholdParts(GENOME_WIDE_SIG), rule: "border-t-[1.5px] border-dashed border-[#b93842]" },
            { label: "Candidate", parts: thresholdParts(PEAK_PVAL_THRESHOLD), rule: "border-t-[1.25px] border-dotted border-[#64748b]" },
          ].map((entry) => (
            <span key={entry.label} className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span aria-hidden="true" className={cn("w-4", entry.rule)} />
              <span>
                {entry.label} {entry.parts.lead}
                <sup className="relative -top-[0.35em] ml-px text-[0.78em] leading-none">{entry.parts.exponent}</sup>
              </span>
            </span>
          ))}
        </div>
      </div>

      {filter.publicSummary ? <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#eceef2] bg-[#f8fafc] px-4 py-2">
        <p className="m-0 min-w-0 flex-1 text-xs leading-5 text-muted-foreground">Precomputed summary — dots mark reported variants, faint ranges show binned background variants.</p>
        {dataExportItems.length > 0 ? <ExportMenu label="Plot data" items={effectiveDataExportItems} note="Source-reported points and summary ranges. Counts for ranges remain unknown." /> : null}
      </div> : <fieldset disabled={pending} className="m-0 flex min-w-0 flex-wrap items-end gap-x-4 gap-y-2.5 border-0 border-b border-[#eceef2] p-0 px-4 py-3">
        <legend className="sr-only">Plot filters</legend>
        <div role="group" aria-label="Variant class" className="inline-flex rounded-[6px] border border-[#e2e4e8]">
          {CLASSES.map(([id, label], index) => (
            <button
              key={id}
              type="button"
              aria-pressed={preset.variantClass === id}
              onClick={() => apply(afFilterPresetForClass(filter.preset, id))}
              className={cn(
                control,
                "px-3.5 text-[13px] font-semibold first:rounded-l-[5px] last:rounded-r-[5px] focus-visible:relative focus-visible:z-10",
                index > 0 && "border-l border-[#e2e4e8]",
                preset.variantClass === id ? "bg-[#584199]/[.08] text-[#584199]" : "bg-white text-foreground hover:bg-muted",
                focusRing,
              )}
            >
              {label}
            </button>
          ))}
        </div>

        <AfRange preset={preset} pending={pending} onApply={(next) => apply(next)} />

        {filter.consequenceAvailable ? (
          /* `viz-next` supplies the --primary/--input/--ring tokens this control is
             styled with; outside it they are undefined and it renders unstyled. */
          <div className="viz-next min-w-0">
            <ConsequenceFilterControls
              category={filter.consequenceCategory}
              available
              apply={(category) => apply(filter.preset, category)}
              pending={pending}
            />
          </div>
        ) : (
          <div className="grid gap-[3px] text-xs text-muted-foreground">
            Consequence
            <span className={cn(control, "inline-flex items-center rounded-[6px] border border-dashed border-[#cfd3da] bg-[#f6f7f9] px-3 text-[13px] text-muted-foreground")}>
              Not annotated in this release
            </span>
          </div>
        )}
        {pending ? (
          <p role="status" className="m-0 inline-flex min-h-[38px] items-center gap-2 text-xs font-semibold text-[#584199]">
            <span aria-hidden="true" className="size-3 animate-spin rounded-full border-2 border-[#584199]/30 border-t-[#584199] motion-reduce:animate-none" />
            Updating plot…
          </p>
        ) : null}
        {dataExportItems.length > 0 ? (
          <ExportMenu className="ml-auto" label="Plot data" items={effectiveDataExportItems} note="Retained plotted rows and the aggregate tiles behind the shaded layer, for the current filters." />
        ) : null}
      </fieldset>}

      {warnings.length > 0 ? (
        <div
          role="status"
          data-slot="plot-warnings"
          className="mx-4 mt-3 flex flex-col gap-1.5 rounded-[6px] border border-[#f59e0b]/40 bg-[#fffbeb] px-3.5 py-2.5 text-xs leading-5 text-[#92400e]"
        >
          {warnings.map((warning) => {
            const heading = plotWarningHeading(warning);
            return (
              <div key={warning.code} data-warning-code={warning.code} className="flex items-start gap-2">
                <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-[#b45309]" aria-hidden="true" />
                <p className="m-0 min-w-0 flex-1">
                  {heading ? <><span className="font-semibold">{heading}</span>{" "}</> : null}
                  {warning.message}
                </p>
              </div>
            );
          })}
        </div>
      ) : null}

      {filter.publicSummary
        ? model.points.length === 0 && !hasSummaryBins ? (
            <p role="status" className="m-2 rounded-[6px] border border-dashed border-[#cfd3da] p-4 text-sm text-muted-foreground">
              No summary variants or background ranges were supplied for this phenotype.
            </p>
          ) : null
        : counts.eligibleVariants === 0 ? (
            <p role="status" className="m-2 rounded-[6px] border border-dashed border-[#cfd3da] p-4 text-sm text-muted-foreground">
              No variants match the selected filters.
            </p>
          ) : null}
      <div className={cn("transition-opacity", pending && "opacity-60")}>
        <LocusPlot
          model={model}
          title={`Manhattan plot for ${model.trait}, ${model.ancestry}`}
          selectedId={selectedId}
          lookup={lookup}
          exportRootId={exportRootId}
          ariaLabel={ariaLabel}
          onSelect={onSelectPoint}
          onStep={onStep}
          onActivate={onActivate}
          onLayout={onLayout}
        />
      </div>

      <p className="m-0 border-t border-[#e2e4e8] px-4 pb-3.5 pt-3 text-xs leading-[1.55] text-muted-foreground">
        {filter.publicSummary ? (
          "Selected locus is highlighted in purple. Click a dot, press arrow keys with the plot focused, or pick a row below to inspect. Press Enter to inspect details."
        ) : (
          <>
            The dots mark every peak’s lead and the strongest variants; the shaded layer aggregates the rest into position × significance tiles. Chromosomes alternate between two colors, and the selected locus is highlighted in purple.
            {filtered ? " The filters above redraw the plot only." : ""} Frequency ranges filter by source AF; tables and variant details report the same source AF. The loci table below is exact and is not affected by them.
            {preset.afBand !== "all" ? " An AF range leaves out variants with no AF." : ""} Click a dot, press the arrow keys with the plot focused, or pick a row of the loci table to inspect a locus; press Enter to inspect details. Its panel links to the regional plot around it.
          </>
        )}
      </p>
    </section>
  );
});

/**
 * The AF filter: two boxes that start at the whole range, which is no filter at all.
 *
 * A range is applied on Enter or "Apply", never per keystroke: each one rebuilds the plot on
 * the server, so a half-typed number must not cost a round trip. What the reader has typed is
 * kept with the range it was typed against, so it lapses by itself once the applied range
 * changes (Reset, or a link to another range) and the boxes show what the plot is showing.
 */
function AfRange({
  preset,
  pending,
  onApply,
}: {
  preset: AfFilterPreset;
  pending: boolean;
  onApply: (next: AfFilterPresetId) => void;
}) {
  const id = useId();
  const appliedMin = String(preset.afMin ?? FULL_AF_RANGE.min);
  const appliedMax = String(preset.afMax ?? FULL_AF_RANGE.max);
  const appliedKey = `${appliedMin}:${appliedMax}`;
  const [draft, setDraft] = useState<{ base: string; min: string; max: string } | null>(null);
  const [showError, setShowError] = useState(false);
  const minBox = useRef<HTMLInputElement>(null);
  const maxBox = useRef<HTMLInputElement>(null);
  const refocus = useRef<HTMLInputElement | null>(null);

  const typed = draft?.base === appliedKey ? draft : null;
  const min = typed?.min ?? appliedMin;
  const max = typed?.max ?? appliedMax;
  const lo = parseAfBound(min);
  const hi = parseAfBound(max);
  const bounds = lo !== null && hi !== null && validAfBounds({ min: lo, max: hi }) ? { min: lo, max: hi } : null;
  const next = bounds ? afFilterPresetForBounds(preset.variantClass, bounds) : null;
  const unchanged = next === preset.id;
  const active = preset.afBand !== "all";
  const invalid = showError && bounds === null;
  // A box that is not a number is the one at fault; two numbers in the wrong order are both.
  const minInvalid = invalid && (lo === null || hi !== null);
  const maxInvalid = invalid && (hi === null || lo !== null);
  const problem = lo === null || hi === null ? "Enter numbers from 0 to 1." : "The minimum must be below the maximum.";

  /* The fieldset around the toolbar disables every control while the plot rebuilds, and the
     browser answers by dropping focus to the page without an event, so a reader who pressed
     Enter would lose their place. Put it back once the update lands, unless they moved on. */
  useEffect(() => {
    const box = refocus.current;
    if (pending || !box) return;
    refocus.current = null;
    if (document.activeElement === document.body) box.focus();
  }, [pending]);

  const edit = (patch: { min?: string; max?: string }) => {
    setDraft((previous) => {
      const from = previous?.base === appliedKey ? previous : { min: appliedMin, max: appliedMax };
      return { base: appliedKey, min: from.min, max: from.max, ...patch };
    });
    setShowError(false);
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!next) {
      setShowError(true);
      return;
    }
    if (unchanged) return;
    if (event.currentTarget.contains(document.activeElement)) {
      refocus.current = document.activeElement === minBox.current ? minBox.current : maxBox.current;
    }
    onApply(next);
  };

  const describedBy = [invalid ? `${id}-error` : null, active ? `${id}-detail` : null].filter(Boolean).join(" ") || undefined;
  const boxProps = (bad: boolean) => ({
    type: "text",
    inputMode: "decimal",
    autoComplete: "off",
    autoCapitalize: "off",
    spellCheck: false,
    "aria-invalid": bad,
    "aria-describedby": describedBy,
    className: cn(
      control,
      "w-24 rounded-[6px] border px-2.5 font-mono text-base disabled:cursor-wait sm:w-20 sm:text-sm",
      bad
        ? "border-[#dc2626] bg-white text-foreground"
        : active && unchanged
          ? "border-[#584199] bg-[#584199]/[.08] text-[#584199]"
          : "border-[#e2e4e8] bg-white text-foreground",
      focusRing,
    ),
  }) as const;

  return (
    <form
      noValidate
      onSubmit={submit}
      onBlur={(event) => {
        // Say what is wrong when the reader leaves the pair, not as they tab from one box to the other.
        if (!event.currentTarget.contains(event.relatedTarget)) setShowError(true);
      }}
      className="grid min-w-0 gap-[3px] text-xs text-muted-foreground"
    >
      {/* `w-0 min-w-full`: the label row never asks for more width than the boxes have, so a message
          wraps inside the form instead of widening it and pushing the toolbar onto another row. */}
      <div className="flex w-0 min-w-full flex-wrap items-baseline gap-x-1.5">
        <span id={`${id}-label`} title="Frequency ranges use source AF, from 0 to 1.">AF</span>
        {invalid ? <span id={`${id}-error`} role="alert" className="basis-full text-[#b91c1c]">{problem}</span> : null}
      </div>
      <div role="group" aria-labelledby={`${id}-label`} className="flex flex-wrap items-center gap-x-1.5 gap-y-1.5">
        <input
          {...boxProps(minInvalid)}
          ref={minBox}
          aria-label="Minimum source allele frequency"
          value={min}
          onChange={(event) => edit({ min: event.target.value })}
        />
        <span aria-hidden="true" className="text-[13px]">to</span>
        <input
          {...boxProps(maxInvalid)}
          ref={maxBox}
          aria-label="Maximum source allele frequency"
          value={max}
          onChange={(event) => edit({ max: event.target.value })}
        />
        {/* One slot, not two: Apply and Reset side by side are wider than the toolbar has room for on a
            laptop, and it would wrap onto a second row. While the boxes differ from what is applied,
            Apply is the action that matters; otherwise a range that is applied offers the way back. */}
        {!unchanged ? (
          <button
            type="submit"
            className={cn(control, "rounded-[6px] bg-[#584199] px-3.5 text-[13px] font-semibold text-white hover:bg-[#4a3783] disabled:cursor-wait disabled:opacity-50", focusRing)}
          >
            Apply
          </button>
        ) : active ? (
          <button
            type="button"
            onClick={() => onApply(`${preset.variantClass}:all`)}
            className={cn(control, "inline-flex items-center gap-1 rounded-[6px] px-2.5 text-[13px] font-semibold text-[#584199] hover:bg-[#584199]/[.08] disabled:cursor-wait", focusRing)}
          >
            Reset
            <XIcon aria-hidden="true" className="size-3.5" />
          </button>
        ) : null}
      </div>
      {active ? <span id={`${id}-detail`} className="sr-only">Showing {preset.afLabel}. Variants with no AF are excluded.</span> : null}
    </form>
  );
}
