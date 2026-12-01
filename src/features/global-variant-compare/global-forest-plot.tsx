"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, Check, ChevronDown, RefreshCw, ShieldAlert } from "lucide-react";
import { memo, useCallback, useEffect, useId, useRef, useState, type MouseEvent } from "react";
import {
  formatBeta,
  formatCaseControl,
  formatCount,
  formatFreq,
  formatOddsRatio,
  formatOddsRatioValue,
  formatPShort,
  formatSe,
  NO_VALUE,
} from "@/features/variant-page/format";
import { DATASET_ANCESTRY_GROUPS } from "@/lib/datasets";
import { effectScaleLabel } from "@/lib/genomics/allele-alignment";
import type { CohortAssociationCandidate } from "./contracts";
import {
  ANCESTRY_COLOR,
  cohortAncestryText,
  type AlignedForestRow,
  type ComparePlotMetric,
  type GlobalForestScale,
  type ScaleAxisPartition,
} from "./model";
import styles from "./global-variant-compare.module.css";

const TRACK_W = 220;
const TRACK_H = 26;
const TRACK_PAD = 10;

function trackX(fraction: number): number {
  return TRACK_PAD + Math.max(0, Math.min(1, fraction)) * (TRACK_W - 2 * TRACK_PAD);
}

interface HoveredTrackState {
  readonly row: AlignedForestRow;
  readonly x: number;
  readonly y: number;
  readonly above: boolean;
}

function AlignmentBadge({ row }: { row: AlignedForestRow }) {
  const { status, palindromic, palindromicNearHalf, reason } = row.aligned.classification;
  if (status === "aligned") {
    return (
      <span
        className={`${styles.statusBadge} ${palindromic ? styles.badgeCaution : styles.badgeAligned}`}
        title={reason}
      >
        {palindromic ? <AlertTriangle size={11} aria-hidden="true" /> : <Check size={11} aria-hidden="true" />}
        {palindromicNearHalf ? "Palindromic · AF≈0.5" : palindromic ? "Palindromic" : "Aligned"}
      </span>
    );
  }
  if (status === "flipped") {
    return (
      <span
        className={`${styles.statusBadge} ${palindromicNearHalf ? styles.badgeCaution : styles.badgeFlipped}`}
        title={reason}
      >
        <RefreshCw size={11} aria-hidden="true" />
        {palindromicNearHalf ? "Flipped · AF≈0.5" : "Flipped β & AF"}
      </span>
    );
  }
  if (status === "strand_flipped" || status === "strand_and_allele_flipped") {
    return (
      <span className={`${styles.statusBadge} ${styles.badgeFlipped}`} title={reason}>
        <RefreshCw size={11} aria-hidden="true" />
        {status === "strand_flipped" ? "Strand match" : "Strand + Flip"}
      </span>
    );
  }
  if (status === "palindromic_strand_flip_suspected") {
    return (
      <span className={`${styles.statusBadge} ${styles.badgeError}`} title={reason}>
        <ShieldAlert size={11} aria-hidden="true" />
        STRAND_FLIP_SUSPECTED
      </span>
    );
  }
  if (status === "palindromic_ambiguous") {
    return (
      <span className={`${styles.statusBadge} ${styles.badgeCaution}`} title={reason}>
        <ShieldAlert size={11} aria-hidden="true" />
        Palindromic · excl.
      </span>
    );
  }
  return (
    <span className={`${styles.statusBadge} ${styles.badgeError}`} title={reason}>
      <ShieldAlert size={11} aria-hidden="true" />
      Mismatch · excl.
    </span>
  );
}

function compactExclusionLabel(row: AlignedForestRow, metric: ComparePlotMetric): string {
  const status = row.aligned.classification.status;
  if (status === "palindromic_strand_flip_suspected") return "STRAND_FLIP_SUSPECTED";
  if (status === "palindromic_ambiguous") return "Palindromic · excl.";
  if (status === "incompatible") return "Allele mismatch";
  if (metric === "or" && row.association.effectScale !== "log_odds") {
    return "Unconfirmed scale";
  }
  if (
    metric === "beta" &&
    (row.association.effectScale === "binary_unconfirmed" ||
      row.association.effectScale === "unspecified")
  ) {
    return "Table only · scale unconfirmed";
  }
  return "No β supplied";
}

function formatBetaCiSummary(row: AlignedForestRow): string {
  if (row.aligned.alignedBeta === null) return NO_VALUE;
  const b = formatBeta(row.aligned.alignedBeta);
  if (!row.aligned.ci95) return b;
  return `${b} (${formatBeta(row.aligned.ci95[0])} to ${formatBeta(row.aligned.ci95[1])})`;
}

