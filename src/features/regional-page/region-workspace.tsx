"use client";

import { useState, type ReactNode } from "react";
import { DetailsStrip, type PhenotypeDetails } from "@/features/phenotype-page/details-strip";
import type { RegionRowsResponse, RegionWindow } from "@/features/regional-page/contracts";
import { RegionExplorer } from "@/features/regional-page/region-explorer";
import { inferEffectScale } from "@/lib/genomics/allele-alignment";
import type { Ancestry } from "@/lib/ancestry";
import { cn, focusRing } from "@/lib/utils";
import { useDataset } from "@/components/DatasetProvider";
import { datasetGroupLabel } from "@/lib/datasets";
import type { RegionSharedView } from "@/features/regional-page/shared-view";

/** One ancestry of the release, in registry order: how it is named and coloured, and whether this phenotype has it. */
export type RegionStratum = Readonly<{ ancestry: Ancestry; label: string; color: string; analysed: boolean }>;

/**
 * One ancestry at a time, the way the old page had one phenotype-and-ancestry
 * (`phenocode`) per URL, but switched in place: the window stays where it is and
 * the same locus is drawn for the other stratum. A stratum the phenotype was never
 * run in is shown and disabled, not hidden: that it was not analysed is a fact.
 */
function AncestrySwitch({ strata, active, onChange }: { strata: readonly RegionStratum[]; active: Ancestry; onChange: (ancestry: Ancestry) => void }) {
  const dataset = useDataset();
  return (
    <div role="group" aria-label={datasetGroupLabel(dataset)} className="inline-flex flex-wrap overflow-hidden rounded-[6px] border border-[#e2e4e8]">
      {strata.map(({ ancestry, label, color, analysed }, index) => (
        <button
          key={ancestry}
          type="button"
          aria-pressed={ancestry === active}
          disabled={!analysed}
          title={analysed ? undefined : "Not analyzed for this phenotype in this release"}
          onClick={() => onChange(ancestry)}
          className={cn(
            "inline-flex min-h-11 items-center gap-2 px-3 text-[13px] font-semibold disabled:cursor-not-allowed disabled:opacity-40 sm:min-h-[38px]",
            index > 0 && "border-l border-[#e2e4e8]",
            ancestry === active ? "bg-[#584199]/[.08] text-[#584199]" : "bg-white text-foreground hover:bg-muted",
            focusRing,
          )}
        >
          <span aria-hidden="true" style={{ display: "inline-block", width: 8, height: 8, borderRadius: 999, background: color }} />
          {label}
        </button>
      ))}
    </div>
  );
}

/**
 * The region page's interactive part: the details of the phenotype in the
 * ancestry on screen, and the explorer, with the ancestry switch in its toolbar.
 * Ancestry is state here, not the address, so switching it does not reload the
 * page; see `RegionExplorer` for why the address does not follow the view either.
 */
export function RegionWorkspace({
  trait,
  traitLabel,
  initialAncestry,
  strata,
  details,
  initialWindow,
  initialRows,
  initialFocus,
  initialView,
  expectedSnapshot,
  note,
  unhonouredNote,
}: {
  trait: string;
  traitLabel: string;
  initialAncestry: Ancestry;
  strata: readonly RegionStratum[];
  /** The details strip for each analysed ancestry. */
  details: Partial<Record<Ancestry, PhenotypeDetails>>;
  initialWindow: RegionWindow;
  /** Rows covering `initialWindow` in `initialAncestry`; copied views may retain a wider table window. */
  initialRows: RegionRowsResponse | null;
  initialFocus: string | null;
  initialView?: RegionSharedView | null;
  expectedSnapshot?: string | null;
  note?: ReactNode;
  /** Fallback notice when the URL requested an unanalysed ancestry; cleared once the user switches ancestry in place. */
  unhonouredNote?: ReactNode;
}) {
  const dataset = useDataset();
  const [ancestry, setAncestry] = useState<Ancestry>(initialAncestry);
  const [switchedAncestry, setSwitchedAncestry] = useState(false);
  const strip = details[ancestry];
  const effectScale =
    inferEffectScale(
      dataset,
      {
        cases: strip?.numCases ?? null,
        controls: strip?.numControls ?? null,
        samples: strip?.numSamples ?? null,
      },
      {
        phenocode: strip?.phenocode ?? trait,
        label: traitLabel,
        category: strip?.category ?? null,
      },
    ) === "log_odds"
      ? ("log_odds" as const)
      : undefined;
  const activeUnhonoured = switchedAncestry ? null : unhonouredNote;
  const combinedNote =
    note && activeUnhonoured ? (
      <>
        {note}
        {activeUnhonoured}
      </>
    ) : (
      note ?? activeUnhonoured ?? undefined
    );
  const handleAncestryChange = (next: Ancestry) => {
    if (next === ancestry) return;
    setAncestry(next);
    setSwitchedAncestry(true);
  };
  return (
    <div className="app-container space-y-4 pt-5">
      {strip ? <DetailsStrip details={strip} /> : null}
      <RegionExplorer
        trait={trait}
        traitLabel={traitLabel}
        ancestry={ancestry}
        initialWindow={initialWindow}
        initialRows={initialRows}
        initialFocus={initialFocus}
        initialView={initialView}
        expectedSnapshot={expectedSnapshot}
        comparisonGroups={strata.filter((row) => row.analysed).map((row) => row.ancestry)}
        effectScale={effectScale}
        sourceTest={strip?.sourceTest}
        highlightGene={null}
        seriesControl={
          strata.length > 1
            ? <AncestrySwitch strata={strata} active={ancestry} onChange={handleAncestryChange} />
            : undefined
        }
        note={combinedNote}
      />
    </div>
  );
}
