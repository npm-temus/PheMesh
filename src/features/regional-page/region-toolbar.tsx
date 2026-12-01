"use client";

import type { ReactNode } from "react";
import Link from "@/components/DatasetLink";
import {
  ArrowLeftIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronsLeftIcon,
  ChevronsRightIcon,
  RotateCcwIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react";
import { LD_POPULATIONS, LD_POPULATION_LABEL, isLdPopulation, type LdPopulation } from "@/features/regional-page/contracts";
import { ExportMenu, type ExportItem } from "@/features/variant-page/export-menu";
import { cn, focusRing } from "@/lib/utils";
import { useDataset } from "@/components/DatasetProvider";

/* The same 44px touch floor / 38px desktop height every control on the phenotype page carries. */
const control = "min-h-11 sm:min-h-[38px]";
/* `aria-disabled`, not `disabled`: a button that disables itself under the keyboard (Reset view when the view is back where it started, a zoom at its
   limit) takes focus with it, and the next Tab starts again from the top of the page (WCAG 2.4.3). It stays focusable, announces that it is
   unavailable, and does nothing. */
const iconButton = cn(
  control,
  "inline-flex min-w-11 items-center justify-center bg-white px-2 text-[13px] font-semibold hover:bg-muted aria-disabled:cursor-not-allowed aria-disabled:opacity-40 aria-disabled:hover:bg-white sm:min-w-[34px]",
  focusRing,
);
const select = cn(control, "appearance-none rounded-[6px] border border-[#e2e4e8] bg-white pl-2.5 pr-7 text-[13px] font-semibold", focusRing);

export type GenesFilter = "coding" | "all";

type Step = Readonly<{ label: string; title: string; icon: ReactNode; onClick: () => void; disabled?: boolean }>;

/** A checkbox in the row of options. `disabled` is for one with nothing to act on: dimmed, and inert. */
function ToolbarCheckbox({ label, checked, onChange, disabled = false }: { label: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean }) {
  return (
    <label className={cn(control, "inline-flex items-center gap-1.5 whitespace-nowrap text-[13px] text-[#4b5563]", disabled && "opacity-50")}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        style={{ width: 16, height: 16, accentColor: "#584199" }}
      />
      {label}
    </label>
  );
}

/**
 * LocusZoom's toolbar, in the same order the old PheWeb page had it: back to the
 * Manhattan plot, then shift a long way left, shift left, zoom in, zoom out,
 * shift right, shift a long way right, then the LD population, the gene filter
 * and the downloads. The moves are buttons as well as the pointer and the keys
 * because a plot you can only drag is a plot a keyboard cannot use.
 */
export function RegionToolbar({
  backHref,
  backLabel,
  canPanLeft,
  canPanRight = true,
  canZoomIn,
  canZoomOut,
  canReset,
  onPan,
  onZoom,
  onReset,
  seriesControl,
  pop,
  onPop,
  genesFilter,
  onGenesFilter,
  geneCounts,
  labelCatalog,
  onLabelCatalog,
  catalogAvailable,
  legendShown,
  onLegend,
  exportItems,
}: {
  backHref?: string;
  backLabel?: string;
  canPanLeft: boolean;
  canPanRight?: boolean;
  canZoomIn: boolean;
  canZoomOut: boolean;
  canReset: boolean;
  onPan: (fraction: number) => void;
  onZoom: (factor: number) => void;
  onReset: () => void;
  seriesControl?: ReactNode;
  pop: LdPopulation;
  onPop: (pop: LdPopulation) => void;
  genesFilter: GenesFilter;
  onGenesFilter: (filter: GenesFilter) => void;
  /** Genes in the window after the filter, and before it; null while there are none to count. */
  geneCounts: { shown: number; total: number } | null;
  labelCatalog: boolean;
  onLabelCatalog: (on: boolean) => void;
  /** The catalog loaded: without it there is nothing to label. */
  catalogAvailable: boolean;
  /** Whether the colour key under the toolbar is shown. */
  legendShown: boolean;
  onLegend: (shown: boolean) => void;
  exportItems: readonly ExportItem[];
}) {
  const annotationsAvailable = useDataset().genomeBuild != null;
  const steps: readonly Step[] = [
    { label: "Shift left three quarters of the window", title: "Shift view 3/4 to the left", icon: <ChevronsLeftIcon className="size-4" aria-hidden="true" />, onClick: () => onPan(-0.75), disabled: !canPanLeft },
    { label: "Shift left a quarter of the window", title: "Shift view 1/4 to the left", icon: <ChevronLeftIcon className="size-4" aria-hidden="true" />, onClick: () => onPan(-0.25), disabled: !canPanLeft },
    { label: "Zoom in 2×", title: "Zoom in 2×", icon: <ZoomInIcon className="size-4" aria-hidden="true" />, onClick: () => onZoom(0.5), disabled: !canZoomIn },
    { label: "Zoom out 2×", title: "Zoom out 2×", icon: <ZoomOutIcon className="size-4" aria-hidden="true" />, onClick: () => onZoom(2), disabled: !canZoomOut },
    { label: "Shift right a quarter of the window", title: "Shift view 1/4 to the right", icon: <ChevronRightIcon className="size-4" aria-hidden="true" />, onClick: () => onPan(0.25), disabled: !canPanRight },
    { label: "Shift right three quarters of the window", title: "Shift view 3/4 to the right", icon: <ChevronsRightIcon className="size-4" aria-hidden="true" />, onClick: () => onPan(0.75), disabled: !canPanRight },
  ];
  return (
    <div role="toolbar" aria-label="Regional plot controls" className="flex flex-wrap items-center gap-x-2 gap-y-2 border-b border-[#eceef2] bg-[#fafafc] px-3.5 py-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {backHref && backLabel ? (
          <Link
            href={backHref}
            prefetch={false}
            className={cn(control, "inline-flex items-center gap-1.5 whitespace-nowrap rounded-[6px] border border-[#e2e4e8] bg-white px-2.5 text-[13px] font-semibold hover:bg-muted hover:no-underline", focusRing)}
          >
            <ArrowLeftIcon className="size-3.5" aria-hidden="true" />
            {backLabel}
          </Link>
        ) : null}

        <div role="group" aria-label="Move and zoom" className="inline-flex overflow-hidden rounded-[6px] border border-[#e2e4e8]">
          {steps.map((step, index) => (
            <button
              key={step.label}
              type="button"
              aria-label={step.label}
              title={step.title}
              aria-disabled={step.disabled ? true : undefined}
              onClick={step.disabled ? undefined : step.onClick}
              className={cn(iconButton, index > 0 && "border-l border-[#e2e4e8]")}
            >
              {step.icon}
            </button>
          ))}
        </div>

        <button
          type="button"
          aria-disabled={!canReset ? true : undefined}
          onClick={canReset ? onReset : undefined}
          className={cn(control, "inline-flex items-center gap-1.5 whitespace-nowrap rounded-[6px] border border-[#e2e4e8] bg-white px-2.5 text-[13px] font-semibold hover:bg-muted aria-disabled:cursor-not-allowed aria-disabled:opacity-40 aria-disabled:hover:bg-white", focusRing)}
        >
          <RotateCcwIcon className="size-3.5" aria-hidden="true" />
          Reset view
        </button>

        {seriesControl}
      </div>

      <div className="ml-auto flex flex-wrap items-center gap-x-2 gap-y-2">
        <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-[13px] text-[#4b5563]">
          LD population
          <select
            aria-label="LD population"
            disabled={!annotationsAvailable}
            title={annotationsAvailable ? undefined : "LD is not supplied for this dataset"}
            value={pop}
            onChange={(event) => { if (isLdPopulation(event.target.value)) onPop(event.target.value); }}
            className={select}
          >
            {LD_POPULATIONS.map((value) => <option key={value} value={value}>{LD_POPULATION_LABEL[value]}</option>)}
          </select>
        </label>
        <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-[13px] text-[#4b5563]">
          Genes
          <select
            aria-label="Genes to show"
            disabled={!annotationsAvailable}
            title={annotationsAvailable ? undefined : "Gene models are not supplied for this dataset"}
            value={genesFilter}
            onChange={(event) => onGenesFilter(event.target.value === "all" ? "all" : "coding")}
            className={select}
          >
            <option value="coding">Coding genes &amp; rRNA{geneCounts && geneCounts.shown !== geneCounts.total ? ` (${geneCounts.shown} of ${geneCounts.total})` : ""}</option>
            <option value="all">All features{geneCounts ? ` (${geneCounts.total})` : ""}</option>
          </select>
        </label>
        <ToolbarCheckbox label="Label catalog traits" checked={labelCatalog} onChange={onLabelCatalog} disabled={!catalogAvailable} />
        <ToolbarCheckbox label="Color key" checked={legendShown} onChange={onLegend} />
        <ExportMenu items={exportItems} label="Download" note="The plot as a PNG or SVG with its provenance, or the window's exact rows as a data file." />
      </div>
    </div>
  );
}