function formatOrCiSummary(row: AlignedForestRow): string | null {
  if (row.aligned.alignedOr === null) return null;
  const orText = formatOddsRatio(row.aligned.alignedBeta);
  if (!orText) return null;
  if (!row.aligned.alignedOrCi95) return orText;
  return `${orText} (${formatOddsRatioValue(row.aligned.alignedOrCi95[0]) ?? NO_VALUE}-${formatOddsRatioValue(row.aligned.alignedOrCi95[1]) ?? NO_VALUE})`;
}

function buildTrackAriaLabel(
  row: AlignedForestRow,
  metric: ComparePlotMetric,
  clipped: boolean,
): string {
  if (row.plotPoint === null) {
    return `${row.cohort.shortName}: ${row.plotExclusionReason ?? "not plotted"}`;
  }
  const pText = formatPShort(row.association.pval, row.association.atFloor);
  const clipNote = clipped ? " (extends beyond winsorized axis)" : "";
  if (metric === "or") {
    const orSummary = formatOrCiSummary(row) ?? NO_VALUE;
    return `${row.cohort.shortName} ${row.association.label}: OR ${orSummary}, p = ${pText}${clipNote}`;
  }
  return `${row.cohort.shortName} ${row.association.label}: aligned β ${formatBetaCiSummary(row)}, p = ${pText}${clipNote}`;
}

function ForestRowGraphic({
  row,
  scale,
  metric,
  color,
  isHovered,
  tooltipId,
  onHover,
  onLeave,
  onDismiss,
}: {
  row: AlignedForestRow;
  scale: GlobalForestScale;
  metric: ComparePlotMetric;
  color: string;
  isHovered: boolean;
  tooltipId: string;
  onHover: (row: AlignedForestRow, el: HTMLElement) => void;
  onLeave: (relatedTarget: EventTarget | null) => void;
  onDismiss: () => void;
}) {
  const nullX = trackX(scale.nullFraction);
  const startX = trackX(0);
  const endX = trackX(1);
  const cy = TRACK_H / 2;

  if (row.plotPoint === null) {
    const label =
      row.aligned.classification.status === "palindromic_strand_flip_suspected"
        ? "Excluded (strand)"
        : metric === "or" && row.association.effectScale !== "log_odds"
          ? "OR n/a"
          : metric === "beta" &&
              row.aligned.classification.sign !== null &&
              (row.association.effectScale === "binary_unconfirmed" ||
                row.association.effectScale === "unspecified")
            ? "Table only"
            : "Not plotted";
    return (
      <div
        className="text-center text-[11px] font-medium text-muted-foreground"
        title={row.plotExclusionReason ?? "Not plotted"}
      >
        {label}
      </div>
    );
  }

  const pointFraction = scale.fractionOf(row.plotPoint);
  const px = trackX(pointFraction);
  const ci = row.plotCi;
  const leftFraction = ci ? scale.fractionOf(ci[0]) : pointFraction;
  const rightFraction = ci ? scale.fractionOf(ci[1]) : pointFraction;
  const clippedLeft = leftFraction <= 1e-6;
  const clippedRight = rightFraction >= 1 - 1e-6;
  const pointClippedLeft = pointFraction <= 1e-6;
  const pointClippedRight = pointFraction >= 1 - 1e-6;
  const r = row.genomeWideSignificant ? 5 : 4;
  const label = buildTrackAriaLabel(row, metric, clippedLeft || clippedRight);

  const ciX1 = trackX(leftFraction);
  const ciX2 = trackX(rightFraction);

  return (
    <div
      className={styles.forestTrackInteractive}
      tabIndex={0}
      role="img"
      aria-label={label}
      aria-describedby={isHovered ? tooltipId : undefined}
      onMouseEnter={(e) => onHover(row, e.currentTarget)}
      onMouseLeave={(e) => onLeave(e.relatedTarget)}
      onFocus={(e) => onHover(row, e.currentTarget)}
      onBlur={(e) => onLeave(e.relatedTarget)}
      onKeyDown={(e) => {
        if (e.key === "Escape") onDismiss();
      }}
    >
      <svg
        viewBox={`0 0 ${TRACK_W} ${TRACK_H}`}
        aria-hidden="true"
        className="block h-auto w-full"
      >
        <title>{label}</title>
        <line x1={startX} x2={endX} y1={cy} y2={cy} stroke="#eceaf2" strokeWidth={1.5} />
        <line
          x1={nullX}
          x2={nullX}
          y1={1}
          y2={TRACK_H - 1}
          stroke="#9ca3af"
          strokeWidth={1.2}
          strokeDasharray="3 3"
        />
        {ci ? (
          <g stroke={color} strokeWidth={2} fill="none" strokeLinecap="round" strokeLinejoin="round">
            <line x1={ciX1} x2={ciX2} y1={cy} y2={cy} />
            {clippedLeft ? (
              <polyline points={`${ciX1 + 5},${cy - 4} ${ciX1},${cy} ${ciX1 + 5},${cy + 4}`} strokeWidth={1.7} />
            ) : (
              <line x1={ciX1} x2={ciX1} y1={cy - 4.5} y2={cy + 4.5} strokeWidth={1.6} />
            )}
            {clippedRight ? (
              <polyline points={`${ciX2 - 5},${cy - 4} ${ciX2},${cy} ${ciX2 - 5},${cy + 4}`} strokeWidth={1.7} />
            ) : (
              <line x1={ciX2} x2={ciX2} y1={cy - 4.5} y2={cy + 4.5} strokeWidth={1.6} />
            )}
          </g>
        ) : null}
        {pointClippedLeft ? (
          <polygon
            points={`${startX - 1},${cy} ${startX + 7},${cy - 4.5} ${startX + 7},${cy + 4.5}`}
            fill={color}
            stroke="#ffffff"
            strokeWidth={1.2}
          />
        ) : pointClippedRight ? (
          <polygon
            points={`${endX + 1},${cy} ${endX - 7},${cy - 4.5} ${endX - 7},${cy + 4.5}`}
            fill={color}
            stroke="#ffffff"
            strokeWidth={1.2}
          />
        ) : (
          <circle cx={px} cy={cy} r={r} fill={color} stroke="#ffffff" strokeWidth={1.5} />
        )}
      </svg>
    </div>
  );
}

