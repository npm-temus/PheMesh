"use client";

import { memo, type ReactNode } from "react";
import { ChevronLeftIcon, ChevronRightIcon, CrosshairIcon } from "lucide-react";
import { GENOME_WIDE_P_VALUE } from "@/features/visualizations-next/phenotype/manhattan/contracts";
import type {
  QqModel,
  QqSeriesModel,
  QqTableRow,
} from "@/features/visualizations-next/phenotype/qq/contracts";
import { formatQqPValue, isQqPValueAtFloor } from "@/features/visualizations-next/phenotype/qq/qq-chrome";
import { MATERIAL_EXCESS_Q, displayExcess, excessPhrase, formatSignedQ, samplingGapAt } from "@/features/visualizations-next/phenotype/qq/qq-series";
import { cn, focusRing } from "@/lib/utils";

function bandVerdict(row: QqTableRow): string {
  if (displayExcess(row.bandExcess) === 0) return "Inside its own interval";
  return `${excessPhrase(row.bandExcess)} its own interval`;
}

function bandBadge(row: QqTableRow): { text: string; className: string } {
  if (displayExcess(row.bandExcess) === 0) {
    return { text: "Inside 95% interval", className: "bg-[#f4f5f8] text-[#4b5563]" };
  }
  if (row.bandExcess >= MATERIAL_EXCESS_Q) {
    return { text: `${formatSignedQ(row.bandExcess, 4)} over band`, className: "bg-[#584199]/[.08] text-[#3f2c75]" };
  }
  if (row.bandExcess <= -MATERIAL_EXCESS_Q) {
    return { text: `${formatSignedQ(row.bandExcess, 4)} under band`, className: "bg-[#fef3c7] text-[#92400e]" };
  }
  return {
    text: `${excessPhrase(row.bandExcess)} band`,
    className: "bg-[#f4f5f8] text-[#4b5563]",
  };
}

/**
 * Sticky right-hand rank inspector styled to match `Inspector` on the Manhattan
 * tab: `#faf9fd` header tint, 2-column bordered stat tiles, brand purple CTA,
 * and Previous/Next stepper footer.
 */
