"use client";

import { memo, useLayoutEffect, useMemo, useRef } from "react";
import type { Hit } from "@/features/phenotype-page/plot-geometry";
import { locusLabel, type Locus } from "@/features/phenotype-page/locus";
import { formatBeta, formatConsequence, formatExponent, formatFreq, formatSe, P_UNDERFLOW } from "@/features/variant-page/format";
import type { ManhattanPointModel } from "@/features/visualizations-next/phenotype/manhattan/contracts";

export const TOOLTIP_WIDTH = 264;

export type TooltipRow = Readonly<{ label: string; value: string }>;

/** What a row says about a dot, whichever of the table's locus or the plotted point it is read from. */
type Facts = Pick<Locus, "rsids" | "genes" | "p" | "atFloor" | "beta" | "se" | "af" | "maf" | "sig">;

const factsOf = (point: ManhattanPointModel): Facts => ({
  rsids: point.rsids,
  genes: point.nearestGenes,
  p: point.pval,
  atFloor: point.atPValueFloor,
  beta: point.beta,
  se: point.se,
  af: point.af,
  maf: point.maf,
  sig: point.significantInPeak,
});

/**
 * The rows under a dot's heading, in the order of the old PheWeb hover card: rsid,
 * nearest genes, consequence, P-value, Beta (se), AF (or MAF when AF is absent),
 * the peak's size.
 *
 * Only what this release has is a row. The old card also printed the annotated
 * gene and the allele count, and the source files carry neither (`gene_name` and
 * the sample counts are not in this build), so there is nothing to put in them;
 * `consequence` is the same, and appears only when a source supplies it. A row
 * whose value is null is left out rather than shown as a dash.
 *
 * A table locus wins over the plotted point wherever there is one. The inspector
 * beside the plot reads the locus, and the two can disagree about the same peak:
 * the scan counts 71 genome-wide variants in HbA1c's HBB peak where PheWeb's top
 * hits count 70. A hover card that printed one number while the inspector showed
 * the other would be wrong on one of them.
 */
export function tooltipRows(point: ManhattanPointModel, locus: Locus | undefined, interaction = false): TooltipRow[] {
  const facts: Facts = locus ?? factsOf(point);
  const rows: TooltipRow[] = [];
  if (facts.rsids.length > 0) rows.push({ label: "rsID", value: facts.rsids.join(", ") });
  rows.push({ label: "Nearest genes", value: facts.genes.length > 0 ? facts.genes.join(", ") : "none" });
  const rawConsequence = locus?.consequence ?? point.consequence;
  if (rawConsequence) {
    const consequence = interaction ? rawConsequence : formatConsequence(rawConsequence);
    if (consequence) rows.push({ label: "Consequence", value: consequence });
  }
  rows.push({ label: interaction ? "Interaction p" : "P-value", value: facts.atFloor ? P_UNDERFLOW : formatExponent(facts.p) });
  if (facts.beta !== null) {
    rows.push({ label: interaction ? "Interaction β" : "Beta", value: facts.se === null ? formatBeta(facts.beta) : `${formatBeta(facts.beta)} (SE: ${formatSe(facts.se)})` });
  }
  if (facts.af !== null) {
    rows.push({ label: interaction ? "Source AF" : "AF", value: formatFreq(facts.af) });
  } else if (facts.maf !== null) {
    rows.push({ label: "MAF", value: formatFreq(facts.maf) });
  }
  if (!interaction && facts.sig !== null) rows.push({ label: "Significant variants in peak", value: facts.sig.toLocaleString("en-US") });
  if (interaction && point.numSamples != null) rows.push({ label: "Samples (N)", value: point.numSamples.toLocaleString("en-US") });
  if (interaction && point.sourceTest) rows.push({ label: "Source test", value: point.sourceTest });
  return rows;
}

/**
 * The hover card for the dot under the pointer. It sits beside the dot, on the
 * side with room, and moves up when the rows would run past the plot's bottom.
 *
 * Its height depends on its rows (a long gene list wraps), so the vertical
 * position is set from the measured height after layout and before paint. `top`
 * is deliberately not in the style prop: React would otherwise write the unclamped
 * value on every render and the effect would be correcting it each time.
 */
export const PlotTooltip = memo(function PlotTooltip({
  hit,
  locus,
  width,
  height,
  interaction,
}: {
  hit: Hit;
  locus: Locus | undefined;
  /** The plot's own size, which the card stays inside. */
  width: number;
  height: number;
  interaction?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const cardWidth = Math.min(TOOLTIP_WIDTH, width - 8);
  const left = Math.max(4, hit.x + 14 + cardWidth > width - 4 ? hit.x - cardWidth - 14 : hit.x + 14);
  const rows = useMemo(() => tooltipRows(hit.point, locus, interaction), [hit.point, locus, interaction]);

  useLayoutEffect(() => {
    const card = ref.current;
    if (!card) return;
    const nextTop = `${Math.max(4, Math.min(height - card.offsetHeight - 4, hit.y - 10))}px`;
    if (card.style.top !== nextTop) card.style.top = nextTop;
  }, [height, hit.y, hit.point, locus, cardWidth, interaction]);

  return (
    <div
      ref={ref}
      className="mp-card pointer-events-none absolute z-[5] min-w-0 break-words rounded-md bg-[#34303c] px-3 py-2.5 text-xs leading-[1.45] text-white shadow-[0_8px_24px_rgba(20,16,40,.3)]"
      style={{ left, width: cardWidth }}
    >
      <div className="min-w-0 break-all font-mono font-semibold">{locusLabel(hit.point)}</div>
      <div className="mt-1 min-w-0">
        {rows.map((row) => (
          <div key={row.label} className="min-w-0 break-words">
            <span className="text-white/75">{row.label}:</span> <span className="break-all font-semibold">{row.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
});