function formatResolutionBadge(row: AlignedForestRow): { label: string; title?: string; lifted?: boolean } | null {
  switch (row.cohort.resolutionMethod) {
    case "lifted_coordinate": {
      const lift = row.cohort.liftover;
      return {
        label: lift ? `Lifted ${lift.fromBuild}→${lift.toBuild}` : "Lifted",
        title: lift
          ? `Coordinate lifted from ${lift.sourceVariantId} (${lift.fromBuild}) to ${lift.liftedVariantId} (${lift.toBuild}) via reciprocal UCSC chain ${lift.chain} (strand ${lift.strand}).`
          : "Coordinate lifted over via reciprocal UCSC chain.",
        lifted: true,
      };
    }
    case "bridged_via_rsid":
      return {
        label: row.cohort.bridgedRsid ? `Bridged via ${row.cohort.bridgedRsid}` : "Bridged via rsID",
      };
    case "same_build_fallback":
      return { label: "Same-build coord lookup" };
    case "swapped_alleles":
      return { label: "Matched swapped REF/ALT" };
    default:
      return null;
  }
}

function formatOptionLabel(opt: CohortAssociationCandidate, multiStratum: boolean): string {
  const stratumPart = multiStratum ? ` [${opt.stratumLabel}]` : "";
  return `${opt.label}${stratumPart} (p=${formatPShort(opt.pval, opt.atFloor)})`;
}

function buildPickerGroups(
  row: AlignedForestRow,
  traitFilter: string,
): {
  readonly primaryOptions: readonly CohortAssociationCandidate[];
  readonly secondaryOptions: readonly CohortAssociationCandidate[];
  readonly totalOptions: number;
} {
  const trimmedFilter = traitFilter.trim();
  const seen = new Set<string>();
  const primaryOptions: CohortAssociationCandidate[] = [];

  const pushUnique = (target: CohortAssociationCandidate[], opt: CohortAssociationCandidate) => {
    if (seen.has(opt.key)) return;
    seen.add(opt.key);
    target.push(opt);
  };

  if (trimmedFilter) {
    const matchedSlice = row.matchingAssociations.slice(0, 60);
    const activeInMatched = matchedSlice.some((opt) => opt.key === row.association.key);
    if (!activeInMatched) {
      pushUnique(primaryOptions, row.association);
    }
    for (const opt of matchedSlice) {
      pushUnique(primaryOptions, opt);
    }

    const secondaryOptions: CohortAssociationCandidate[] = [];
    for (const opt of row.cohort.associations) {
      if (secondaryOptions.length >= 40) break;
      pushUnique(secondaryOptions, opt);
    }
    return {
      primaryOptions,
      secondaryOptions,
      totalOptions: primaryOptions.length + secondaryOptions.length,
    };
  }

  const ranked = row.matchingAssociations.length > 0
    ? row.matchingAssociations.slice(0, 100)
    : row.cohort.associations.slice(0, 100);
  const hasActive = ranked.some((opt) => opt.key === row.association.key);
  if (!hasActive) {
    pushUnique(primaryOptions, row.association);
  }
  for (const opt of ranked) {
    pushUnique(primaryOptions, opt);
  }
  return {
    primaryOptions,
    secondaryOptions: [],
    totalOptions: primaryOptions.length,
  };
}

function isInteractiveRowTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest("a, button, select, input, textarea, label, [role='button'], [role='link']") !== null;
}

function hasTextSelection(): boolean {
  if (typeof window === "undefined") return false;
  return (window.getSelection()?.toString().trim().length ?? 0) > 0;
}

interface ForestTableRowProps {
  readonly row: AlignedForestRow;
  readonly scale: GlobalForestScale;
  readonly metric: ComparePlotMetric;
  readonly trimmedTrait: string;
  readonly isHovered: boolean;
  readonly tooltipId: string;
  readonly onHover: (row: AlignedForestRow, el: HTMLElement) => void;
  readonly onLeave: (relatedTarget: EventTarget | null) => void;
  readonly onDismiss: () => void;
  readonly onPickPhenotype: (datasetId: string, associationKey: string) => void;
  readonly onOpenPhenotype: (href: string) => void;
}

/**
 * One cohort's row of the table. Memoized: a track hover, focus or dismissal changes only which row is
 * hovered, so the other rows (each with up to 100 phenotype options) are not rebuilt, and neither are they
 * when the workspace re-renders for something the table does not show.
 */
const ForestTableRow = memo(function ForestTableRow({
  row,
  scale,
  metric,
  trimmedTrait,
  isHovered,
  tooltipId,
  onHover,
  onLeave,
  onDismiss,
  onPickPhenotype,
  onOpenPhenotype,
}: ForestTableRowProps) {
  const color = ANCESTRY_COLOR[row.cohort.ancestryGroup] ?? "#584199";
  const variantHref = row.cohort.variant?.variantHref ?? row.cohort.homeHref;
  const resolutionTag = formatResolutionBadge(row);
  const caseControl = formatCaseControl(row.association.cases, row.association.controls);
  const nDisplay =
    caseControl ??
    (row.association.samples !== null ? formatCount(row.association.samples) : NO_VALUE);
  const picker = buildPickerGroups(row, trimmedTrait);
  const hasPicker = picker.totalOptions > 1 && !row.expandedStratum;
  const multiStratum = row.cohort.strata.length > 1;
  const isCodeOnlyLabel =
    row.association.label.trim().toLowerCase() ===
    row.association.phenocode.trim().toLowerCase();
  const phenoLinkTitle = `Open ${row.association.label} in ${row.cohort.shortName}`;

  const handleRowClick = (e: MouseEvent<HTMLTableRowElement>) => {
    if (e.defaultPrevented || e.button !== 0) return;
    if (isInteractiveRowTarget(e.target) || hasTextSelection()) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey) {
      window.open(row.association.phenoHref, "_blank", "noopener,noreferrer");
      return;
    }
    onOpenPhenotype(row.association.phenoHref);
  };

  const handleRowAuxClick = (e: MouseEvent<HTMLTableRowElement>) => {
    if (e.defaultPrevented || e.button !== 1) return;
    if (isInteractiveRowTarget(e.target)) return;
    window.open(row.association.phenoHref, "_blank", "noopener,noreferrer");
  };

  const effectDisplay =
    metric === "or"
      ? row.plotPoint === null
        ? NO_VALUE
        : (formatOrCiSummary(row) ?? NO_VALUE)
      : row.aligned.alignedBeta !== null
        ? formatBeta(row.aligned.alignedBeta)
        : NO_VALUE;

  return (
    <tr
      data-cohort-row={row.cohort.datasetId}
      className={styles.cohortRow}
      onClick={handleRowClick}
      onAuxClick={handleRowAuxClick}
    >
      <td className={styles.cohortCell}>
        <div className={styles.cohortTop}>
          <span
            aria-hidden="true"
            className={styles.ancestryDot}
            style={{ backgroundColor: color }}
          />
          <Link
            href={variantHref}
            prefetch={false}
            className={styles.cohortLink}
          >
            {row.cohort.shortName}
          </Link>
        </div>
        <div className={styles.cohortMeta}>
          <span className={row.cohort.genomeBuild === "GRCh37" ? styles.buildTag37 : styles.buildTag38}>
            {row.cohort.genomeBuild ?? "Unknown"}
          </span>
          <span>{cohortAncestryText(row.cohort.ancestryGroup)}</span>
          {row.cohort.variant ? (
            <span className="font-mono text-[10.5px]">
              {row.cohort.variant.ref}→{row.cohort.variant.alt}
            </span>
          ) : null}
          {row.expandedStratum || multiStratum ? (
            <span className={styles.stratumPill} title={row.association.stratumLabel}>
              {row.association.stratumLabel}
            </span>
          ) : null}
          {resolutionTag ? (
            <span
              className={
                resolutionTag.lifted
                  ? styles.liftedBadge
                  : "rounded border border-[#dcd7ec] bg-white px-1 text-[10px] text-[#584199]"
              }
              title={resolutionTag.title}
            >
              {resolutionTag.label}
            </span>
          ) : null}
        </div>
      </td>

      <td className={styles.phenoCell}>
        <div className={styles.phenoPickerRow}>
          {hasPicker ? (
            <span className={styles.phenoSelectWrap}>
              <span aria-hidden="true" className={styles.phenoSelectDisplay}>
                <span className={styles.phenoSelectText}>
                  {formatOptionLabel(row.association, multiStratum)}
                </span>
                <span className={styles.phenoSelectArrow}>
                  <ChevronDown size={14} strokeWidth={2.25} />
                </span>
              </span>
              <select
                aria-label={`Select phenotype for ${row.cohort.shortName}`}
                value={row.association.key}
                title={formatOptionLabel(row.association, multiStratum)}
                onChange={(e) => onPickPhenotype(row.cohort.datasetId, e.target.value)}
                className={styles.phenoSelect}
              >
                {trimmedTrait && picker.secondaryOptions.length > 0 ? (
                  <>
                    <optgroup label={`Matching “${trimmedTrait}” (${picker.primaryOptions.length})`}>
                      {picker.primaryOptions.map((opt) => (
                        <option key={opt.key} value={opt.key}>
                          {formatOptionLabel(opt, multiStratum)}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label={`Other top traits in ${row.cohort.shortName}`}>
                      {picker.secondaryOptions.map((opt) => (
                        <option key={opt.key} value={opt.key}>
                          {formatOptionLabel(opt, multiStratum)}
                        </option>
                      ))}
                    </optgroup>
                  </>
                ) : (
                  picker.primaryOptions.map((opt) => (
                    <option key={opt.key} value={opt.key}>
                      {formatOptionLabel(opt, multiStratum)}
                    </option>
                  ))
                )}
              </select>
            </span>
          ) : (
            <Link
              href={row.association.phenoHref}
              prefetch={false}
              className={styles.phenoTitleLink}
              title={phenoLinkTitle}
            >
              {row.association.label}
            </Link>
          )}
        </div>
        <div className={styles.phenoMeta}>
          {hasPicker ? (
            <Link
              href={row.association.phenoHref}
              prefetch={false}
              aria-label={phenoLinkTitle}
              title={phenoLinkTitle}
              className={`${styles.phenoMetaLink}${isCodeOnlyLabel ? "" : " font-mono"}`}
            >
              {isCodeOnlyLabel
                ? (row.association.category?.trim() || "Source phenocode")
                : row.association.phenocode}
            </Link>
          ) : isCodeOnlyLabel ? (
            <span>{row.association.category?.trim() || "Source phenocode"}</span>
          ) : (
            <span className="font-mono">{row.association.phenocode}</span>
          )}
          <span>·</span>
          <span title={row.association.effectScaleReason ?? undefined}>
            {effectScaleLabel(row.association.effectScale)}
          </span>
          {row.externalMetaTrait ? (
            <span
              className={styles.metaBadge}
              title="This phenotype is an external-ancestry or cross-biobank meta-analysis hosted inside this portal; ancestry and participant overlap may differ from the cohort's native GWAS."
            >
              Meta-analysis
            </span>
          ) : null}
          {row.cohort.totalAssociations > 1 ? (
            <span className="text-[10.5px]">({row.cohort.totalAssociations.toLocaleString("en-US")} traits)</span>
          ) : null}
        </div>
      </td>

      <td className={styles.eafCell}>
        <div
          className={styles.eafWrap}
          title={
            row.aligned.alignedAf === null
              ? "Effect-allele frequency not supplied by upstream portal"
              : row.aligned.classification.sign === -1 && row.aligned.rawAf !== null
                ? `Aligned EAF ${formatFreq(row.aligned.alignedAf)} (flipped from source ALT AF ${formatFreq(row.aligned.rawAf)})`
                : `Effect-allele frequency: ${formatFreq(row.aligned.alignedAf)}`
          }
        >
          <div className={styles.eafTrack} aria-hidden="true">
            {row.aligned.alignedAf !== null ? (
              <div
                className={styles.eafBar}
                style={{
                  width: `${Math.max(3, Math.min(100, row.aligned.alignedAf * 100))}%`,
                  backgroundColor: color,
                }}
              />
            ) : null}
          </div>
          <span className={`${styles.monoNum} text-[12px]`}>
            {formatFreq(row.aligned.alignedAf)}
          </span>
        </div>
      </td>

      <td className={styles.forestTrackCell}>
        <ForestRowGraphic
          row={row}
          scale={scale}
          metric={metric}
          color={color}
          isHovered={isHovered}
          tooltipId={tooltipId}
          onHover={onHover}
          onLeave={onLeave}
          onDismiss={onDismiss}
        />
      </td>

      <td>
        <div className={`${styles.monoNum} font-semibold text-foreground`}>
          {effectDisplay}
        </div>
        {metric === "beta" && row.aligned.alignedSe !== null && row.plotPoint !== null ? (
          <div className={`${styles.monoNum} text-[11px] text-muted-foreground`}>
            SE {formatSe(row.aligned.alignedSe)}
          </div>
        ) : row.plotExclusionReason ? (
          <span
            className={styles.exclusionPill}
            title={row.plotExclusionReason}
          >
            {compactExclusionLabel(row, metric)}
          </span>
        ) : null}
      </td>

      <td className="text-right">
        <span
          className={`${styles.monoNum} ${row.genomeWideSignificant ? "font-bold text-[#b91c1c]" : "text-[#4b5563]"}`}
        >
          {formatPShort(row.association.pval, row.association.atFloor)}
        </span>
      </td>

      <td className={`${styles.monoNum} text-right text-[11.5px] text-muted-foreground`}>
        {nDisplay}
      </td>

      <td className={styles.alignmentCell}>
        <AlignmentBadge row={row} />
      </td>
    </tr>
  );
});

export interface GlobalForestPlotProps {
  readonly rows: readonly AlignedForestRow[];
  readonly scale: GlobalForestScale;
  readonly scalePartitions?: readonly ScaleAxisPartition[];
  readonly metric: ComparePlotMetric;
  readonly effectAllele: string | null;
  readonly traitFilter?: string;
  readonly onPickPhenotype: (datasetId: string, associationKey: string) => void;
}

export function GlobalForestPlot({
  rows,
  scale,
  scalePartitions = [],
  metric,
  effectAllele,
  traitFilter = "",
  onPickPhenotype,
}: GlobalForestPlotProps) {
  const router = useRouter();
  const [hovered, setHovered] = useState<HoveredTrackState | null>(null);
  const tooltipId = useId();
  const tooltipRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  const handleOpenPhenotype = useCallback(
    (href: string) => {
      router.push(href);
    },
    [router],
  );

  const handleTrackHover = useCallback((row: AlignedForestRow, el: HTMLElement) => {
    triggerRef.current = el;
    const rect = el.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const clampedX =
      typeof window !== "undefined"
        ? Math.max(170, Math.min(window.innerWidth - 170, centerX))
        : centerX;
    const above = rect.top > 180;
    setHovered({
      row,
      x: clampedX,
      y: above ? rect.top - 8 : rect.bottom + 8,
      above,
    });
  }, []);

  const handleTrackLeave = useCallback((relatedTarget: EventTarget | null) => {
    if (relatedTarget instanceof Node && tooltipRef.current?.contains(relatedTarget)) {
      return;
    }
    setHovered(null);
  }, []);

  const handleTooltipLeave = useCallback((relatedTarget: EventTarget | null) => {
    if (relatedTarget instanceof Node && triggerRef.current?.contains(relatedTarget)) {
      return;
    }
    setHovered(null);
  }, []);

  const dismissTooltip = useCallback(() => {
    setHovered(null);
  }, []);

  useEffect(() => {
    if (!hovered) return;
    const dismiss = () => setHovered(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setHovered(null);
    };
    window.addEventListener("scroll", dismiss, { passive: true, capture: true });
    window.addEventListener("resize", dismiss, { passive: true });
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("scroll", dismiss, { capture: true });
      window.removeEventListener("resize", dismiss);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [hovered]);

  const trimmedTrait = traitFilter.trim();
  const unplottedRows = rows.filter((row) => row.plotPoint === null);
  const usePartitionedBetaAxes =
    metric === "beta" &&
    (scalePartitions.length > 1 || (scalePartitions.length >= 1 && unplottedRows.length > 0));
  const hasClippedOutliers =
    scalePartitions.length > 0
      ? scalePartitions.some((p) => (p.forestScale.clippedOutlierCount ?? 0) > 0)
      : (scale.clippedOutlierCount ?? 0) > 0;

  return (
    <section className={styles.forestCard} aria-labelledby="global-forest-heading">
      <div className={styles.forestHeader}>
        <div>
          <h2 id="global-forest-heading" className={styles.forestTitle}>
            Global Allele-Aligned Forest Plot &amp; EAF Spectrum
          </h2>
          <p className={styles.forestCaption}>
            {effectAllele
              ? `All aligned estimates and frequencies are oriented to effect allele ${effectAllele}. Click any row to open its phenotype page, or hover any point for exact 95% CI details; bold red p-values reach p ≤ 5×10⁻⁸.`
              : "Cohort estimates and effect-allele frequencies partitioned by confirmed regression scale. Click any row to open its phenotype page."}
            {usePartitionedBetaAxes
              ? " Logistic log-odds β and quantitative/SD β are plotted on separate axes; unconfirmed binary scales stay table-only."
              : ""}
            {hasClippedOutliers
              ? " Arrows mark wide outlier intervals extending beyond the winsorized axis."
              : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
          {rows.some((row) => row.cohort.ancestryGroup === "Unverified") ? (
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className={styles.ancestryDot}
                style={{ backgroundColor: ANCESTRY_COLOR.Unverified }}
              />
              Local
            </span>
          ) : null}
          {DATASET_ANCESTRY_GROUPS.map((group) => (
            <span key={group} className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className={styles.ancestryDot}
                style={{ backgroundColor: ANCESTRY_COLOR[group] }}
              />
              {group}
            </span>
          ))}
        </div>
      </div>

      <div
        className={styles.tableWrap}
        role="region"
        aria-label="Scrollable forest plot table"
        tabIndex={0}
      >
        <table className={styles.forestTable} aria-label="Allele-aligned cross-biobank comparison">
          <thead>
            <tr>
              <th scope="col">Biobank &amp; Build</th>
              <th scope="col">Phenotype &amp; Scale</th>
              <th scope="col">Effect AF</th>
              <th scope="col" className="text-center">
                {metric === "or" ? (
                  "Odds Ratio (95% CI)"
                ) : (
                  <>
                    Aligned <span className={styles.preserveCase}>β</span> (95% CI)
                  </>
                )}
              </th>
              <th scope="col">{metric === "or" ? "OR (95% CI)" : "Effect (SE)"}</th>
              <th scope="col" className="text-right">P-value</th>
              <th scope="col" className="text-right">N / Cases·Ctrl</th>
              <th scope="col">Alignment</th>
            </tr>
          </thead>
          {usePartitionedBetaAxes ? (
            <>
              {scalePartitions.map((partition) => (
                <tbody key={partition.scale} data-scale-section={partition.scale}>
                  <tr className={styles.partitionHeaderRow} data-scale-partition={partition.scale}>
                    <td colSpan={8}>
                      <div className={styles.partitionHeaderInner}>
                        <span className={styles.partitionTitle}>{partition.label}</span>
                        <span className={styles.partitionMeta}>
                          {partition.rows.length} {partition.rows.length === 1 ? "row" : "rows"} ·{" "}
                          {partition.positiveCount}+ / {partition.negativeCount}− · Dedicated scale axis
                        </span>
                      </div>
                    </td>
                  </tr>
                  {partition.rows.map((row) => (
                    <ForestTableRow
                      key={row.rowId}
                      row={row}
                      scale={partition.forestScale}
                      metric={metric}
                      trimmedTrait={trimmedTrait}
                      isHovered={hovered?.row.rowId === row.rowId}
                      tooltipId={tooltipId}
                      onHover={handleTrackHover}
                      onLeave={handleTrackLeave}
                      onDismiss={dismissTooltip}
                      onPickPhenotype={onPickPhenotype}
                      onOpenPhenotype={handleOpenPhenotype}
                    />
                  ))}
                  <tr
                    className={styles.axisRow}
                    data-scale-axis={partition.scale}
                    aria-hidden="true"
                  >
                    <td colSpan={3} className="text-right text-[11px] text-muted-foreground">
                      {partition.axisCaption}
                    </td>
                    <td className={styles.forestTrackCell}>
                      <div className={styles.axisWrap}>
                        {partition.forestScale.ticks.map((tick) => (
                          <span
                            key={tick.label}
                            className={styles.axisTick}
                            style={{ left: `${(trackX(tick.fraction) / TRACK_W) * 100}%` }}
                          >
                            {tick.label}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td colSpan={4} />
                  </tr>
                </tbody>
              ))}

              {unplottedRows.length > 0 ? (
                <tbody data-scale-section="unplotted">
                  <tr className={styles.partitionHeaderRow} data-scale-partition="unplotted">
                    <td colSpan={8}>
                      <div className={styles.partitionHeaderInner}>
                        <span className={styles.partitionTitle}>
                          Table-only / excluded from shared β magnitude axes
                        </span>
                        <span className={styles.partitionMeta}>
                          {unplottedRows.length} {unplottedRows.length === 1 ? "row" : "rows"} · Aligned direction and p-values retained where harmonization passes
                        </span>
                      </div>
                    </td>
                  </tr>
                  {unplottedRows.map((row) => (
                    <ForestTableRow
                      key={row.rowId}
                      row={row}
                      scale={scale}
                      metric={metric}
                      trimmedTrait={trimmedTrait}
                      isHovered={hovered?.row.rowId === row.rowId}
                      tooltipId={tooltipId}
                      onHover={handleTrackHover}
                      onLeave={handleTrackLeave}
                      onDismiss={dismissTooltip}
                      onPickPhenotype={onPickPhenotype}
                      onOpenPhenotype={handleOpenPhenotype}
                    />
                  ))}
                </tbody>
              ) : null}
            </>
          ) : (
            <tbody>
              {rows.map((row) => (
                <ForestTableRow
                  key={row.rowId}
                  row={row}
                  scale={scalePartitions[0]?.forestScale ?? scale}
                  metric={metric}
                  trimmedTrait={trimmedTrait}
                  isHovered={hovered?.row.rowId === row.rowId}
                  tooltipId={tooltipId}
                  onHover={handleTrackHover}
                  onLeave={handleTrackLeave}
                  onDismiss={dismissTooltip}
                  onPickPhenotype={onPickPhenotype}
                  onOpenPhenotype={handleOpenPhenotype}
                />
              ))}

              {rows.length > 0 && (metric === "or" || scalePartitions.length > 0) ? (
                <tr
                  className={styles.axisRow}
                  data-scale-axis={scalePartitions[0]?.scale ?? metric}
                  aria-hidden="true"
                >
                  <td colSpan={3} className="text-right text-[11px] text-muted-foreground">
                    {metric === "or"
                      ? "Odds Ratio (log scale, null = 1.0)"
                      : (scalePartitions[0]?.axisCaption ??
                        (hasClippedOutliers
                          ? "Aligned β (null = 0; winsorized scale)"
                          : "Aligned β (null = 0)"))}
                  </td>
                  <td className={styles.forestTrackCell}>
                    <div className={styles.axisWrap}>
                      {(scalePartitions[0]?.forestScale ?? scale).ticks.map((tick) => (
                        <span
                          key={tick.label}
                          className={styles.axisTick}
                          style={{ left: `${(trackX(tick.fraction) / TRACK_W) * 100}%` }}
                        >
                          {tick.label}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td colSpan={4} />
                </tr>
              ) : null}
            </tbody>
          )}
        </table>
      </div>

      {hovered ? (
        <div
          ref={tooltipRef}
          id={tooltipId}
          role="tooltip"
          data-placement={hovered.above ? "above" : "below"}
          className={styles.forestTooltip}
          onMouseLeave={(e) => handleTooltipLeave(e.relatedTarget)}
          style={{
            left: `${hovered.x}px`,
            top: `${hovered.y}px`,
            transform: hovered.above ? "translate(-50%, -100%)" : "translate(-50%, 0)",
          }}
        >
          <div className={styles.tooltipHeader}>
            <span
              className={styles.ancestryDot}
              style={{ backgroundColor: ANCESTRY_COLOR[hovered.row.cohort.ancestryGroup] ?? "#584199" }}
            />
            <span className="font-semibold text-white">{hovered.row.cohort.shortName}</span>
            <span className="text-[10.5px] text-white/70">
              {hovered.row.cohort.genomeBuild ?? "Unknown"}
            </span>
          </div>
          <div className="mt-1 text-[11.5px] leading-snug text-white/90">
            {hovered.row.association.label}
          </div>
          <dl className={styles.tooltipGrid}>
            <dt>Aligned β (95% CI)</dt>
            <dd className={styles.monoNum}>{formatBetaCiSummary(hovered.row)}</dd>
            {formatOrCiSummary(hovered.row) ? (
              <>
                <dt>Odds Ratio (95% CI)</dt>
                <dd className={styles.monoNum}>{formatOrCiSummary(hovered.row)}</dd>
              </>
            ) : null}
            <dt>P-value</dt>
            <dd className={styles.monoNum}>
              {formatPShort(hovered.row.association.pval, hovered.row.association.atFloor)}
            </dd>
            <dt>Effect AF</dt>
            <dd className={styles.monoNum}>{formatFreq(hovered.row.aligned.alignedAf)}</dd>
            <dt>Scale</dt>
            <dd title={hovered.row.association.effectScaleReason ?? undefined}>
              {effectScaleLabel(hovered.row.association.effectScale)}
            </dd>
            {hovered.row.cohort.liftover ? (
              <>
                <dt>Liftover</dt>
                <dd className={styles.monoNum}>
                  {hovered.row.cohort.liftover.fromBuild} → {hovered.row.cohort.liftover.toBuild} ({hovered.row.cohort.liftover.liftedVariantId})
                </dd>
              </>
            ) : null}
          </dl>
          <div className="mt-1.5 border-t border-white/15 pt-1.5 text-[10.5px] leading-snug text-white/75">
            {hovered.row.aligned.classification.reason}
          </div>
        </div>
      ) : null}
    </section>
  );
}
