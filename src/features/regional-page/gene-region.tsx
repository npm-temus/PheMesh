"use client";

import { useEffect, useMemo, useRef, useTransition } from "react";
import { useAncestries } from "@/components/AncestryProvider";
import { useDatasetRouter as useRouter } from "@/lib/dataset-router";
import { ancestryHref } from "@/features/phenotype-page/links";
import type { GeneRegional, GeneSeriesOption } from "@/features/regional-page/gene-section";
import { RegionExplorer } from "@/features/regional-page/region-explorer";
import { windowCutNote } from "@/lib/genomics/region-window";
import type { GeneLocusAssociationRow } from "@/features/visualizations-next/gene-locus/contracts";
import { buildGeneSelectionHref } from "@/features/visualizations-next/gene-locus/state";
import { cn } from "@/lib/utils";

/** The id the table's "Regional plot" action scrolls to. */
export const GENE_REGIONAL_PLOT_ID = "gene-regional-plot";

/**
 * The regional plot on a gene page: the gene and its flanks, for one of the
 * phenotypes it is associated with.
 *
 * Which phenotype is the page's URL (`?trait=&ancestry=`), the same state the
 * association table below already keeps, so the table's rows and this menu are two
 * ways to say one thing, and a link to a plotted phenotype can be shared. A change
 * is a server navigation: the server reads the new series' rows for the gene
 * window and this component is handed them, keyed by series so the explorer opens
 * on them already drawn (and on the gene's own window again, as the old page did
 * when a row was chosen). `useTransition` keeps the old plot up, dimmed, until
 * they arrive.
 */
export function GeneRegion({
  canonicalGeneName,
  regional,
  associationRows,
}: {
  canonicalGeneName: string;
  regional: Extract<GeneRegional, { status: "ready" }>;
  /** Association rows already sent to the client, used to build series options without duplicating them in RSC payloads. */
  associationRows?: readonly GeneLocusAssociationRow[];
}) {
  const ancestries = useAncestries();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const options = useMemo<readonly GeneSeriesOption[]>(() => {
    if (!associationRows || associationRows.length === 0) return regional.options;
    const derived: GeneSeriesOption[] = associationRows.map((candidate) => ({
      trait: candidate.trait,
      ancestry: candidate.ancestry,
      label: `${candidate.trait_label ?? candidate.trait} · ${ancestries.label(candidate.ancestry)}`,
    }));
    const seen = new Set(derived.map((option) => `${option.trait}|${option.ancestry}`));
    for (const extra of regional.options) {
      const key = `${extra.trait}|${extra.ancestry}`;
      if (!seen.has(key)) {
        seen.add(key);
        derived.push(extra);
      }
    }
    return derived;
  }, [associationRows, regional.options, ancestries]);
  const current = options.findIndex((option) => option.trait === regional.trait && option.ancestry === regional.ancestry);
  /* The explorer's state belongs to the series, window and initial variant. A change of window or variant must also reset its view,
     selection and LD reference when the series stays the same. */
  const seriesKey = `${regional.trait}|${regional.ancestry}|${regional.window.chrom}:${regional.window.start}-${regional.window.end}|${regional.initialFocus ?? ""}`;
  const selectRef = useRef<HTMLSelectElement>(null);
  const refocus = useRef(false);

  /* The menu lives inside the keyed explorer, so a change replaces it, and a select that was disabled while the navigation was pending
     had already lost focus: a keyboard user was left on the page's body after every change. Put focus on the new one when the change
     has landed (or has not, and the select is simply usable again). */
  useEffect(() => {
    if (pending || !refocus.current) return;
    refocus.current = false;
    selectRef.current?.focus();
  }, [pending, seriesKey]);

  const choose = (index: number) => {
    const option = options[index];
    if (!option) return;
    refocus.current = true;
    startTransition(() => {
      router.replace(buildGeneSelectionHref(canonicalGeneName, { trait: option.trait, ancestry: option.ancestry, focus: null }), { scroll: false });
    });
  };

  const control = (
    <label className="inline-flex min-w-0 items-center gap-2 text-[13px] text-[#4b5563]">
      Phenotype
      <select
        ref={selectRef}
        aria-label="Phenotype and ancestry plotted"
        value={current >= 0 ? current : 0}
        disabled={pending}
        onChange={(event) => choose(Number(event.target.value))}
        className="min-h-11 max-w-[320px] min-w-0 appearance-none rounded-[6px] border border-[#e2e4e8] bg-white pl-3 pr-8 text-[13px] font-semibold sm:min-h-[38px]"
      >
        {options.map((option, index) => (
          <option key={`${option.trait}|${option.ancestry}`} value={index}>{option.label}</option>
        ))}
      </select>
    </label>
  );

  return (
    <div id={GENE_REGIONAL_PLOT_ID} aria-busy={pending} className={cn("min-w-0 scroll-mt-20 transition-opacity", pending && "opacity-60")}>
      <RegionExplorer
        key={seriesKey}
        trait={regional.trait}
        traitLabel={regional.traitLabel}
        ancestry={regional.ancestry}
        initialWindow={regional.window}
        initialRows={regional.initialRows}
        initialFocus={regional.initialFocus}
        highlightGene={regional.highlight}
        seriesControl={control}
        backHref={ancestryHref(regional.trait, regional.ancestry, new URLSearchParams())}
        backLabel="Manhattan plot"
        note={regional.cut ? windowCutNote(canonicalGeneName, regional.cut) : undefined}
      />
    </div>
  );
}
