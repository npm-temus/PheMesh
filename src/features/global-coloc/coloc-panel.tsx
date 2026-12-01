"use client";

import { AlertTriangle, ArrowLeftRight, Check, CheckCircle2, Download, GitMerge, LoaderCircle, ShieldAlert } from "lucide-react";
import { memo, useEffect, useId, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { useExportsEnabled } from "@/components/ExportsEnabledProvider";
import { isCodingGene } from "@/features/regional-page/gene-layout";
import { formatCatalogPValue } from "@/features/regional-page/geometry";
import { createExportDownloadClient } from "@/features/visualizations-next/export/download-client";
import { formatBeta, formatPShort, formatSe, NO_VALUE } from "@/features/variant-page/format";
import { GLOBAL_VARIANT_COLOC_API_PATH } from "@/lib/datasets";
import {
  classifyCrossAncestryTransferability,
  findBestLdProxyFromColoc,
  type TransferabilityClassification,
  type TransferabilityState,
} from "@/lib/genomics/transferability";
import type { AlignedForestRow } from "@/features/global-variant-compare/model";
import {
  buildColocJsonDocument,
  buildColocMirrorSvgMarkup,
  buildColocTsvDocument,
} from "./coloc-export";
import type { ColocApiResponse } from "./contracts";
import {
  COHORT1_ACCENT,
  COHORT2_ACCENT,
  GENE_TRACK_COLOR,
  GENE_TRACK_MUTED,
  JOINT_CS_COLOR,
  LD_BINS,
  LD_NO_DATA_COLOR,
  LD_REFERENCE_COLOR,
  MIRROR_GENE_ROW_HEIGHT,
  SECONDARY_WARN_COLOR,
  buildLocusCompareModel,
  buildMirrorPlotModel,
  diamondPoints,
  summarizeColocForResearcher,
  trianglePoints,
  type LocusCompareMode,
  type LocusCompareModel,
  type MirrorCalloutAnnotation,
  type MirrorPlotModel,
  type MirrorRenderedPoint,
  type MirrorTrackMode,
  type MirrorYScale,
} from "./mirror-plot-geometry";
import styles from "@/features/global-variant-compare/global-variant-compare.module.css";

export interface GlobalColocPanelProps {
  readonly rows: readonly AlignedForestRow[];
}

const WINDOW_KB_OPTIONS = [500, 250, 100] as const;
type WindowKbOption = (typeof WINDOW_KB_OPTIONS)[number];
const CS_COVERAGE_OPTIONS = [0.6, 0.8, 0.9] as const;
type CsCoverageOption = (typeof CS_COVERAGE_OPTIONS)[number];
const MAX_CLIENT_RESULT_CACHE = 24;
const VALID_ALLELE_RE = /^[ACGT]{1,128}$/i;

function defaultPairForRows(rows: readonly AlignedForestRow[]): [string, string] {
  if (rows.length < 2) return [rows[0]?.rowId ?? "", ""];
  const first = rows[0];
  // Prefer a cross-ancestry partner when available so cross-ancestry CS narrowing shines by default.
  const crossAncestry = rows.find(
    (r) => r.rowId !== first.rowId && r.cohort.ancestryGroup !== first.cohort.ancestryGroup,
  );
  return [first.rowId, (crossAncestry ?? rows[1]).rowId];
}

function verdictLabel(response: ColocApiResponse): { text: string; tone: "ok" | "warn" | "error" | "info" } {
  if (response.status === "blocked_overlap" || response.coloc?.verdict === "blocked_overlap") {
    return { text: "OVERLAP_FORBIDDEN (fail-closed)", tone: "error" };
  }
  if (response.status === "ineligible" || response.status === "blocked" || response.status === "error") {
    return { text: response.coloc?.blockCode ?? response.status.toUpperCase(), tone: "error" };
  }
  if (response.status === "coverage_gate_failed") {
    return { text: "COVERAGE_GATE_FAILED (fail-closed)", tone: "error" };
  }
  const v = response.coloc?.verdict;
  if (v === "colocalized_h4") return { text: "Colocalized (PP_H4 ≥ 0.80)", tone: "ok" };
  if (v === "distinct_signals_h3") return { text: "Distinct causal signals (PP_H3 ≥ 0.80)", tone: "warn" };
  if (v === "single_trait_only") return { text: "Single-trait signal (H1/H2)", tone: "info" };
  if (v === "null_or_underpowered") return { text: "Null / underpowered (H0)", tone: "info" };
  return { text: "Ambiguous posterior", tone: "warn" };
}

function formatColocPval(pval: number | null | undefined, mlogp: number | null | undefined): string {
  const hasMlogp = typeof mlogp === "number" && Number.isFinite(mlogp) && mlogp >= 0;
  if (
    hasMlogp &&
    (mlogp >= 299 || pval === null || pval === undefined || pval === 0 || pval <= 1e-299)
  ) {
    return formatCatalogPValue(mlogp);
  }
  if (typeof pval === "number" && Number.isFinite(pval)) {
    return formatPShort(pval, pval === 0);
  }
  return hasMlogp ? formatCatalogPValue(mlogp) : NO_VALUE;
}

function formatPipCompact(pip: number | null | undefined): string {
  if (typeof pip !== "number" || !Number.isFinite(pip)) return NO_VALUE;
  if (pip >= 0.9995) return "1.00";
  if (pip < 0.001 && pip > 0) return "<.001";
  return pip.toFixed(3);
}

function formatLeadDistance(bp: number): string {
  if (bp === 0) return "Same lead SNP";
  if (bp < 1000) return `${bp} bp apart`;
  return `${(bp / 1000).toFixed(bp >= 10_000 ? 0 : 1)} kb apart`;
}

function transferabilityBadgeClass(state: TransferabilityState): string {
  if (state === "direct_replication" || state === "ld_proxy_coloc_rescue") {
    return styles.badgeAligned;
  }
  if (state === "ld_hitchhiking_distinct" || state === "powered_ancestry_heterogeneous") {
    return styles.badgeCaution;
  }
  return styles.badgeFlipped;
}

function MirrorHalfAxis({
  scale,
  plotLeft,
  plotRight,
}: {
  readonly scale: MirrorYScale;
  readonly plotLeft: number;
  readonly plotRight: number;
}) {
  const spineMin = Math.min(scale.baselineY, scale.outerY);
  const spineMax = Math.max(scale.baselineY, scale.outerY);
  const bandTop = scale.breakMidY - scale.breakGap;
  const bandBot = scale.breakMidY + scale.breakGap;

  return (
    <g>
      {scale.active ? (
        <>
          <line x1={plotLeft} y1={spineMin} x2={plotLeft} y2={bandTop} stroke="#9ca3af" strokeWidth={1} />
          <line x1={plotLeft} y1={bandBot} x2={plotLeft} y2={spineMax} stroke="#9ca3af" strokeWidth={1} />
          <rect
            x={plotLeft}
            y={bandTop}
            width={plotRight - plotLeft}
            height={scale.breakGap * 2}
            fill="#f8fafc"
            fillOpacity={0.85}
          />
          <line
            x1={plotLeft}
            y1={bandTop}
            x2={plotRight}
            y2={bandTop}
            stroke="#cbd5e1"
            strokeWidth={0.75}
            strokeDasharray="3 3"
          />
          <line
            x1={plotLeft}
            y1={bandBot}
            x2={plotRight}
            y2={bandBot}
            stroke="#cbd5e1"
            strokeWidth={0.75}
            strokeDasharray="3 3"
          />
          <line x1={plotLeft - 4} y1={bandTop + 2} x2={plotLeft + 4} y2={bandTop - 2} stroke="#64748b" strokeWidth={1.1} />
          <line x1={plotLeft - 4} y1={bandBot + 2} x2={plotLeft + 4} y2={bandBot - 2} stroke="#64748b" strokeWidth={1.1} />
        </>
      ) : (
        <line x1={plotLeft} y1={scale.baselineY} x2={plotLeft} y2={scale.outerY} stroke="#9ca3af" strokeWidth={1} />
      )}

      {scale.ticks.map((tick) => (
        <g key={`ytick-${scale.direction}-${tick.q}`}>
          <line x1={plotLeft} y1={tick.y} x2={plotRight} y2={tick.y} stroke="#eef0f5" strokeWidth={0.85} />
          <line x1={plotLeft - 4} y1={tick.y} x2={plotLeft} y2={tick.y} stroke="#9ca3af" strokeWidth={0.9} />
          <text
            x={plotLeft - 7}
            y={tick.y + 3}
            textAnchor="end"
            fontSize={9.2}
            fontFamily="var(--font-geist-mono, ui-monospace, monospace)"
            fill="#4b5563"
          >
            {tick.label}
          </text>
        </g>
      ))}
    </g>
  );
}

function MirrorPointGlyph({
  pt,
  panelKey,
  trackMode,
}: {
  readonly pt: MirrorRenderedPoint;
  readonly panelKey: "top" | "bot";
  readonly trackMode: MirrorTrackMode;
}) {
  // Fast path for non-annotated background dots: avoid per-point <title> DOM nodes and string
  // formatting (synchronized inspector strip already displays richer hover statistics).
  if (!pt.isLead && !pt.inJointCs && !pt.isSecondarySignal) {
    if (pt.inSingleCs) {
      return (
        <g>
          <circle
            cx={pt.x}
            cy={pt.y}
            r={pt.radius + 1.7}
            fill="none"
            stroke="#1b1826"
            strokeWidth={0.95}
            strokeOpacity={0.78}
          />
          <circle cx={pt.x} cy={pt.y} r={pt.radius} fill={pt.color} fillOpacity={pt.opacity} />
        </g>
      );
    }
    return (
      <circle
        cx={pt.x}
        cy={pt.y}
        r={pt.radius}
        fill={pt.color}
        fillOpacity={pt.opacity}
      />
    );
  }

  const isTop = panelKey === "top";
  const label = pt.point.rsid ?? pt.point.variantId;
  const r2Text = pt.r2 !== null ? pt.r2.toFixed(2) : "NA";
  const pipText = pt.pip !== null ? pt.pip.toFixed(3) : "NA";
  const titleText = `${label} · −log10(p)=${pt.mlogp.toFixed(1)} · single PIP=${pipText} · r²=${r2Text} · P(SNP|H4)=${pt.point.snpPpH4.toFixed(3)}`;

  // In PIP mode, render a crisp vertical purple lollipop from the single-cohort PIP to Joint P(SNP|H4).
  const jointOverlay =
    trackMode === "pip" && pt.jointPipY !== null ? (
      <g>
        <line
          x1={pt.x}
          y1={pt.y}
          x2={pt.x}
          y2={pt.jointPipY}
          stroke={JOINT_CS_COLOR}
          strokeWidth={1.6}
          strokeOpacity={0.75}
        />
        <circle
          cx={pt.x}
          cy={pt.jointPipY}
          r={4.6}
          fill={JOINT_CS_COLOR}
          stroke="#ffffff"
          strokeWidth={1.25}
        >
          <title>{`${label} · Joint P(SNP|H4) = ${pt.point.snpPpH4.toFixed(3)}`}</title>
        </circle>
      </g>
    ) : null;

  if (pt.isLead && pt.inJointCs) {
    return (
      <g>
        {jointOverlay}
        <polygon
          points={diamondPoints(pt.x, pt.y, pt.radius + 1.8)}
          fill="none"
          stroke={JOINT_CS_COLOR}
          strokeWidth={1.1}
          strokeOpacity={0.7}
        />
        <polygon
          points={diamondPoints(pt.x, pt.y, pt.radius)}
          fill={trackMode === "pip" ? pt.color : JOINT_CS_COLOR}
          stroke="#ffffff"
          strokeWidth={1.3}
        >
          <title>{titleText}</title>
        </polygon>
      </g>
    );
  }
  if (pt.isLead) {
    return (
      <polygon
        points={diamondPoints(pt.x, pt.y, pt.radius)}
        fill={LD_REFERENCE_COLOR}
        stroke="#ffffff"
        strokeWidth={1.25}
      >
        <title>{titleText}</title>
      </polygon>
    );
  }
  if (pt.inJointCs) {
    return (
      <g>
        {jointOverlay}
        <circle
          cx={pt.x}
          cy={pt.y}
          r={trackMode === "pip" ? 3.5 : pt.radius}
          fill={trackMode === "pip" ? pt.color : JOINT_CS_COLOR}
          stroke={trackMode === "pip" ? JOINT_CS_COLOR : "#ffffff"}
          strokeWidth={1.25}
        >
          <title>{titleText}</title>
        </circle>
      </g>
    );
  }
  return (
    <polygon
      points={trianglePoints(pt.x, pt.y, pt.radius, isTop)}
      fill={SECONDARY_WARN_COLOR}
      stroke="#ffffff"
      strokeWidth={1.15}
    >
      <title>{`${titleText} · Independent secondary signal`}</title>
    </polygon>
  );
}

function MirrorCalloutLabel({ ann }: { readonly ann: MirrorCalloutAnnotation }) {
  const color =
    ann.tone === "cs" ? JOINT_CS_COLOR : ann.tone === "lead" ? LD_REFERENCE_COLOR : "#92400e";
  const text = ann.sublabel ? `${ann.label} (${ann.sublabel})` : ann.label;
  return (
    <g pointerEvents="none">
      <line
        x1={ann.x}
        y1={ann.y}
        x2={ann.labelX}
        y2={ann.labelY - 3}
        stroke={color}
        strokeWidth={0.75}
        strokeOpacity={0.6}
      />
      <text
        x={ann.labelX}
        y={ann.labelY}
        textAnchor={ann.anchor}
        fontSize={8.8}
        fontWeight={600}
        fontFamily="var(--font-geist-mono, ui-monospace, monospace)"
        fill={color}
      >
        {text}
      </text>
    </g>
  );
}

const MirrorStaticLayer = memo(function MirrorStaticLayer({
  mirror,
  trackMode,
  clipId,
  chrom,
  targetBuild,
}: {
  readonly mirror: MirrorPlotModel;
  readonly trackMode: MirrorTrackMode;
  readonly clipId: string;
  readonly chrom: string;
  readonly targetBuild: string;
}) {
  const { topBgPoints, topFgPoints, bottomBgPoints, bottomFgPoints } = useMemo(() => {
    const topBg: MirrorRenderedPoint[] = [];
    const topFg: MirrorRenderedPoint[] = [];
    for (const pt of mirror.topPoints) {
      if (pt.zRank < 20) topBg.push(pt);
      else topFg.push(pt);
    }
    const botBg: MirrorRenderedPoint[] = [];
    const botFg: MirrorRenderedPoint[] = [];
    for (const pt of mirror.bottomPoints) {
      if (pt.zRank < 20) botBg.push(pt);
      else botFg.push(pt);
    }
    return { topBgPoints: topBg, topFgPoints: topFg, bottomBgPoints: botBg, bottomFgPoints: botFg };
  }, [mirror.topPoints, mirror.bottomPoints]);

  return (
    <>
      <defs>
        <clipPath id={clipId}>
          <rect
            x={mirror.plotLeft}
            y={mirror.topOuterY - 8}
            width={mirror.plotRight - mirror.plotLeft}
            height={mirror.bottomOuterY - mirror.topOuterY + 16}
          />
        </clipPath>
      </defs>

      <text
        transform={`translate(13 ${mirror.midY}) rotate(-90)`}
        textAnchor="middle"
        fontSize={9.8}
        fontWeight={600}
        fill="#374151"
      >
        {trackMode === "pip" ? "Single-cohort PIP" : "−log₁₀(p)"}
      </text>

      <MirrorHalfAxis scale={mirror.topScale} plotLeft={mirror.plotLeft} plotRight={mirror.plotRight} />
      <MirrorHalfAxis scale={mirror.bottomScale} plotLeft={mirror.plotLeft} plotRight={mirror.plotRight} />

      <line x1={mirror.plotLeft} y1={mirror.midY} x2={mirror.plotRight} y2={mirror.midY} stroke="#64748b" strokeWidth={1.15} />
      <text
        x={mirror.plotLeft - 7}
        y={mirror.midY + 3}
        textAnchor="end"
        fontSize={9.2}
        fontFamily="var(--font-geist-mono, ui-monospace, monospace)"
        fill="#4b5563"
      >
        0
      </text>

      <g clipPath={`url(#${clipId})`}>
        {topBgPoints.map((pt) => (
          <MirrorPointGlyph key={`t-bg-${pt.point.variantId}`} pt={pt} panelKey="top" trackMode={trackMode} />
        ))}
        {bottomBgPoints.map((pt) => (
          <MirrorPointGlyph key={`b-bg-${pt.point.variantId}`} pt={pt} panelKey="bot" trackMode={trackMode} />
        ))}

        {mirror.gwsY1 !== null && mirror.gwsY2 !== null ? (
          <>
            <line
              x1={mirror.plotLeft}
              y1={mirror.gwsY1}
              x2={mirror.plotRight}
              y2={mirror.gwsY1}
              stroke="#dc2626"
              strokeWidth={0.9}
              strokeDasharray="4 3"
              strokeOpacity={0.75}
              pointerEvents="none"
            />
            <line
              x1={mirror.plotLeft}
              y1={mirror.gwsY2}
              x2={mirror.plotRight}
              y2={mirror.gwsY2}
              stroke="#dc2626"
              strokeWidth={0.9}
              strokeDasharray="4 3"
              strokeOpacity={0.75}
              pointerEvents="none"
            />
            <text
              x={mirror.plotRight - 2}
              y={mirror.gwsY1 - 2.5}
              textAnchor="end"
              fontSize={8.2}
              fontFamily="var(--font-geist-mono, ui-monospace, monospace)"
              fill="#b91c1c"
              pointerEvents="none"
            >
              5e−8
            </text>
            <text
              x={mirror.plotRight - 2}
              y={mirror.gwsY2 + 9.2}
              textAnchor="end"
              fontSize={8.2}
              fontFamily="var(--font-geist-mono, ui-monospace, monospace)"
              fill="#b91c1c"
              pointerEvents="none"
            >
              5e−8
            </text>
          </>
        ) : null}

        {topFgPoints.map((pt) => (
          <MirrorPointGlyph key={`t-fg-${pt.point.variantId}`} pt={pt} panelKey="top" trackMode={trackMode} />
        ))}
        {bottomFgPoints.map((pt) => (
          <MirrorPointGlyph key={`b-fg-${pt.point.variantId}`} pt={pt} panelKey="bot" trackMode={trackMode} />
        ))}

        {mirror.topAnnotations.map((ann) => (
          <MirrorCalloutLabel key={`t-ann-${ann.variantId}-${ann.tone}`} ann={ann} />
        ))}
        {mirror.bottomAnnotations.map((ann) => (
          <MirrorCalloutLabel key={`b-ann-${ann.variantId}-${ann.tone}`} ann={ann} />
        ))}
      </g>

      <line x1={mirror.plotLeft} y1={mirror.xAxisY} x2={mirror.plotRight} y2={mirror.xAxisY} stroke="#9ca3af" strokeWidth={1} />
      {mirror.xTicks.map((tick) => {
        const tx = mirror.mapX(tick.bp);
        if (tx < mirror.plotLeft - 1 || tx > mirror.plotRight + 1) return null;
        return (
          <g key={`xtick-${tick.bp}`}>
            <line x1={tx} y1={mirror.xAxisY} x2={tx} y2={mirror.xAxisY + 4} stroke="#9ca3af" strokeWidth={0.9} />
            <text
              x={tx}
              y={mirror.xTickLabelY}
              textAnchor="middle"
              fontSize={9.2}
              fontFamily="var(--font-geist-mono, ui-monospace, monospace)"
              fill="#4b5563"
            >
              {tick.label}
            </text>
          </g>
        );
      })}
      <text
        x={(mirror.plotLeft + mirror.plotRight) / 2}
        y={mirror.xAxisTitleY}
        textAnchor="middle"
        fontSize={9.8}
        fontWeight={600}
        fill="#374151"
      >
        Chromosome {chrom} position (Mb · {targetBuild})
      </text>

      {mirror.geneTrack ? (
        <g aria-label="Genes in colocalization window">
          <line
            x1={mirror.plotLeft}
            y1={mirror.geneTrack.top}
            x2={mirror.plotRight}
            y2={mirror.geneTrack.top}
            stroke="#e5e7eb"
            strokeWidth={0.85}
          />
          <text
            x={mirror.plotLeft - 7}
            y={mirror.geneTrack.top + 13}
            textAnchor="end"
            fontSize={9}
            fontWeight={600}
            fill="#6b7280"
          >
            Genes
          </text>
          {mirror.geneTrack.placed.map(({ gene, row, labelBp }) => {
            const rowTop = mirror.geneTrack!.top + 4 + row * MIRROR_GENE_ROW_HEIGHT;
            const cy = rowTop + 6;
            const x0 = mirror.mapX(gene.start);
            const rawX1 = mirror.mapX(gene.end);
            if (rawX1 < mirror.plotLeft || x0 > mirror.plotRight) return null;
            const from = Math.max(mirror.plotLeft, x0);
            const to = Math.min(mirror.plotRight, Math.max(rawX1, x0 + 4));
            const color = gene.type === null || isCodingGene(gene) ? GENE_TRACK_COLOR : GENE_TRACK_MUTED;
            const direction = gene.strand === "-" ? -1 : 1;
            const arrows: number[] = [];
            if (gene.strand !== null && gene.exons.length > 0) {
              for (let ax = from + 18; ax < to - 8; ax += 38) arrows.push(ax);
            }
            return (
              <g key={`gene-${gene.id ?? gene.name}-${gene.start}`} data-coloc-gene={gene.name}>
                {gene.exons.length > 0 ? (
                  <>
                    <line x1={from} y1={cy} x2={to} y2={cy} stroke={color} strokeWidth={1.2} />
                    {arrows.map((ax) => (
                      <polyline
                        key={ax}
                        points={`${ax - 2 * direction},${cy - 2.5} ${ax + 2 * direction},${cy} ${ax - 2 * direction},${cy + 2.5}`}
                        fill="none"
                        stroke={color}
                        strokeWidth={0.9}
                      />
                    ))}
                    {gene.exons.map(([exStart, exEnd], idx) => {
                      const ex0 = mirror.mapX(exStart);
                      const rawEx1 = mirror.mapX(exEnd);
                      if (rawEx1 < mirror.plotLeft || ex0 > mirror.plotRight) return null;
                      const e0 = Math.max(mirror.plotLeft, ex0);
                      const e1 = Math.min(mirror.plotRight, Math.max(rawEx1, ex0 + 1.4));
                      return e1 > e0 ? (
                        <rect
                          key={`${exStart}-${exEnd}-${idx}`}
                          x={e0}
                          y={cy - 3}
                          width={e1 - e0}
                          height={6}
                          fill={color}
                        />
                      ) : null;
                    })}
                  </>
                ) : (
                  <rect
                    x={from}
                    y={cy - 2.5}
                    width={Math.max(4, to - from)}
                    height={5}
                    rx={1}
                    fill={color}
                    fillOpacity={0.85}
                  />
                )}
                <text
                  x={mirror.mapX(labelBp)}
                  y={rowTop + 19}
                  textAnchor="middle"
                  fontSize={9.2}
                  fontStyle="italic"
                  fill="#34303c"
                >
                  {gene.name}
                </text>
              </g>
            );
          })}
          {mirror.geneTrack.hiddenGeneCount > 0 ? (
            <text
              x={mirror.plotRight}
              y={mirror.geneTrack.bottom - 2}
              textAnchor="end"
              fontSize={8.8}
              fill="#6b7280"
            >
              +{mirror.geneTrack.hiddenGeneCount} more gene{mirror.geneTrack.hiddenGeneCount === 1 ? "" : "s"} in window
            </text>
          ) : null}
        </g>
      ) : null}
    </>
  );
});

const LocusCompareStaticLayer = memo(function LocusCompareStaticLayer({
  lc,
  lcMode,
  cohort1ShortName,
  cohort2ShortName,
}: {
  readonly lc: LocusCompareModel;
  readonly lcMode: LocusCompareMode;
  readonly cohort1ShortName: string;
  readonly cohort2ShortName: string;
}) {
  return (
    <>
      <rect
        x={lc.plotLeft}
        y={lc.plotTop}
        width={lc.plotRight - lc.plotLeft}
        height={lc.plotBottom - lc.plotTop}
        fill="#fafafc"
        stroke="#e2e8f0"
        strokeWidth={1}
      />

      {lc.xTicks.map((t) => (
        <g key={`lcx-${t.value}`}>
          <line x1={t.pos} y1={lc.plotTop} x2={t.pos} y2={lc.plotBottom} stroke="#eef0f5" strokeWidth={0.8} />
          <line x1={t.pos} y1={lc.plotBottom} x2={t.pos} y2={lc.plotBottom + 3.5} stroke="#9ca3af" strokeWidth={0.9} />
          <text
            x={t.pos}
            y={lc.plotBottom + 14}
            textAnchor="middle"
            fontSize={8.8}
            fontFamily="var(--font-geist-mono, ui-monospace, monospace)"
            fill="#4b5563"
          >
            {t.label}
          </text>
        </g>
      ))}

      {lc.yTicks.map((t) => (
        <g key={`lcy-${t.value}`}>
          <line x1={lc.plotLeft} y1={t.pos} x2={lc.plotRight} y2={t.pos} stroke="#eef0f5" strokeWidth={0.8} />
          <line x1={lc.plotLeft - 3.5} y1={t.pos} x2={lc.plotLeft} y2={t.pos} stroke="#9ca3af" strokeWidth={0.9} />
          <text
            x={lc.plotLeft - 6}
            y={t.pos + 3}
            textAnchor="end"
            fontSize={8.8}
            fontFamily="var(--font-geist-mono, ui-monospace, monospace)"
            fill="#4b5563"
          >
            {t.label}
          </text>
        </g>
      ))}

      {lc.xBreakActive ? (
        <rect
          x={lc.xBreakMid - lc.breakGap}
          y={lc.plotTop}
          width={lc.breakGap * 2}
          height={lc.plotBottom - lc.plotTop}
          fill="#f1f5f9"
          fillOpacity={0.8}
        />
      ) : null}
      {lc.yBreakActive ? (
        <rect
          x={lc.plotLeft}
          y={lc.yBreakMid - lc.breakGap}
          width={lc.plotRight - lc.plotLeft}
          height={lc.breakGap * 2}
          fill="#f1f5f9"
          fillOpacity={0.8}
        />
      ) : null}

      {lc.zeroX !== null && lc.zeroY !== null ? (
        <>
          <line
            x1={lc.zeroX}
            y1={lc.plotTop}
            x2={lc.zeroX}
            y2={lc.plotBottom}
            stroke="#94a3b8"
            strokeWidth={0.95}
            strokeDasharray="3 2"
          />
          <line
            x1={lc.plotLeft}
            y1={lc.zeroY}
            x2={lc.plotRight}
            y2={lc.zeroY}
            stroke="#94a3b8"
            strokeWidth={0.95}
            strokeDasharray="3 2"
          />
        </>
      ) : null}

      {lc.gwsX !== null && lc.gwsY !== null ? (
        <>
          <line
            x1={lc.gwsX}
            y1={lc.plotTop}
            x2={lc.gwsX}
            y2={lc.plotBottom}
            stroke="#dc2626"
            strokeWidth={0.8}
            strokeDasharray="3 3"
            strokeOpacity={0.6}
          />
          <line
            x1={lc.plotLeft}
            y1={lc.gwsY}
            x2={lc.plotRight}
            y2={lc.gwsY}
            stroke="#dc2626"
            strokeWidth={0.8}
            strokeDasharray="3 3"
            strokeOpacity={0.6}
          />
        </>
      ) : null}

      {lc.points.map((pt) => {
        if (pt.inJointCs) {
          const titleText = `${pt.point.rsid ?? pt.point.variantId} · ${lcMode === "signed_z" ? `Z1=${pt.val1.toFixed(2)}, Z2=${pt.val2.toFixed(2)}` : `−log10p1=${pt.val1.toFixed(1)}, −log10p2=${pt.val2.toFixed(1)}`} · P(SNP|H4)=${pt.point.snpPpH4.toFixed(3)}`;
          return (
            <circle
              key={`lc-${pt.point.variantId}`}
              cx={pt.x}
              cy={pt.y}
              r={pt.radius}
              fill={JOINT_CS_COLOR}
              stroke="#ffffff"
              strokeWidth={1.2}
            >
              <title>{titleText}</title>
            </circle>
          );
        }
        if (pt.isLead1 || pt.isLead2) {
          const titleText = `${pt.point.rsid ?? pt.point.variantId} · ${lcMode === "signed_z" ? `Z1=${pt.val1.toFixed(2)}, Z2=${pt.val2.toFixed(2)}` : `−log10p1=${pt.val1.toFixed(1)}, −log10p2=${pt.val2.toFixed(1)}`} · P(SNP|H4)=${pt.point.snpPpH4.toFixed(3)}`;
          return (
            <polygon
              key={`lc-${pt.point.variantId}`}
              points={diamondPoints(pt.x, pt.y, pt.radius)}
              fill={LD_REFERENCE_COLOR}
              stroke="#ffffff"
              strokeWidth={1.15}
            >
              <title>{titleText}</title>
            </polygon>
          );
        }
        return (
          <circle
            key={`lc-${pt.point.variantId}`}
            cx={pt.x}
            cy={pt.y}
            r={pt.radius}
            fill={pt.color}
            fillOpacity={pt.opacity}
          />
        );
      })}

      {lc.topJointCallout ? (
        <text
          x={lc.topJointCallout.x > lc.plotRight - 72 ? lc.topJointCallout.x - 7 : lc.topJointCallout.x + 7}
          y={lc.topJointCallout.y < lc.plotTop + 16 ? lc.topJointCallout.y + 12 : lc.topJointCallout.y - 6}
          textAnchor={lc.topJointCallout.x > lc.plotRight - 72 ? "end" : "start"}
          fontSize={8.6}
          fontWeight={600}
          fontFamily="var(--font-geist-mono, ui-monospace, monospace)"
          fill={JOINT_CS_COLOR}
          pointerEvents="none"
        >
          {lc.topJointCallout.label}
        </text>
      ) : null}

      <text
        x={(lc.plotLeft + lc.plotRight) / 2}
        y={lc.plotBottom + 31}
        textAnchor="middle"
        fontSize={9.4}
        fontWeight={600}
        fill={COHORT1_ACCENT}
      >
        {cohort1ShortName} {lcMode === "signed_z" ? "aligned Z" : "−log₁₀(p)"}
      </text>
      <text
        transform={`translate(12 ${(lc.plotTop + lc.plotBottom) / 2}) rotate(-90)`}
        textAnchor="middle"
        fontSize={9.4}
        fontWeight={600}
        fill={COHORT2_ACCENT}
      >
        {cohort2ShortName} {lcMode === "signed_z" ? "aligned Z" : "−log₁₀(p)"}
      </text>
    </>
  );
});

function ColocAnalyticalFigure({
  response,
  hoveredId,
  pinnedId,
  onHover,
  onPin,
}: {
  readonly response: ColocApiResponse;
  readonly hoveredId: string | null;
  readonly pinnedId: string | null;
  readonly onHover: (variantId: string | null) => void;
  readonly onPin: (variantId: string | null) => void;
}) {
  const clipId = useId().replaceAll(":", "");
  const series = response.coloc?.intersectionSeries ?? [];
  const [trackMode, setTrackMode] = useState<MirrorTrackMode>("mlogp");
  const [lcMode, setLcMode] = useState<LocusCompareMode>("signed_z");

  const mirror = useMemo(
    () =>
      buildMirrorPlotModel(response, {
        trackMode,
        width: 700,
        halfHeight: 132,
        topPad: 14,
        footerPad: 8,
      }),
    [response, trackMode],
  );

  const lc = useMemo(
    () =>
      buildLocusCompareModel(response, {
        mode: lcMode,
        width: 340,
        height: 318,
      }),
    [response, lcMode],
  );

  const hasSingleCsRing = useMemo(
    () => (response.coloc?.intersectionSeries ?? []).some((pt) => pt.inCs1 === true || pt.inCs2 === true),
    [response.coloc?.intersectionSeries],
  );

  if (series.length === 0) return null;

  const activeId = pinnedId ?? hoveredId;
  const activePoint = activeId ? (mirror.pointById.get(activeId) ?? null) : null;
  const activeLcPoint = activeId ? (lc.pointById.get(activeId) ?? null) : null;
  const activeTopVal =
    activePoint === null
      ? null
      : trackMode === "pip"
        ? (activePoint.pip1 ?? 0)
        : activePoint.mlogp1;
  const activeBotVal =
    activePoint === null
      ? null
      : trackMode === "pip"
        ? (activePoint.pip2 ?? 0)
        : activePoint.mlogp2;
  const activeTopY =
    activeTopVal !== null && Number.isFinite(activeTopVal) ? mirror.topScale.yOf(activeTopVal) : null;
  const activeBotY =
    activeBotVal !== null && Number.isFinite(activeBotVal) ? mirror.bottomScale.yOf(activeBotVal) : null;

  const findNearestMirror = (event: ReactMouseEvent<SVGSVGElement>): string | null => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const vx = ((event.clientX - rect.left) / rect.width) * mirror.width;
    const vy = ((event.clientY - rect.top) / rect.height) * mirror.height;
    if (vx < mirror.plotLeft - 6 || vx > mirror.plotRight + 6) return null;
    if (vy < mirror.topOuterY - 8 || vy > mirror.bottomOuterY + 8) return null;
    const candidates = vy <= mirror.midY ? mirror.topPoints : mirror.bottomPoints;
    const maxDist2 = 16 * 16;
    let bestId: string | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const pt of candidates) {
      const dx = pt.x - vx;
      const dy = pt.y - vy;
      const d2 = dx * dx + dy * dy;
      if (d2 > maxDist2) continue;
      const priorityBonus = pt.inJointCs ? -9 : pt.isLead ? -6 : pt.isSecondarySignal ? -5 : 0;
      const score = d2 + priorityBonus;
      if (score < bestScore) {
        bestScore = score;
        bestId = pt.point.variantId;
      }
    }
    return bestId;
  };

  const findNearestLocusCompare = (event: ReactMouseEvent<SVGSVGElement>): string | null => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const vx = ((event.clientX - rect.left) / rect.width) * lc.width;
    const vy = ((event.clientY - rect.top) / rect.height) * lc.height;
    if (vx < lc.plotLeft - 6 || vx > lc.plotRight + 6 || vy < lc.plotTop - 6 || vy > lc.plotBottom + 6) {
      return null;
    }
    const maxDist2 = 16 * 16;
    let bestId: string | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const pt of lc.points) {
      const dx = pt.x - vx;
      const dy = pt.y - vy;
      const d2 = dx * dx + dy * dy;
      if (d2 > maxDist2) continue;
      const priorityBonus = pt.inJointCs ? -9 : pt.isLead1 || pt.isLead2 ? -6 : 0;
      const score = d2 + priorityBonus;
      if (score < bestScore) {
        bestScore = score;
        bestId = pt.point.variantId;
      }
    }
    return bestId;
  };

  const clamp1 = response.coloc?.pvalClampedRecovered?.cohort1 ?? 0;
  const clamp2 = response.coloc?.pvalClampedRecovered?.cohort2 ?? 0;
  const hasAxisBreak =
    mirror.topScale.active || mirror.bottomScale.active || lc.xBreakActive || lc.yBreakActive;
  const hasSecondaryMarker = mirror.topSecondaryId !== null || mirror.bottomSecondaryId !== null;

  return (
    <div className="space-y-2">
      <div className={styles.colocFigureGrid}>
        {/* Panel A: Mirrored Regional Association / PIP Plot */}
        <div className={styles.colocFigurePanel}>
          <div className={styles.colocPanelToolbar}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px]">
              <span className="font-semibold" style={{ color: COHORT1_ACCENT }}>
                ▲ {response.cohort1.shortName} ({response.cohort1.phenocode}) · {response.cohort1.ldPopulation} LD ·{" "}
                {trackMode === "pip"
                  ? `max PIP ${mirror.topScale.strongest.toFixed(2)}`
                  : `peak ${mirror.topScale.strongest.toFixed(1)}`}
                {trackMode === "mlogp" && clamp1 > 0 ? " (Wald)" : ""}
              </span>
              <span className="font-semibold" style={{ color: COHORT2_ACCENT }}>
                ▼ {response.cohort2.shortName} ({response.cohort2.phenocode}) · {response.cohort2.ldPopulation} LD ·{" "}
                {trackMode === "pip"
                  ? `max PIP ${mirror.bottomScale.strongest.toFixed(2)}`
                  : `peak ${mirror.bottomScale.strongest.toFixed(1)}`}
                {trackMode === "mlogp" && clamp2 > 0 ? " (Wald)" : ""}
              </span>
            </div>

            <div className={styles.colocSegmented} role="group" aria-label="Regional plot Y-axis metric">
              <button
                type="button"
                className={`${styles.colocSegBtn} ${trackMode === "mlogp" ? styles.colocSegBtnActive : ""}`}
                aria-pressed={trackMode === "mlogp"}
                onClick={() => setTrackMode("mlogp")}
              >
                −log₁₀(p)
              </button>
              <button
                type="button"
                className={`${styles.colocSegBtn} ${trackMode === "pip" ? styles.colocSegBtnActive : ""}`}
                aria-pressed={trackMode === "pip"}
                disabled={!mirror.hasSingleCohortPips}
                title={
                  mirror.hasSingleCohortPips
                    ? "Compare single-cohort fine-mapping PIPs against Joint P(SNP | H4) narrowing"
                    : "Single-cohort PIPs unavailable for this snapshot"
                }
                onClick={() => setTrackMode("pip")}
              >
                PIP (CS)
              </button>
            </div>
          </div>

          <svg
            viewBox={`0 0 ${mirror.width} ${mirror.height}`}
            className="block h-auto w-full cursor-crosshair select-none"
            role="img"
            aria-label={`Mirrored ${response.window.windowKb} kb regional ${trackMode === "pip" ? "PIP" : "association"} plot for ${response.cohort1.shortName} and ${response.cohort2.shortName}`}
            onMouseMove={(e) => {
              const nearest = findNearestMirror(e);
              if (nearest !== hoveredId) onHover(nearest);
            }}
            onMouseLeave={() => {
              if (hoveredId !== null) onHover(null);
            }}
            onClick={(e) => {
              const nearest = findNearestMirror(e);
              onPin(nearest && pinnedId !== nearest ? nearest : null);
            }}
          >
            <MirrorStaticLayer
              mirror={mirror}
              trackMode={trackMode}
              clipId={clipId}
              chrom={response.window.chrom}
              targetBuild={response.targetBuild}
            />

            {activePoint ? (
              <g pointerEvents="none">
                <line
                  x1={mirror.mapX(activePoint.pos)}
                  y1={mirror.topOuterY - 2}
                  x2={mirror.mapX(activePoint.pos)}
                  y2={mirror.geneTrack ? mirror.geneTrack.bottom : mirror.bottomOuterY + 2}
                  stroke="#1b1826"
                  strokeWidth={1}
                  strokeDasharray="3 2"
                  strokeOpacity={0.55}
                />
                {activeTopY !== null ? (
                  <circle
                    cx={mirror.mapX(activePoint.pos)}
                    cy={activeTopY}
                    r={7}
                    fill="none"
                    stroke="#1b1826"
                    strokeWidth={1.6}
                  />
                ) : null}
                {activeBotY !== null ? (
                  <circle
                    cx={mirror.mapX(activePoint.pos)}
                    cy={activeBotY}
                    r={7}
                    fill="none"
                    stroke="#1b1826"
                    strokeWidth={1.6}
                  />
                ) : null}
              </g>
            ) : null}
          </svg>
        </div>

        {/* Panel B: Synchronized LocusCompare Scatter */}
        <div className={styles.colocFigurePanel}>
          <div className={styles.colocPanelToolbar}>
            <div className="text-[11px]">
              <span className="font-semibold text-foreground">LocusCompare</span>
              {lc.pearsonRZ !== null ? (
                <span className="ml-1.5 font-mono text-[10.5px] text-muted-foreground">
                  <span className="italic">r</span>
                  <sub>Z</sub> = {lc.pearsonRZ >= 0 ? "+" : ""}
                  {lc.pearsonRZ.toFixed(2)}
                </span>
              ) : null}
            </div>
            <div className={styles.colocSegmented} role="group" aria-label="LocusCompare axis mode">
              <button
                type="button"
                className={`${styles.colocSegBtn} ${lcMode === "signed_z" ? styles.colocSegBtnActive : ""}`}
                aria-pressed={lcMode === "signed_z"}
                onClick={() => setLcMode("signed_z")}
              >
                Signed Z
              </button>
              <button
                type="button"
                className={`${styles.colocSegBtn} ${lcMode === "mlogp" ? styles.colocSegBtnActive : ""}`}
                aria-pressed={lcMode === "mlogp"}
                onClick={() => setLcMode("mlogp")}
              >
                −log₁₀(p)
              </button>
            </div>
          </div>

          <svg
            viewBox={`0 0 ${lc.width} ${lc.height}`}
            className="block h-auto w-full cursor-crosshair select-none"
            role="img"
            aria-label={`LocusCompare ${lcMode === "signed_z" ? "aligned signed Z" : "-log10 p"} scatter plot for ${response.cohort1.shortName} versus ${response.cohort2.shortName}`}
            onMouseMove={(e) => {
              const nearest = findNearestLocusCompare(e);
              if (nearest !== hoveredId) onHover(nearest);
            }}
            onMouseLeave={() => {
              if (hoveredId !== null) onHover(null);
            }}
            onClick={(e) => {
              const nearest = findNearestLocusCompare(e);
              onPin(nearest && pinnedId !== nearest ? nearest : null);
            }}
          >
            <LocusCompareStaticLayer
              lc={lc}
              lcMode={lcMode}
              cohort1ShortName={response.cohort1.shortName}
              cohort2ShortName={response.cohort2.shortName}
            />

            {activeLcPoint ? (
              <circle
                cx={activeLcPoint.x}
                cy={activeLcPoint.y}
                r={7}
                fill="none"
                stroke="#1b1826"
                strokeWidth={1.6}
                pointerEvents="none"
              />
            ) : null}
          </svg>
          <p className="mt-1 text-[10.5px] leading-snug text-muted-foreground">
            {lcMode === "signed_z"
              ? "Diagonal = shared causal signal (Q1/Q3 concordant, Q2/Q4 opposite); perpendicular arms = distinct signals (H3)."
              : "Shared peak aligns diagonally; separate peaks hug the X or Y axis (H3)."}
          </p>
        </div>
      </div>

      {/* Shared Synchronized Variant Inspector + Unified Legend */}
      <div className={styles.colocMirrorWrap}>
        <div
          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded border border-[#ece9f4] bg-[#faf9fd] px-2.5 py-1.5 text-[11px]"
          aria-live="polite"
        >
          {activePoint ? (
            <>
              <span className="font-mono font-semibold text-foreground">
                {activePoint.rsid ?? activePoint.variantId}{" "}
                <span className="font-normal text-muted-foreground">
                  (chr{activePoint.chrom}:{activePoint.pos.toLocaleString("en-US")} {activePoint.ref}→{activePoint.alt})
                </span>
                {activePoint.inJointCs ? (
                  <span className="ml-1.5 rounded bg-[#584199]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#584199]">
                    Joint 95% CS · P(SNP|H4) {activePoint.snpPpH4.toFixed(3)}
                  </span>
                ) : (
                  <span className="ml-1.5 font-normal text-muted-foreground">
                    · P(SNP|H4) {activePoint.snpPpH4.toFixed(3)}
                  </span>
                )}
              </span>
              <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[10.5px]">
                <span style={{ color: COHORT1_ACCENT }}>
                  ▲ β={formatBeta(activePoint.beta1)} (SE {formatSe(activePoint.se1)}), p=
                  {formatColocPval(activePoint.pval1, activePoint.mlogp1)}, PIP={formatPipCompact(activePoint.pip1)}, r²=
                  {activePoint.r2_1 !== null ? activePoint.r2_1.toFixed(2) : NO_VALUE}
                </span>
                <span style={{ color: COHORT2_ACCENT }}>
                  ▼ β={formatBeta(activePoint.beta2)} (SE {formatSe(activePoint.se2)}), p=
                  {formatColocPval(activePoint.pval2, activePoint.mlogp2)}, PIP={formatPipCompact(activePoint.pip2)}, r²=
                  {activePoint.r2_2 !== null ? activePoint.r2_2.toFixed(2) : NO_VALUE}
                </span>
                {pinnedId ? (
                  <button
                    type="button"
                    className="font-sans text-[10px] font-semibold text-[#584199] underline"
                    onClick={() => onPin(null)}
                  >
                    Unpin
                  </button>
                ) : null}
              </span>
            </>
          ) : (
            <span className="text-muted-foreground">
              Hover or click any variant across the regional plot, LocusCompare scatter, or credible-set table to inspect synchronized cohort statistics.
            </span>
          )}
        </div>

        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
          <span className="font-medium text-foreground">Ancestry-matched r²:</span>
          {LD_BINS.map((bin) => (
            <span key={bin.label}>
              <span
                className="mr-1 inline-block h-2 w-2 rounded-full"
                style={{ backgroundColor: bin.color }}
                aria-hidden="true"
              />
              {bin.label}
            </span>
          ))}
          <span>
            <span
              className="mr-1 inline-block h-2 w-2 rounded-full"
              style={{ backgroundColor: LD_NO_DATA_COLOR }}
              aria-hidden="true"
            />
            No LD
          </span>
          <span className="inline-flex items-center gap-1">
            <span
              className="inline-block h-2 w-2 rotate-45"
              style={{ backgroundColor: LD_REFERENCE_COLOR }}
              aria-hidden="true"
            />
            Cohort lead
          </span>
          {hasSingleCsRing ? (
            <span className="inline-flex items-center gap-1">
              <span
                className="inline-block h-2.5 w-2.5 rounded-full border border-[#1b1826]"
                aria-hidden="true"
              />
              Single-cohort CS
            </span>
          ) : null}
          <span>
            <span
              className="mr-1 inline-block h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: JOINT_CS_COLOR }}
              aria-hidden="true"
            />
            Joint 95% CS
          </span>
          {hasSecondaryMarker ? (
            <span className="inline-flex items-center gap-1 text-[#92400e]">
              <span aria-hidden="true">▲</span>
              2° signal
            </span>
          ) : null}
          {trackMode === "mlogp" ? (
            <span>
              <span className="mr-1 inline-block w-3 border-t border-dashed border-[#dc2626] align-middle" aria-hidden="true" />
              p = 5×10⁻⁸
            </span>
          ) : null}
          {hasAxisBreak ? (
            <span className="font-mono text-[10.5px]">{"//"} compressed upper axis (&gt;20)</span>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function GlobalColocPanel({ rows }: GlobalColocPanelProps) {
  const exportsEnabled = useExportsEnabled();
  const controlIdPrefix = useId();
  const downloadClientRef = useRef<ReturnType<typeof createExportDownloadClient> | null>(null);

  const uniqueRows = useMemo(() => {
    const seen = new Set<string>();
    return rows.filter((r) => {
      if (!r.cohort.variant || seen.has(r.rowId)) return false;
      seen.add(r.rowId);
      return true;
    });
  }, [rows]);

  const [defaultId1, defaultId2] = useMemo(() => defaultPairForRows(uniqueRows), [uniqueRows]);
  const [selectedId1, setSelectedId1] = useState(defaultId1);
  const [selectedId2, setSelectedId2] = useState(defaultId2);
  const [windowKb, setWindowKb] = useState<WindowKbOption>(500);
  const [minCsCoverage, setMinCsCoverage] = useState<CsCoverageOption>(0.8);
  const [allowHla, setAllowHla] = useState(false);
  const [allowOverlap, setAllowOverlap] = useState(false);
  const [allowPvalTruncated, setAllowPvalTruncated] = useState(false);
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<{ key: string; message: string } | null>(null);
  const [resultCache, setResultCache] = useState<ReadonlyMap<string, ColocApiResponse>>(() => new Map());
  const [hoveredState, setHoveredState] = useState<{ key: string; variantId: string } | null>(null);
  const [pinnedState, setPinnedState] = useState<{ key: string; variantId: string } | null>(null);
  const [showAllCsKey, setShowAllCsKey] = useState<string | null>(null);
  const abortRef = useRef<{ key: string; controller: AbortController } | null>(null);

  const effectiveId1 = uniqueRows.some((r) => r.rowId === selectedId1) ? selectedId1 : defaultId1;
  const effectiveId2 = uniqueRows.some((r) => r.rowId === selectedId2) ? selectedId2 : defaultId2;

  const row1 = uniqueRows.find((r) => r.rowId === effectiveId1) ?? null;
  const row2 = uniqueRows.find((r) => r.rowId === effectiveId2) ?? null;

  const buildPairKey = (
    hlaFlag: boolean,
    overlapFlag: boolean,
    truncFlag: boolean,
    winKb: number,
    csCov: number,
  ) => {
    if (!row1 || !row2 || !row1.cohort.variant) return "";
    return [
      row1.cohort.datasetId,
      row1.association.phenocode,
      row1.association.stratumId ?? "",
      row2.cohort.datasetId,
      row2.association.phenocode,
      row2.association.stratumId ?? "",
      row1.cohort.variant.chrom,
      row1.cohort.variant.pos,
      row1.cohort.genomeBuild ?? "",
      `w${winKb}`,
      `c${Math.round(csCov * 100)}`,
      hlaFlag ? "hla1" : "hla0",
      overlapFlag ? "ov1" : "ov0",
      truncFlag ? "tr1" : "tr0",
    ].join("|");
  };

  const pairKey = useMemo(() => {
    if (!row1 || !row2 || !row1.cohort.variant) return "";
    return [
      row1.cohort.datasetId,
      row1.association.phenocode,
      row1.association.stratumId ?? "",
      row2.cohort.datasetId,
      row2.association.phenocode,
      row2.association.stratumId ?? "",
      row1.cohort.variant.chrom,
      row1.cohort.variant.pos,
      row1.cohort.genomeBuild ?? "",
      `w${windowKb}`,
      `c${Math.round(minCsCoverage * 100)}`,
      allowHla ? "hla1" : "hla0",
      allowOverlap ? "ov1" : "ov0",
      allowPvalTruncated ? "tr1" : "tr0",
    ].join("|");
  }, [row1, row2, windowKb, minCsCoverage, allowHla, allowOverlap, allowPvalTruncated]);

  const loading = loadingKey !== null && loadingKey === pairKey;
  const error = errorState?.key === pairKey ? errorState.message : null;
  const result = pairKey ? (resultCache.get(pairKey) ?? null) : null;
  const hoveredVariantId = hoveredState?.key === pairKey ? hoveredState.variantId : null;
  const pinnedVariantId = pinnedState?.key === pairKey ? pinnedState.variantId : null;
  const showAllCs = showAllCsKey !== null && showAllCsKey === pairKey;

  const setHoveredVariantId = (variantId: string | null) => {
    setHoveredState(variantId && pairKey ? { key: pairKey, variantId } : null);
  };
  const setPinnedVariantId = (next: string | null | ((prev: string | null) => string | null)) => {
    setPinnedState((prev) => {
      const current = prev?.key === pairKey ? prev.variantId : null;
      const resolved = typeof next === "function" ? next(current) : next;
      return resolved && pairKey ? { key: pairKey, variantId: resolved } : null;
    });
  };
  const toggleShowAllCs = () => {
    setShowAllCsKey((prev) => (prev === pairKey ? null : pairKey || null));
  };

  useEffect(() => {
    const activeKey = pairKey;
    return () => {
      if (abortRef.current?.key === activeKey) {
        abortRef.current.controller.abort();
      }
    };
  }, [pairKey]);

  useEffect(() => {
    return () => {
      abortRef.current?.controller.abort();
    };
  }, []);

  const transferability = useMemo<TransferabilityClassification | null>(() => {
    if (!row1 || !row2) return null;
    if (row1.aligned.alignedBeta === null || row1.aligned.alignedSe === null) return null;
    const leadVariantId = row1.cohort.variant
      ? `${row1.cohort.variant.chrom}:${row1.cohort.variant.pos}:${row1.cohort.variant.ref}:${row1.cohort.variant.alt}`
      : null;
    const bestProxy =
      result?.status === "ok" && result.coloc?.intersectionSeries
        ? findBestLdProxyFromColoc(result.coloc.intersectionSeries, {
            excludeVariantId: leadVariantId,
          })
        : null;
    return classifyCrossAncestryTransferability({
      discoveryBeta: row1.aligned.alignedBeta,
      discoverySe: row1.aligned.alignedSe,
      discoveryPval: row1.association.pval,
      discoveryScale: row1.association.effectScale,
      discoverySdY: result?.coloc?.cohort1SdY ?? null,
      targetBeta: row2.aligned.alignedBeta,
      targetSe: row2.aligned.alignedSe,
      targetPval: row2.association.pval,
      targetScale: row2.association.effectScale,
      targetSdY: result?.coloc?.cohort2SdY ?? null,
      bestProxyR2: bestProxy?.r2 ?? null,
      bestProxyPval: bestProxy?.targetPval ?? null,
      colocPpH3: result?.status === "ok" ? (result.coloc?.posteriors?.ppH3 ?? null) : null,
      colocPpH4: result?.status === "ok" ? (result.coloc?.posteriors?.ppH4 ?? null) : null,
    });
  }, [row1, row2, result]);

  const researcherSummary = useMemo(
    () => (result ? summarizeColocForResearcher(result) : null),
    [result],
  );

  if (uniqueRows.length < 2) return null;

  const runLiveColoc = async (overrides?: {
    allowHla?: boolean;
    allowOverlap?: boolean;
    allowPvalTruncated?: boolean;
    windowKb?: WindowKbOption;
    minCsCoverage?: CsCoverageOption;
  }) => {
    if (!row1 || !row2 || !row1.cohort.variant) return;
    const effectiveAllowHla = overrides?.allowHla ?? allowHla;
    const effectiveAllowOverlap = overrides?.allowOverlap ?? allowOverlap;
    const effectiveAllowPvalTruncated = overrides?.allowPvalTruncated ?? allowPvalTruncated;
    const effectiveWindowKb = overrides?.windowKb ?? windowKb;
    const effectiveMinCsCoverage = overrides?.minCsCoverage ?? minCsCoverage;
    const requestKey = buildPairKey(
      effectiveAllowHla,
      effectiveAllowOverlap,
      effectiveAllowPvalTruncated,
      effectiveWindowKb,
      effectiveMinCsCoverage,
    );
    abortRef.current?.controller.abort();
    const controller = new AbortController();
    abortRef.current = { key: requestKey, controller };
    setLoadingKey(requestKey);
    setErrorState(null);
    setHoveredState(null);
    setPinnedState(null);
    setShowAllCsKey(null);

    const params = new URLSearchParams({
      dataset1: row1.cohort.datasetId,
      trait1: row1.association.phenocode,
      dataset2: row2.cohort.datasetId,
      trait2: row2.association.phenocode,
      chrom: row1.cohort.variant.chrom,
      pos: String(row1.cohort.variant.pos),
      windowKb: String(effectiveWindowKb),
      allowHla: effectiveAllowHla ? "true" : "false",
      allowOverlap: effectiveAllowOverlap ? "true" : "false",
    });
    if (effectiveMinCsCoverage !== 0.8) {
      params.set("minCsCoverage", effectiveMinCsCoverage.toFixed(2));
    }
    if (effectiveAllowPvalTruncated) {
      params.set("allowPvalTruncated", "true");
    }
    const rawRef = row1.cohort.variant.ref?.trim().toUpperCase();
    const rawAlt = row1.cohort.variant.alt?.trim().toUpperCase();
    if (rawRef && rawAlt && rawRef !== rawAlt && VALID_ALLELE_RE.test(rawRef) && VALID_ALLELE_RE.test(rawAlt)) {
      params.set("ref", rawRef);
      params.set("alt", rawAlt);
    }
    if (row1.cohort.genomeBuild) params.set("build", row1.cohort.genomeBuild);
    if (row1.association.stratumId && row1.association.stratumId !== "study-cohort") {
      params.set("stratum1", row1.association.stratumId);
    }
    if (row2.association.stratumId && row2.association.stratumId !== "study-cohort") {
      params.set("stratum2", row2.association.stratumId);
    }

    try {
      const response = await fetch(`${GLOBAL_VARIANT_COLOC_API_PATH}?${params.toString()}`, {
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal,
      });
      const data = (await response.json()) as ColocApiResponse & { message?: string };
      if (!response.ok) {
        throw new Error(data.message ?? `Coloc request failed with HTTP ${response.status}.`);
      }
      if (!controller.signal.aborted) {
        setResultCache((prev) => {
          const next = new Map(prev);
          next.delete(requestKey);
          next.set(requestKey, data);
          while (next.size > MAX_CLIENT_RESULT_CACHE) {
            const oldestKey = next.keys().next().value;
            if (oldestKey === undefined) break;
            next.delete(oldestKey);
          }
          return next;
        });
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      setErrorState({
        key: requestKey,
        message: err instanceof Error ? err.message : "Could not run live regional colocalization.",
      });
    } finally {
      if (abortRef.current?.controller === controller) {
        setLoadingKey(null);
      }
    }
  };

  const getDownloader = () => {
    downloadClientRef.current ??= createExportDownloadClient();
    return downloadClientRef.current;
  };

  const handleExport = (kind: "json" | "tsv" | "svg") => {
    if (!result) return;
    const stem = `coloc-${result.cohort1.datasetId}-${result.cohort2.datasetId}-chr${result.window.chrom}-${result.window.centerPos}-${result.window.windowKb}kb`;
    if (kind === "json") {
      const content = buildColocJsonDocument(result, transferability);
      void getDownloader().downloadBlob({
        blob: new Blob([content], { type: "application/json;charset=utf-8" }),
        filename: `${stem}.json`,
      });
    } else if (kind === "tsv") {
      const content = buildColocTsvDocument(result);
      void getDownloader().downloadBlob({
        blob: new Blob([content], { type: "text/tab-separated-values;charset=utf-8" }),
        filename: `${stem}-cs95.tsv`,
      });
    } else {
      const content = buildColocMirrorSvgMarkup(result);
      void getDownloader().downloadBlob({
        blob: new Blob([content], { type: "image/svg+xml;charset=utf-8" }),
        filename: `${stem}-figure.svg`,
      });
    }
  };

  const verdict = result ? verdictLabel(result) : null;
  const pp = result?.coloc?.posteriors ?? null;
  const jointCs = result?.coloc?.jointCs ?? [];
  const displayedCs = showAllCs ? jointCs : jointCs.slice(0, 6);
  const activeInspectId = pinnedVariantId ?? hoveredVariantId;
  const sameCohortSelected = Boolean(row1 && row2 && effectiveId1 === effectiveId2);
  const cohort1SelectId = `${controlIdPrefix}-cohort-1`;
  const cohort2SelectId = `${controlIdPrefix}-cohort-2`;
  const windowLabelId = `${controlIdPrefix}-window-label`;
  const csGateLabelId = `${controlIdPrefix}-cs-gate-label`;

  const handleSwapCohorts = () => {
    if (!row1 || !row2 || sameCohortSelected) return;
    setSelectedId1(effectiveId2);
    setSelectedId2(effectiveId1);
  };

  return (
    <section className={styles.colocCard} aria-labelledby="global-coloc-heading">
      <div className={styles.forestHeader}>
        <div className={styles.forestHeaderCopy}>
          <h2 id="global-coloc-heading" className={styles.forestTitle}>
            <span className={styles.forestTitleInner}>
              <GitMerge size={15} className={styles.forestTitleIcon} aria-hidden="true" />
              <span className="min-w-0">
                Live {windowKb} kb Cross-Build Colocalization (coloc.abf) &amp; Credible-Set Narrowing
              </span>
            </span>
          </h2>
          <p className={styles.forestCaption}>
            Wakefield <code>coloc.abf</code> with bidirectional GRCh38 ↔ GRCh37 liftover, empirical <code>sdY.est</code>, ≥80% credible-set coverage &amp; Wallace sensitivity gates, signed 1000G multi-signal triage, and conditional PIP (<code>P(SNP | H4)</code>) fine-mapping narrowing.
          </p>
        </div>

        {result && exportsEnabled ? (
          <div className={styles.exportGroup}>
            <button type="button" className={styles.exportBtn} onClick={() => handleExport("svg")}>
              <Download size={12} aria-hidden="true" />
              Mirror SVG
            </button>
            <button type="button" className={styles.exportBtn} onClick={() => handleExport("tsv")}>
              <Download size={12} aria-hidden="true" />
              95% CS TSV
            </button>
            <button type="button" className={styles.exportBtn} onClick={() => handleExport("json")}>
              <Download size={12} aria-hidden="true" />
              Coloc JSON
            </button>
          </div>
        ) : null}
      </div>

      <div className={styles.colocControls}>
        <div className={styles.colocPairSection}>
          <div className={styles.colocPairGrid}>
            <div className={styles.colocCohortField}>
              <div className={styles.colocFieldHeader}>
                <label htmlFor={cohort1SelectId} className={styles.colocFieldLabel}>
                  <span
                    className={styles.colocCohortDot}
                    style={{ backgroundColor: COHORT1_ACCENT }}
                    aria-hidden="true"
                  />
                  <span>Cohort 1</span>
                  <span className={styles.colocRoleTag}>Discovery</span>
                </label>
                {row1 ? (
                  <span className={styles.colocFieldMeta}>
                    <span className={styles.colocMetaAncestry}>{row1.cohort.ancestryGroup}</span>
                    {row1.cohort.genomeBuild ? (
                      <span
                        className={
                          row1.cohort.genomeBuild === "GRCh37" ? styles.buildTag37 : styles.buildTag38
                        }
                      >
                        {row1.cohort.genomeBuild}
                      </span>
                    ) : null}
                  </span>
                ) : null}
              </div>
              <select
                id={cohort1SelectId}
                aria-label="Coloc Cohort 1"
                className={`${styles.colocSelect} ${sameCohortSelected ? styles.colocSelectWarn : ""}`}
                value={effectiveId1}
                onChange={(e) => setSelectedId1(e.target.value)}
              >
                {uniqueRows.map((r) => (
                  <option key={r.rowId} value={r.rowId}>
                    {r.cohort.shortName} · {r.association.label} ({r.cohort.genomeBuild ?? "?"})
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              className={styles.colocSwapBtn}
              aria-label="Swap Cohort 1 and Cohort 2"
              title="Swap Discovery and Target cohorts"
              disabled={!row1 || !row2 || sameCohortSelected}
              onClick={handleSwapCohorts}
            >
              <ArrowLeftRight size={14} aria-hidden="true" />
              <span className={styles.colocSwapLabel}>Swap cohorts</span>
            </button>

            <div className={styles.colocCohortField}>
              <div className={styles.colocFieldHeader}>
                <label htmlFor={cohort2SelectId} className={styles.colocFieldLabel}>
                  <span
                    className={styles.colocCohortDot}
                    style={{ backgroundColor: COHORT2_ACCENT }}
                    aria-hidden="true"
                  />
                  <span>Cohort 2</span>
                  <span className={styles.colocRoleTag}>Target</span>
                </label>
                {row2 ? (
                  <span className={styles.colocFieldMeta}>
                    <span className={styles.colocMetaAncestry}>{row2.cohort.ancestryGroup}</span>
                    {row2.cohort.genomeBuild ? (
                      <span
                        className={
                          row2.cohort.genomeBuild === "GRCh37" ? styles.buildTag37 : styles.buildTag38
                        }
                      >
                        {row2.cohort.genomeBuild}
                      </span>
                    ) : null}
                  </span>
                ) : null}
              </div>
              <select
                id={cohort2SelectId}
                aria-label="Coloc Cohort 2"
                className={`${styles.colocSelect} ${sameCohortSelected ? styles.colocSelectWarn : ""}`}
                value={effectiveId2}
                onChange={(e) => setSelectedId2(e.target.value)}
              >
                {uniqueRows.map((r) => (
                  <option key={r.rowId} value={r.rowId}>
                    {r.cohort.shortName} · {r.association.label} ({r.cohort.genomeBuild ?? "?"})
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        <div className={styles.colocActionBar}>
          <div className={styles.colocOptionsGroup}>
            <div className={styles.colocWindowGroup}>
              <span id={windowLabelId} className={styles.colocOptionLabel}>
                Window
              </span>
              <div className={styles.segmented} role="group" aria-labelledby={windowLabelId}>
                {WINDOW_KB_OPTIONS.map((kb) => {
                  const active = windowKb === kb;
                  return (
                    <button
                      key={kb}
                      type="button"
                      aria-pressed={active}
                      title={`${kb} kb regional window (±${kb / 2} kb around variant)`}
                      className={`${styles.segBtn} font-mono`}
                      onClick={() => setWindowKb(kb)}
                    >
                      {kb} kb
                    </button>
                  );
                })}
              </div>
              <span className={styles.colocWindowRadius} aria-hidden="true">
                ±{windowKb / 2} kb
              </span>
            </div>

            <div className={styles.colocWindowGroup}>
              <span id={csGateLabelId} className={styles.colocOptionLabel}>
                CS gate
              </span>
              <div className={styles.segmented} role="group" aria-labelledby={csGateLabelId}>
                {CS_COVERAGE_OPTIONS.map((cov) => {
                  const active = minCsCoverage === cov;
                  return (
                    <button
                      key={cov}
                      type="button"
                      aria-pressed={active}
                      title={`Minimum pre-intersection 95% credible-set coverage (${Math.round(cov * 100)}%)`}
                      className={`${styles.segBtn} font-mono`}
                      onClick={() => setMinCsCoverage(cov)}
                    >
                      {Math.round(cov * 100)}%
                    </button>
                  );
                })}
              </div>
            </div>

            <span className={`${styles.toolbarDivider} ${styles.colocBarDivider}`} aria-hidden="true" />

            <div className={styles.colocOverridesGroup} role="group" aria-label="Diagnostic overrides">
              <label
                className={`${styles.colocCheckChip} ${allowHla ? styles.colocCheckChipActive : ""}`}
                title="Override default extended MHC/HLA exclusion (chr6:25–34 Mb) for exploratory sensitivity checks"
              >
                <input
                  type="checkbox"
                  className={styles.colocCheckInput}
                  checked={allowHla}
                  onChange={(e) => setAllowHla(e.target.checked)}
                />
                <span className={styles.colocCheckBox} aria-hidden="true">
                  {allowHla ? <Check size={10} strokeWidth={3} /> : null}
                </span>
                <span>Allow HLA region</span>
              </label>

              <label
                className={`${styles.colocCheckChip} ${allowOverlap ? styles.colocCheckChipActive : ""}`}
                title="Override fail-closed sample-overlap blocking for diagnostic inspection only (violates coloc.abf independence)"
              >
                <input
                  type="checkbox"
                  className={styles.colocCheckInput}
                  checked={allowOverlap}
                  onChange={(e) => setAllowOverlap(e.target.checked)}
                />
                <span className={styles.colocCheckBox} aria-hidden="true">
                  {allowOverlap ? <Check size={10} strokeWidth={3} /> : null}
                </span>
                <span>Allow overlapping cohorts</span>
                <span className={styles.colocDiagTag}>diagnostic</span>
              </label>
            </div>
          </div>

          <div className={styles.colocRunCluster}>
            {sameCohortSelected ? (
              <span className={styles.colocSameCohortHint}>Select two distinct cohorts</span>
            ) : null}
            <button
              type="button"
              className={styles.colocRunBtn}
              data-loading={loading ? "true" : undefined}
              disabled={loading || !row1 || !row2 || sameCohortSelected}
              title={sameCohortSelected ? "Select two distinct cohorts to run colocalization" : undefined}
              onClick={() => void runLiveColoc()}
            >
              {loading ? (
                <LoaderCircle size={14} className="motion-safe:animate-spin" aria-hidden="true" />
              ) : (
                <GitMerge size={14} aria-hidden="true" />
              )}
              <span>{loading ? `Running ${windowKb} kb coloc…` : `Run ${windowKb} kb coloc.abf`}</span>
            </button>
          </div>
        </div>
      </div>

      {transferability ? (
        <div className={styles.colocTransferBar} role="note">
          <span className="font-semibold text-foreground">
            5-State Transferability ({row1?.cohort.shortName} → {row2?.cohort.shortName}):
          </span>{" "}
          <span className={`${styles.statusBadge} ${transferabilityBadgeClass(transferability.state)}`}>
            {transferability.label}
          </span>
          <span className="text-muted-foreground">
            {!transferability.scaleComparable
              ? " · cross-scale power withheld (different regression scales)"
              : transferability.replicationPower !== null
                ? ` · Zhong–Prentice power ${(transferability.replicationPower * 100).toFixed(1)}% (shrinkage ×${transferability.shrinkage.shrinkageFactor.toFixed(2)}${transferability.standardizedBySdY ? ", sdY-standardized" : ""})`
                : ""}
          </span>
        </div>
      ) : null}

      {error ? (
        <div role="alert" className={styles.errorBanner}>
          {error}
        </div>
      ) : null}

      {result ? (
        <div className={styles.colocBody}>
          <div className={styles.colocVerdictRow}>
            <div className="flex flex-wrap items-center gap-2">
              {verdict ? (
                <span
                  className={`${styles.statusBadge} ${
                    verdict.tone === "ok"
                      ? styles.badgeAligned
                      : verdict.tone === "error"
                        ? styles.badgeError
                        : verdict.tone === "warn"
                          ? styles.badgeCaution
                          : styles.badgeFlipped
                  }`}
                >
                  {verdict.tone === "ok" ? (
                    <CheckCircle2 size={12} aria-hidden="true" />
                  ) : verdict.tone === "error" ? (
                    <ShieldAlert size={12} aria-hidden="true" />
                  ) : (
                    <AlertTriangle size={12} aria-hidden="true" />
                  )}
                  {verdict.text}
                </span>
              ) : null}

              {pp && researcherSummary && researcherSummary.directionStatus !== "unknown" ? (
                <span
                  className={`${styles.statusBadge} ${
                    researcherSummary.directionStatus === "concordant"
                      ? styles.badgeAligned
                      : styles.badgeCaution
                  }`}
                >
                  {researcherSummary.directionStatus === "concordant"
                    ? "Concordant β₁·β₂ > 0"
                    : researcherSummary.directionStatus === "opposite"
                      ? "Opposite β₁·β₂ < 0"
                      : "Mixed CS directions"}
                </span>
              ) : null}

              {pp && researcherSummary && researcherSummary.leadDistanceBp !== null ? (
                <span
                  className={`${styles.statusBadge} ${
                    researcherSummary.sameCohortLead ? styles.badgeAligned : styles.badgeFlipped
                  }`}
                >
                  {formatLeadDistance(researcherSummary.leadDistanceBp)}
                </span>
              ) : null}
            </div>

            <span className="font-mono text-[11px] text-muted-foreground">
              {result.targetBuild} chr{result.window.chrom}:
              {result.window.start.toLocaleString("en-US")}-{result.window.end.toLocaleString("en-US")} ({result.window.windowKb} kb) · Snapshot{" "}
              {result.snapshotId} · {result.sources.length} source receipts
            </span>
          </div>

          {result.status === "blocked_overlap" ? (
            <div
              role="alert"
              className="space-y-2 rounded-md border border-red-300 bg-red-50/70 px-3 py-2.5 text-xs text-[#7c2d12]"
            >
              <p className="font-semibold">
                Sample overlap detected — colocalization withheld fail-closed (no PP_H4 or joint credible set computed).
              </p>
              {result.overlaps.length > 0 ? (
                <p>{result.overlaps.map((o) => `${o.label}: ${o.explanation}`).join(" ")}</p>
              ) : null}
              <p className="text-muted-foreground">
                Standard <code>coloc.abf</code> assumes independent samples across the two traits. Choose a non-overlapping biobank pair, or run a flagged diagnostic override below.
              </p>
              <button
                type="button"
                className={styles.exportBtn}
                disabled={loading}
                onClick={() => {
                  setAllowOverlap(true);
                  void runLiveColoc({ allowOverlap: true });
                }}
              >
                Run diagnostic override (allow overlap)
              </button>
            </div>
          ) : (
            <>
              {result.message ? (
                <p className="text-xs leading-relaxed text-[#7c2d12]">{result.message}</p>
              ) : null}

              {result.coloc?.blockCode === "HLA_EXCLUDED_BY_DEFAULT" ? (
                <div>
                  <button
                    type="button"
                    className={styles.exportBtn}
                    disabled={loading}
                    onClick={() => {
                      setAllowHla(true);
                      void runLiveColoc({ allowHla: true });
                    }}
                  >
                    Run diagnostic override (allow HLA)
                  </button>
                </div>
              ) : null}

              {result.coloc?.blockCode === "PVAL_TRUNCATED_SUMMARY_STATS" ? (
                <div>
                  <button
                    type="button"
                    className={styles.exportBtn}
                    disabled={loading}
                    onClick={() => {
                      setAllowPvalTruncated(true);
                      void runLiveColoc({ allowPvalTruncated: true });
                    }}
                  >
                    Run diagnostic override (allow truncated summary stats)
                  </button>
                </div>
              ) : null}

              {result.overlaps.length > 0 ? (
                <p className="text-xs text-amber-800">
                  <strong>Sample overlap notice:</strong>{" "}
                  {result.overlaps.map((o) => o.explanation).join(" ")}
                </p>
              ) : null}
            </>
          )}

          {pp && result.coloc ? (
            <>
              {/* 5-Hypothesis Posterior Distribution Bar (H0..H4) */}
              <div className={styles.colocPosteriorCard} role="region" aria-label="Five-hypothesis posterior distribution">
                <div className={styles.colocPosteriorBar} aria-hidden="true">
                  <div style={{ width: `${(pp.ppH0 * 100).toFixed(2)}%`, backgroundColor: "#cbd5e1" }} />
                  <div style={{ width: `${(pp.ppH1 * 100).toFixed(2)}%`, backgroundColor: COHORT1_ACCENT }} />
                  <div style={{ width: `${(pp.ppH2 * 100).toFixed(2)}%`, backgroundColor: COHORT2_ACCENT }} />
                  <div style={{ width: `${(pp.ppH3 * 100).toFixed(2)}%`, backgroundColor: SECONDARY_WARN_COLOR }} />
                  <div style={{ width: `${(pp.ppH4 * 100).toFixed(2)}%`, backgroundColor: JOINT_CS_COLOR }} />
                </div>
                <div className={styles.colocPosteriorLegend}>
                  <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1 font-mono">
                    <span>
                      <span className="mr-1 inline-block h-2 w-2 rounded-sm bg-[#cbd5e1]" aria-hidden="true" />
                      H0 {(pp.ppH0 * 100).toFixed(1)}%
                    </span>
                    <span style={{ color: COHORT1_ACCENT }}>
                      <span className="mr-1 inline-block h-2 w-2 rounded-sm" style={{ backgroundColor: COHORT1_ACCENT }} aria-hidden="true" />
                      H1 ({result.cohort1.shortName}) {(pp.ppH1 * 100).toFixed(1)}%
                    </span>
                    <span style={{ color: COHORT2_ACCENT }}>
                      <span className="mr-1 inline-block h-2 w-2 rounded-sm" style={{ backgroundColor: COHORT2_ACCENT }} aria-hidden="true" />
                      H2 ({result.cohort2.shortName}) {(pp.ppH2 * 100).toFixed(1)}%
                    </span>
                    <span className="text-[#92400e]">
                      <span className="mr-1 inline-block h-2 w-2 rounded-sm" style={{ backgroundColor: SECONDARY_WARN_COLOR }} aria-hidden="true" />
                      H3 (distinct) {(pp.ppH3 * 100).toFixed(1)}%
                    </span>
                    <span className="font-semibold" style={{ color: JOINT_CS_COLOR }}>
                      <span className="mr-1 inline-block h-2 w-2 rounded-sm" style={{ backgroundColor: JOINT_CS_COLOR }} aria-hidden="true" />
                      H4 (shared) {(pp.ppH4 * 100).toFixed(1)}%
                    </span>
                  </span>
                  {researcherSummary?.conditionalH4GivenBoth !== null && researcherSummary?.conditionalH4GivenBoth !== undefined ? (
                    <span className="font-mono text-[11px] font-semibold text-foreground">
                      PP_H4 / (PP_H3 + PP_H4) = {(researcherSummary.conditionalH4GivenBoth * 100).toFixed(1)}%
                    </span>
                  ) : null}
                </div>
              </div>

              <div className={styles.colocMetricsGrid}>
                <div className={styles.kpiCard}>
                  <div className={styles.kpiLabel}>Posterior PP_H4 (Shared)</div>
                  <div className={styles.kpiValue}>{(pp.ppH4 * 100).toFixed(1)}%</div>
                  <div className={styles.kpiSub}>
                    PP_H3 (distinct): {(pp.ppH3 * 100).toFixed(1)}% ·{" "}
                    {result.coloc.priorRobustH4 ? "Wallace prior-robust" : "Prior-sensitive"}
                  </div>
                </div>

                <div className={styles.kpiCard}>
                  <div className={styles.kpiLabel}>95% Credible-Set Narrowing</div>
                  <div className={styles.kpiValue}>
                    {result.coloc.jointCsSize} joint {result.coloc.jointCsSize === 1 ? "SNP" : "SNPs"}
                  </div>
                  <div className={styles.kpiSub}>
                    {result.cohort1.shortName}: {result.coloc.cohort1Cs?.csSize ?? 0} ·{" "}
                    {result.cohort2.shortName}: {result.coloc.cohort2Cs?.csSize ?? 0}
                    {result.coloc.csNarrowingFactor.vsMinSingleCs !== null
                      ? ` (${result.coloc.csNarrowingFactor.vsMinSingleCs}× vs smaller single CS)`
                      : ""}
                    {researcherSummary?.topJointR2_1 !== null || researcherSummary?.topJointR2_2 !== null
                      ? ` · top CS r² to lead: ${
                          researcherSummary?.topJointR2_1 !== null && researcherSummary?.topJointR2_1 !== undefined
                            ? researcherSummary.topJointR2_1.toFixed(2)
                            : NO_VALUE
                        } / ${
                          researcherSummary?.topJointR2_2 !== null && researcherSummary?.topJointR2_2 !== undefined
                            ? researcherSummary.topJointR2_2.toFixed(2)
                            : NO_VALUE
                        }`
                      : ""}
                  </div>
                </div>

                <div className={styles.kpiCard}>
                  <div className={styles.kpiLabel}>CS Intersection Coverage Gate</div>
                  <div className={styles.kpiValue}>
                    {((result.coloc.cohort1Cs?.retainedFraction ?? 0) * 100).toFixed(0)}% /{" "}
                    {((result.coloc.cohort2Cs?.retainedFraction ?? 0) * 100).toFixed(0)}%
                  </div>
                  <div className={styles.kpiSub}>
                    {result.coloc.harmonization.intersectionSnps.toLocaleString("en-US")} harmonized SNPs (≥80% required)
                  </div>
                </div>

                <div className={styles.kpiCard}>
                  <div className={styles.kpiLabel}>Governance &amp; Diagnostics</div>
                  <div className={styles.kpiValue}>
                    {result.coloc.flags.length === 0 ? "All gates passed" : `${result.coloc.flags.length} flag(s)`}
                  </div>
                  <div className={styles.kpiSub}>
                    {result.coloc.flags.length > 0
                      ? result.coloc.flags.join(", ")
                      : "No SPA discordance or multi-signal conflict"}
                  </div>
                </div>
              </div>

              {result.coloc.spaDiscordance.flagged ||
              result.coloc.multiSignalWarnings.length > 0 ||
              result.coloc.flags.includes("OVERLAP_OVERRIDE_ACTIVE") ||
              result.coloc.flags.includes("LOCAL_OVERLAP_UNVERIFIED") ||
              result.coloc.flags.includes("H1_H2_NULL_COVERAGE_EXEMPT") ||
              result.coloc.flags.includes("LD_UNAVAILABLE_MULTI_SIGNAL_UNCHECKED") ||
              (result.coloc.pvalClampedRecovered?.cohort1 ?? 0) > 0 ||
              (result.coloc.pvalClampedRecovered?.cohort2 ?? 0) > 0 ||
              result.cohort1.liftover !== null ||
              result.cohort2.liftover !== null ||
              result.coloc.cohort1SdY !== null ||
              result.coloc.cohort2SdY !== null ? (
                <div
                  className="space-y-1.5 rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-xs text-foreground"
                  role="region"
                  aria-label="Colocalization statistical diagnostics"
                >
                  {result.coloc.flags.includes("OVERLAP_OVERRIDE_ACTIVE") ? (
                    <p className="text-[#7c2d12]">
                      <strong>OVERLAP_OVERRIDE_ACTIVE:</strong> Sample overlap fail-closed blocking was
                      explicitly overridden for diagnostic inspection. Shared participants violate{" "}
                      <code>coloc.abf</code> independence and may inflate <code>PP_H4</code>.
                    </p>
                  ) : null}
                  {result.coloc.flags.includes("LOCAL_OVERLAP_UNVERIFIED") ? (
                    <p className="text-amber-800">
                      <strong>LOCAL_OVERLAP_UNVERIFIED:</strong> Mounted local dataset metadata does not
                      declare <code>declaredDisjointPublic</code> or <code>overlapGroups</code>; verify
                      participant independence from the public partner before interpreting{" "}
                      <code>PP_H4</code>.
                    </p>
                  ) : null}
                  {result.coloc.flags.includes("H1_H2_NULL_COVERAGE_EXEMPT") ? (
                    <p className="text-muted-foreground">
                      <strong className="text-foreground">H1_H2_NULL_COVERAGE_EXEMPT:</strong>{" "}
                      A verifiably flat/null cohort (M-normalized null-flatness posterior &lt; 0.25 and no
                      dropped suggestive variant at p &lt; 10⁻⁵) was exempted from the ≥80% uniform
                      credible-set gate for unshared/ambiguous resolution.
                    </p>
                  ) : null}
                  {result.coloc.flags.includes("LD_UNAVAILABLE_MULTI_SIGNAL_UNCHECKED") ? (
                    <p className="text-muted-foreground">
                      <strong className="text-foreground">LD_UNAVAILABLE_MULTI_SIGNAL_UNCHECKED:</strong>{" "}
                      1000 Genomes reference LD was unavailable or empty for at least one cohort (
                      {result.cohort1.shortName}: {result.cohort1.ldStatus}; {result.cohort2.shortName}:{" "}
                      {result.cohort2.ldStatus}); secondary-signal LD checks were not evaluated.
                    </p>
                  ) : null}
                  {result.coloc.spaDiscordance.flagged ? (
                    <p className="text-[#7c2d12]">
                      <strong>
                        {result.coloc.flags.includes("SPA_DISCORDANCE")
                          ? "SPA_DISCORDANCE:"
                          : "QUANT_PVAL_DISCORDANCE:"}
                      </strong>{" "}
                      Max |Δ−log₁₀p| ={" "}
                      {result.coloc.spaDiscordance.maxAbsMlogpDiff.toFixed(2)} across{" "}
                      {result.coloc.spaDiscordance.discordantSnps.length} SNP(s) (Wald PP_H4{" "}
                      {(pp.ppH4 * 100).toFixed(1)}% vs effective-variance PP_H4{" "}
                      {result.coloc.spaDiscordance.sensitivityPosteriors
                        ? `${(result.coloc.spaDiscordance.sensitivityPosteriors.ppH4 * 100).toFixed(1)}%`
                        : NO_VALUE}
                      {result.coloc.spaDiscordance.verdictChanged
                        ? " — verdict changed under SPA sensitivity check"
                        : " — verdict robust"}
                      ).
                    </p>
                  ) : null}

                  {result.coloc.multiSignalWarnings.map((warn) => {
                    const cohortName =
                      warn.cohort === 1 ? result.cohort1.shortName : result.cohort2.shortName;
                    return (
                      <p key={`multi-${warn.cohort}-${warn.secondaryVariantId}`} className="text-[#7c2d12]">
                        <strong>MULTI_SIGNAL_WARNING ({cohortName}):</strong> Independent secondary signal{" "}
                        <span className="font-mono">{warn.secondaryVariantId}</span> (
                        {warn.usedSignedLd && typeof warn.rToLead === "number"
                          ? `r = ${warn.rToLead.toFixed(3)}, `
                          : ""}
                        r² = {warn.r2ToLead.toFixed(3)}
                        {typeof warn.conditionalZ === "number"
                          ? `, Z_cond = ${warn.conditionalZ.toFixed(2)}`
                          : ""}
                        , −log₁₀p = {warn.secondaryMlogp.toFixed(1)}) alongside lead{" "}
                        <span className="font-mono">{warn.leadVariantId}</span>; single-causal-variant{" "}
                        <code>coloc.abf</code> assumption may be violated.
                      </p>
                    );
                  })}

                  {researcherSummary?.focalWindowSuggestionKb ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <span className="text-[11px] text-[#7c2d12]">
                        {researcherSummary.focalWindowReason}
                      </span>
                      <button
                        type="button"
                        className={styles.exportBtn}
                        disabled={loading}
                        onClick={() => {
                          const targetKb = researcherSummary.focalWindowSuggestionKb as WindowKbOption;
                          setWindowKb(targetKb);
                          void runLiveColoc({ windowKb: targetKb });
                        }}
                      >
                        Re-run in {researcherSummary.focalWindowSuggestionKb} kb focal window
                      </button>
                    </div>
                  ) : null}

                  {result.cohort1.liftover || result.cohort2.liftover ? (
                    <p className="text-muted-foreground">
                      <strong className="text-foreground">Cross-build liftover:</strong>{" "}
                      {[
                        result.cohort1.liftover
                          ? `${result.cohort1.shortName} (${result.cohort1.liftover.fromBuild} → ${result.cohort1.liftover.toBuild}: ${result.cohort1.liftover.liftedSnps}/${result.cohort1.liftover.attemptedSnps} lifted, ${result.cohort1.liftover.unmappedSnps} unmapped, ${result.cohort1.liftover.minusStrandComplementedSnps} minus-strand)`
                          : null,
                        result.cohort2.liftover
                          ? `${result.cohort2.shortName} (${result.cohort2.liftover.fromBuild} → ${result.cohort2.liftover.toBuild}: ${result.cohort2.liftover.liftedSnps}/${result.cohort2.liftover.attemptedSnps} lifted, ${result.cohort2.liftover.unmappedSnps} unmapped, ${result.cohort2.liftover.minusStrandComplementedSnps} minus-strand)`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  ) : null}

                  {(result.coloc.pvalClampedRecovered?.cohort1 ?? 0) > 0 ||
                  (result.coloc.pvalClampedRecovered?.cohort2 ?? 0) > 0 ? (
                    <p className="text-muted-foreground">
                      <strong className="text-foreground">Upstream p-value clamping recovered:</strong>{" "}
                      {[
                        (result.coloc.pvalClampedRecovered?.cohort1 ?? 0) > 0
                          ? `${result.cohort1.shortName}: ${result.coloc.pvalClampedRecovered!.cohort1} variant(s)`
                          : null,
                        (result.coloc.pvalClampedRecovered?.cohort2 ?? 0) > 0
                          ? `${result.cohort2.shortName}: ${result.coloc.pvalClampedRecovered!.cohort2} variant(s)`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}{" "}
                      clamped at upstream p-value ceiling; unclamped Wald −log₁₀(p) from |β/SE| used for LD lead selection, multi-signal screening, and plotting.
                    </p>
                  ) : null}

                  {result.coloc.cohort1SdY !== null || result.coloc.cohort2SdY !== null ? (
                    <p className="text-muted-foreground">
                      <strong className="text-foreground">Empirical sdY.est (quantitative):</strong>{" "}
                      {[
                        result.coloc.cohort1SdY !== null
                          ? `${result.cohort1.shortName} sdY = ${result.coloc.cohort1SdY.toFixed(3)}`
                          : null,
                        result.coloc.cohort2SdY !== null
                          ? `${result.cohort2.shortName} sdY = ${result.coloc.cohort2SdY.toFixed(3)}`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  ) : null}
                </div>
              ) : null}

              {/* Dual-Panel Synchronized Analytical Figure: Mirrored Regional + LocusCompare */}
              <ColocAnalyticalFigure
                response={result}
                hoveredId={hoveredVariantId}
                pinnedId={pinnedVariantId}
                onHover={setHoveredVariantId}
                onPin={setPinnedVariantId}
              />

              {result.coloc.priorSensitivity.length > 0 ? (
                <div className={styles.colocSubGrid}>
                  <div className="min-w-0">
                    <h3 className="mb-1.5 text-xs font-bold uppercase tracking-[0.04em] text-muted-foreground">
                      Wallace (2020) Prior Sensitivity Sweep (p₁ = p₂ = 10⁻⁴)
                    </h3>
                    <div className={styles.tableWrap}>
                      <table className={styles.colocMiniTable}>
                        <thead>
                          <tr>
                            <th scope="col">p₁₂ prior</th>
                            <th scope="col">H0–H4</th>
                            <th scope="col">PP_H3</th>
                            <th scope="col">PP_H4</th>
                          </tr>
                        </thead>
                        <tbody>
                          {result.coloc.priorSensitivity.map((pt) => {
                            const isDefault = Math.abs(pt.p12 - result.coloc!.priors.p12) < 1e-12;
                            return (
                              <tr
                                key={pt.p12}
                                className={isDefault ? "bg-[#f6f4fc]" : undefined}
                              >
                                <td className="font-mono">
                                  {pt.p12.toExponential(0)}
                                  {isDefault ? <span className="ml-1 text-[10px] text-[#584199]">★</span> : null}
                                </td>
                                <td className="w-[84px]">
                                  <div className="flex h-2 w-full overflow-hidden rounded-sm bg-[#ece9f4]" aria-hidden="true">
                                    <div style={{ width: `${(pt.ppH0 * 100).toFixed(1)}%`, backgroundColor: "#cbd5e1" }} />
                                    <div style={{ width: `${(pt.ppH1 * 100).toFixed(1)}%`, backgroundColor: COHORT1_ACCENT }} />
                                    <div style={{ width: `${(pt.ppH2 * 100).toFixed(1)}%`, backgroundColor: COHORT2_ACCENT }} />
                                    <div style={{ width: `${(pt.ppH3 * 100).toFixed(1)}%`, backgroundColor: SECONDARY_WARN_COLOR }} />
                                    <div style={{ width: `${(pt.ppH4 * 100).toFixed(1)}%`, backgroundColor: JOINT_CS_COLOR }} />
                                  </div>
                                </td>
                                <td className="font-mono">{pt.ppH3.toFixed(3)}</td>
                                <td className="font-mono font-semibold">{pt.ppH4.toFixed(3)}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className="min-w-0">
                    <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-xs font-bold uppercase tracking-[0.04em] text-muted-foreground">
                        Top Joint 95% Credible-Set Variants — Conditional PIP P(SNP | H4)
                      </h3>
                      {jointCs.length > 6 ? (
                        <button
                          type="button"
                          className="text-[11px] font-semibold text-[#584199] underline"
                          onClick={toggleShowAllCs}
                        >
                          {showAllCs ? "Show top 6" : `Show all ${jointCs.length} CS variants`}
                        </button>
                      ) : null}
                    </div>
                    <p className="mb-1.5 text-[11px] leading-snug text-muted-foreground">
                      Conditional PIP (<code>P(SNP | H4)</code>) assumes a single shared causal variant (<code>H4</code>) ·{" "}
                      PP_H4 = {(pp.ppH4 * 100).toFixed(1)}% ·{" "}
                      {result.coloc.priorRobustH4
                        ? "Prior-robust across p₁₂ sweep"
                        : "Prior-sensitive across p₁₂ sweep"}
                      {result.coloc.multiSignalWarnings.length > 0 ? (
                        <span className="font-semibold text-[#7c2d12]">
                          {" "}· MULTI_SIGNAL_WARNING active (single-causal assumption may be violated)
                        </span>
                      ) : null}
                    </p>
                    <div className={styles.tableWrap}>
                      <table className={styles.colocMiniTable}>
                        <thead>
                          <tr>
                            <th scope="col">Variant</th>
                            <th scope="col">Conditional PIP P(SNP | H4)</th>
                            <th scope="col">PIP₁ / PIP₂</th>
                            <th scope="col">β₁ / β₂</th>
                            <th scope="col">p₁ / p₂</th>
                            <th scope="col">r²₁ / r²₂</th>
                          </tr>
                        </thead>
                        <tbody>
                          {displayedCs.map((snp) => {
                            const isActive = activeInspectId === snp.variantId;
                            const sameSign =
                              typeof snp.beta1 === "number" &&
                              typeof snp.beta2 === "number" &&
                              snp.beta1 !== 0 &&
                              snp.beta2 !== 0
                                ? snp.beta1 * snp.beta2 > 0
                                : null;
                            return (
                              <tr
                                key={snp.variantId}
                                className={`${styles.colocTableRowInteractive} ${isActive ? styles.colocTableRowActive : ""}`}
                                onMouseEnter={() => setHoveredVariantId(snp.variantId)}
                                onMouseLeave={() => setHoveredVariantId(null)}
                                onClick={() =>
                                  setPinnedVariantId((prev) => (prev === snp.variantId ? null : snp.variantId))
                                }
                              >
                                <td className="font-mono">
                                  <button
                                    type="button"
                                    className="text-left font-mono font-medium text-foreground hover:text-[#584199] hover:underline"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setPinnedVariantId((prev) => (prev === snp.variantId ? null : snp.variantId));
                                    }}
                                  >
                                    {snp.rsid ?? snp.variantId}
                                  </button>
                                  <span className="ml-1 text-[10px] text-muted-foreground">
                                    {snp.ref}→{snp.alt}
                                  </span>
                                </td>
                                <td className="font-mono font-semibold">
                                  <div className="flex items-center gap-1.5">
                                    <span>{snp.pip.toFixed(3)}</span>
                                    <span
                                      className="inline-block h-1.5 w-10 overflow-hidden rounded-full bg-[#ece9f4]"
                                      aria-hidden="true"
                                    >
                                      <span
                                        className="block h-full bg-[#584199]"
                                        style={{ width: `${Math.min(100, Math.round(snp.pip * 100))}%` }}
                                      />
                                    </span>
                                  </div>
                                </td>
                                <td className="font-mono text-muted-foreground">
                                  {formatPipCompact(snp.pip1)} / {formatPipCompact(snp.pip2)}
                                </td>
                                <td className="font-mono">
                                  {formatBeta(snp.beta1 ?? null)} / {formatBeta(snp.beta2 ?? null)}
                                  {sameSign !== null ? (
                                    <span
                                      className={`ml-1 text-[10px] font-semibold ${
                                        sameSign ? "text-[#166534]" : "text-[#92400e]"
                                      }`}
                                      title={sameSign ? "Concordant effect direction" : "Opposite effect direction"}
                                    >
                                      {sameSign ? "=" : "≠"}
                                    </span>
                                  ) : null}
                                </td>
                                <td className="font-mono">
                                  {formatColocPval(snp.pval1, snp.mlogp1)} /{" "}
                                  {formatColocPval(snp.pval2, snp.mlogp2)}
                                </td>
                                <td className="font-mono text-muted-foreground">
                                  {snp.r2_1 !== null && snp.r2_1 !== undefined ? snp.r2_1.toFixed(2) : NO_VALUE} /{" "}
                                  {snp.r2_2 !== null && snp.r2_2 !== undefined ? snp.r2_2.toFixed(2) : NO_VALUE}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              ) : null}

              {/* Collapsible Harmonization, Prior & Provenance Audit Trail */}
              <details className={styles.colocAuditDetails}>
                <summary>
                  Harmonization, Prior Variance &amp; Provenance Audit (
                  {result.coloc.harmonization.intersectionSnps.toLocaleString("en-US")} overlapping SNPs ·{" "}
                  {result.coloc.harmonization.alignedSnps} aligned, {result.coloc.harmonization.flippedSnps} flipped,{" "}
                  {result.coloc.harmonization.excludedPalindromicAmbiguous +
                    result.coloc.harmonization.excludedStrandFlipSuspected +
                    result.coloc.harmonization.excludedIncompatible +
                    result.coloc.harmonization.excludedMultiallelicAmbiguous}{" "}
                  excluded)
                </summary>
                <div className={styles.colocAuditGrid}>
                  <div>
                    <div className="font-semibold text-foreground">Allele Harmonization</div>
                    <div className="mt-1 font-mono text-[10.5px] leading-relaxed">
                      Valid SNPs: {result.coloc.harmonization.cohort1ValidSnps.toLocaleString("en-US")} /{" "}
                      {result.coloc.harmonization.cohort2ValidSnps.toLocaleString("en-US")}
                      <br />
                      Aligned: {result.coloc.harmonization.alignedSnps} · Flipped: {result.coloc.harmonization.flippedSnps} ·
                      Strand-flipped: {result.coloc.harmonization.strandFlippedSnps}
                      <br />
                      Excluded — palindromic amb: {result.coloc.harmonization.excludedPalindromicAmbiguous}, strand-flip:{" "}
                      {result.coloc.harmonization.excludedStrandFlipSuspected}, incompatible:{" "}
                      {result.coloc.harmonization.excludedIncompatible}, multiallelic:{" "}
                      {result.coloc.harmonization.excludedMultiallelicAmbiguous}
                    </div>
                  </div>
                  <div>
                    <div className="font-semibold text-foreground">Wakefield Priors &amp; LD Reference</div>
                    <div className="mt-1 font-mono text-[10.5px] leading-relaxed">
                      W₁ = {result.coloc.cohort1PriorVar !== null ? result.coloc.cohort1PriorVar.toFixed(5) : NO_VALUE} · W₂ ={" "}
                      {result.coloc.cohort2PriorVar !== null ? result.coloc.cohort2PriorVar.toFixed(5) : NO_VALUE}
                      <br />
                      p₁ = {result.coloc.priors.p1.toExponential(0)}, p₂ = {result.coloc.priors.p2.toExponential(0)}, p₁₂ ={" "}
                      {result.coloc.priors.p12.toExponential(0)}
                      <br />
                      LD matched: {result.cohort1.shortName} {result.cohort1.ldMatchedSnps} ({result.cohort1.ldPopulation},{" "}
                      {result.cohort1.ldStatus}) · {result.cohort2.shortName} {result.cohort2.ldMatchedSnps} (
                      {result.cohort2.ldPopulation}, {result.cohort2.ldStatus})
                    </div>
                  </div>
                  <div>
                    <div className="font-semibold text-foreground">Credible-Set &amp; Provenance Summary</div>
                    <div className="mt-1 font-mono text-[10.5px] leading-relaxed">
                      Lead 1: {result.cohort1.ldRefVariantId ?? result.coloc.cohort1Cs?.leadVariantId ?? NO_VALUE}
                      <br />
                      Lead 2: {result.cohort2.ldRefVariantId ?? result.coloc.cohort2Cs?.leadVariantId ?? NO_VALUE}
                      <br />
                      Snapshot: {result.snapshotId} · Receipts: {result.sources.length}
                    </div>
                  </div>
                </div>
              </details>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