export const QqRankInspector = memo(function QqRankInspector({
  row,
  series,
  model,
  position,
  total,
  onStep,
  onCentrePlot,
  onLocateInTable,
}: {
  row: QqTableRow;
  series: QqSeriesModel;
  model: QqModel;
  /** 0-based index of `row` in the current filtered/sorted table rows, or -1 if filtered out. */
  position: number;
  total: number;
  onStep: (delta: -1 | 1) => void;
  onCentrePlot: () => void;
  onLocateInTable: () => void;
}) {
  const genomeWide = row.pval <= GENOME_WIDE_P_VALUE;
  const atFloor = isQqPValueAtFloor(row);
  const gap = samplingGapAt(series.sortedRanks, row.rank);
  const badge = bandBadge(row);
  const canPrev = position > 0;
  const canNext = position >= 0 && position < total - 1;
  const rankDetail = gap
    ? `rank ${row.rank.toLocaleString("en-US")} of ${series.count.toLocaleString("en-US")} · next sampled rank ${gap.high.toLocaleString("en-US")} · ${gap.missing.toLocaleString("en-US")} ranks between them are not drawn`
    : `rank ${row.rank.toLocaleString("en-US")} of ${series.count.toLocaleString("en-US")} · the deepest sampled rank in this series`;
  const lambdaDetail = series.kind === "all-maf"
    ? model.lambda.summary
    : (
      <>
        λ<sub>GC</sub> is computed on all autosomal records and is not defined per AF band.
      </>
    );

  return (
    <aside
      aria-label="Selected evidence"
      className="min-w-0 rounded-[6px] border border-[#e2e4e8] bg-white min-[1100px]:sticky min-[1100px]:top-20 min-[1100px]:max-h-[calc(100vh-96px)] min-[1100px]:overflow-y-auto min-[1100px]:self-start"
    >
      <div className="rounded-t-[5px] border-b border-[#e2e4e8] bg-[#faf9fd] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="m-0 text-[10px] font-bold uppercase tracking-[0.12em] text-[#74628f]">
            Selected rank
          </h2>
          <span className="inline-flex min-w-0 items-center gap-1.5 text-[11.5px] font-medium text-[#4b5563]">
            <span
              aria-hidden="true"
              className="size-2 shrink-0 rounded-full"
              style={{ backgroundColor: series.color }}
            />
            <span className="truncate">{row.seriesLabel}</span>
          </span>
        </div>

        <h3 className="mt-2 break-words font-mono text-[19px] font-bold leading-[1.25] tabular-nums text-foreground">
          rank {row.rank.toLocaleString("en-US")}
        </h3>

        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {genomeWide ? (
            <span className="inline-flex items-center rounded bg-[#fee2e2] px-2 py-[3px] text-xs font-semibold text-[#b91c1c]">
              Genome-wide significant
            </span>
          ) : null}
          <span className={cn("inline-flex items-center rounded px-2 py-[3px] font-mono text-xs font-semibold tabular-nums", badge.className)}>
            {badge.text}
          </span>
        </div>
      </div>

      <div className="p-4">
        <dl className="m-0 grid grid-cols-2 gap-2.5">
          <Stat label="P-value">
            <span className={cn(genomeWide && "text-sig")}>
              {formatQqPValue(row, 3)}
            </span>
          </Stat>
          <Stat label="Deviation (Obs − Exp)">
            {formatSignedQ(row.observedQ - row.expectedQ, 4)}
          </Stat>
          <Stat label="Expected −log₁₀(p)" small>
            {row.expectedQ.toFixed(4)}
          </Stat>
          <Stat label="Observed −log₁₀(p)" small>
            {row.observedQ.toFixed(4)}
          </Stat>
          <Stat label="Its own 95% interval" smaller>
            {row.lowerQ.toFixed(4)}-{row.upperQ.toFixed(4)}
          </Stat>
          <Stat label="Against its own interval" smaller mono={false}>
            <span className="font-mono tabular-nums">{bandVerdict(row)}</span>
          </Stat>
        </dl>

        <button
          type="button"
          onClick={onCentrePlot}
          className={cn(
            "mt-3.5 flex min-h-11 w-full items-center justify-between gap-2 rounded-[6px] border border-[#584199] bg-[#584199] px-3 text-[13px] font-semibold text-white hover:border-[#4a3783] hover:bg-[#4a3783] sm:min-h-[38px]",
            focusRing,
          )}
        >
          Center plot on this rank
          <CrosshairIcon className="size-3.5 text-white" aria-hidden="true" />
        </button>

        <dl className="mt-3.5 space-y-2.5 border-t border-[#eceef2] pt-3.5 text-xs">
          <div>
            <dt className="font-medium text-muted-foreground">Rank in this series</dt>
            <dd className="m-0 mt-0.5 break-words font-mono text-[11.5px] leading-5 tabular-nums text-foreground">
              {rankDetail}
            </dd>
          </div>
          <div>
            <dt className="font-medium text-muted-foreground">Genomic control</dt>
            <dd className="m-0 mt-0.5 break-words leading-5 text-foreground">
              {lambdaDetail}
            </dd>
          </div>
          <div>
            <dt className="font-medium text-muted-foreground">Association record</dt>
            <dd className="m-0 mt-0.5 select-text break-all font-mono text-[11.5px] leading-5 text-foreground">
              {row.associationId ?? "Not supplied"}
            </dd>
          </div>
        </dl>

        <div className="mt-3 space-y-1.5 border-t border-[#eceef2] pt-3 text-[11px] leading-[1.5] text-muted-foreground">
          {atFloor ? (
            <p className="m-0">P-value is at or below the representable floor.</p>
          ) : null}
          <p className="m-0">
            The 95% interval is pointwise for {series.count.toLocaleString("en-US")} records; the {MATERIAL_EXCESS_Q.toFixed(2)} departure threshold is a display threshold (twice as extreme in p) and not a test.
          </p>
          {series.kind === "all-maf" ? (
            <p className="m-0">{model.lambda.qualification}</p>
          ) : null}
          <p className="m-0">
            Association IDs are opaque release identifiers without a variant-page route in this release.
          </p>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 rounded-b-[5px] border-t border-[#e2e4e8] bg-[#f8fafc] px-3 py-2.5">
        <StepButton label="Previous sampled rank" disabled={!canPrev} onClick={() => onStep(-1)}>
          <ChevronLeftIcon className="size-4" aria-hidden="true" />
        </StepButton>
        <div className="min-w-0 text-center">
          <div className="font-mono text-xs tabular-nums text-[#4b5563]">
            {position >= 0
              ? `${(position + 1).toLocaleString("en-US")} of ${total.toLocaleString("en-US")}`
              : "Filtered out of table"}
          </div>
          {position >= 0 ? (
            <button
              type="button"
              onClick={onLocateInTable}
              className={cn(
                "inline-flex min-h-11 items-center px-1.5 text-xs font-semibold text-[#2d5da1] hover:text-[#584199] hover:underline sm:min-h-8",
                focusRing,
              )}
            >
              Locate in table
            </button>
          ) : null}
        </div>
        <StepButton label="Next sampled rank" disabled={!canNext} onClick={() => onStep(1)}>
          <ChevronRightIcon className="size-4" aria-hidden="true" />
        </StepButton>
      </div>
    </aside>
  );
});

function Stat({
  label,
  small = false,
  smaller = false,
  mono = true,
  children,
}: {
  label: string;
  small?: boolean;
  smaller?: boolean;
  mono?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0 rounded-[6px] border border-[#e2e4e8] px-3 py-2.5">
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "m-0 mt-1.5 break-words font-semibold",
          mono ? "font-mono tabular-nums" : "leading-snug",
          smaller ? "text-[12.5px]" : small ? "text-[15px]" : "text-lg",
        )}
      >
        {children}
      </dd>
    </div>
  );
}

function StepButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "inline-flex min-h-11 min-w-11 items-center justify-center rounded-[6px] border border-[#e2e4e8] bg-white sm:min-h-[38px] sm:min-w-[38px]",
        "hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-white",
        focusRing,
      )}
    >
      {children}
    </button>
  );
}
