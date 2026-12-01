import { formatDelimitedRecord, type DelimitedRow } from "@/features/visualizations-next/export/delimited";
import { isCodingGene } from "@/features/regional-page/gene-layout";
import type { TransferabilityClassification } from "@/lib/genomics/transferability";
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
  type MirrorCalloutAnnotation,
  type MirrorRenderedPoint,
  type MirrorYScale,
} from "./mirror-plot-geometry";

export const COLOC_POSTERIOR_CONDITIONING =
  "P(SNP | H4) — conditional on a single shared causal variant (H4)";

export const COLOC_CS_EXPORT_COLUMNS = [
  "snapshot_id",
  "target_build",
  "dataset1",
  "trait1",
  "dataset2",
  "trait2",
  "variant_id",
  "chrom",
  "pos",
  "ref",
  "alt",
  "rsid",
  "snp_pp_h4",
  "cum_pip",
  "pip1",
  "pip2",
  "beta1",
  "se1",
  "pval1",
  "mlogp1",
  "r2_1",
  "beta2",
  "se2",
  "pval2",
  "mlogp2",
  "r2_2",
  "pp_h4",
  "prior_robust_h4",
  "multi_signal_warning",
  "posterior_conditioning",
] as const;

export function buildColocTsvDocument(response: ColocApiResponse): string {
  const cs = response.coloc?.jointCs ?? [];
  const ppH4 = response.coloc?.posteriors?.ppH4 ?? null;
  const priorRobustH4 = response.coloc?.priorRobustH4 ?? false;
  const multiSignalWarning = (response.coloc?.multiSignalWarnings.length ?? 0) > 0;
  const lines: string[] = [formatDelimitedRecord(COLOC_CS_EXPORT_COLUMNS, null, "\t")];
  for (const entry of cs) {
    const row: DelimitedRow = {
      snapshot_id: response.snapshotId,
      target_build: response.targetBuild,
      dataset1: response.cohort1.datasetId,
      trait1: response.cohort1.phenocode,
      dataset2: response.cohort2.datasetId,
      trait2: response.cohort2.phenocode,
      variant_id: entry.variantId,
      chrom: entry.chrom,
      pos: entry.pos,
      ref: entry.ref,
      alt: entry.alt,
      rsid: entry.rsid,
      snp_pp_h4: entry.pip,
      cum_pip: entry.cumPip,
      pip1: entry.pip1 ?? null,
      pip2: entry.pip2 ?? null,
      beta1: entry.beta1 ?? null,
      se1: entry.se1 ?? null,
      pval1: entry.pval1 ?? null,
      mlogp1: entry.mlogp1 ?? null,
      r2_1: entry.r2_1 ?? null,
      beta2: entry.beta2 ?? null,
      se2: entry.se2 ?? null,
      pval2: entry.pval2 ?? null,
      mlogp2: entry.mlogp2 ?? null,
      r2_2: entry.r2_2 ?? null,
      pp_h4: ppH4,
      prior_robust_h4: priorRobustH4 ? "true" : "false",
      multi_signal_warning: multiSignalWarning ? "true" : "false",
      posterior_conditioning: COLOC_POSTERIOR_CONDITIONING,
    };
    lines.push(formatDelimitedRecord(COLOC_CS_EXPORT_COLUMNS, row, "\t"));
  }
  return lines.join("");
}

export function buildColocJsonDocument(
  response: ColocApiResponse,
  transferability: TransferabilityClassification | null,
): string {
  return `${JSON.stringify(
    {
      ...response,
      modelAssumption: "single_shared_causal_variant_conditional",
      posteriorConditioning: COLOC_POSTERIOR_CONDITIONING,
      transferability,
      exportedAt: new Date().toISOString(),
    },
    null,
    2,
  )}\n`;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function renderHalfAxisSvg(
  scale: MirrorYScale,
  plotLeft: number,
  plotRight: number,
): string[] {
  const out: string[] = [];
  if (scale.active) {
    const bandTop = scale.breakMidY - scale.breakGap;
    const bandBot = scale.breakMidY + scale.breakGap;
    const spineMin = Math.min(scale.baselineY, scale.outerY);
    const spineMax = Math.max(scale.baselineY, scale.outerY);
    out.push(
      `<line x1="${plotLeft}" y1="${spineMin.toFixed(1)}" x2="${plotLeft}" y2="${bandTop.toFixed(1)}" stroke="#9ca3af" stroke-width="1" />`,
      `<line x1="${plotLeft}" y1="${bandBot.toFixed(1)}" x2="${plotLeft}" y2="${spineMax.toFixed(1)}" stroke="#9ca3af" stroke-width="1" />`,
      `<rect x="${plotLeft}" y="${bandTop.toFixed(1)}" width="${(plotRight - plotLeft).toFixed(1)}" height="${(scale.breakGap * 2).toFixed(1)}" fill="#f8fafc" fill-opacity="0.85" />`,
      `<line x1="${plotLeft}" y1="${bandTop.toFixed(1)}" x2="${plotRight}" y2="${bandTop.toFixed(1)}" stroke="#cbd5e1" stroke-width="0.7" stroke-dasharray="3 3" />`,
      `<line x1="${plotLeft}" y1="${bandBot.toFixed(1)}" x2="${plotRight}" y2="${bandBot.toFixed(1)}" stroke="#cbd5e1" stroke-width="0.7" stroke-dasharray="3 3" />`,
      `<line x1="${(plotLeft - 4).toFixed(1)}" y1="${(bandTop + 2).toFixed(1)}" x2="${(plotLeft + 4).toFixed(1)}" y2="${(bandTop - 2).toFixed(1)}" stroke="#64748b" stroke-width="1.1" />`,
      `<line x1="${(plotLeft - 4).toFixed(1)}" y1="${(bandBot + 2).toFixed(1)}" x2="${(plotLeft + 4).toFixed(1)}" y2="${(bandBot - 2).toFixed(1)}" stroke="#64748b" stroke-width="1.1" />`,
    );
  } else {
    out.push(
      `<line x1="${plotLeft}" y1="${scale.baselineY.toFixed(1)}" x2="${plotLeft}" y2="${scale.outerY.toFixed(1)}" stroke="#9ca3af" stroke-width="1" />`,
    );
  }

  for (const tick of scale.ticks) {
    const y = tick.y.toFixed(1);
    out.push(
      `<line x1="${plotLeft}" y1="${y}" x2="${plotRight}" y2="${y}" stroke="#eef0f5" stroke-width="0.8" />`,
      `<line x1="${(plotLeft - 4).toFixed(1)}" y1="${y}" x2="${plotLeft}" y2="${y}" stroke="#9ca3af" stroke-width="0.9" />`,
      `<text x="${(plotLeft - 7).toFixed(1)}" y="${(tick.y + 3).toFixed(1)}" text-anchor="end" font-family="ui-monospace, monospace" font-size="9.2" fill="#4b5563">${escapeXml(tick.label)}</text>`,
    );
  }
  return out;
}

function renderPointSvg(pt: MirrorRenderedPoint, isTop: boolean): string {
  const x = pt.x.toFixed(1);
  const y = pt.y.toFixed(1);
  if (pt.isLead && pt.inJointCs) {
    return (
      `<polygon points="${diamondPoints(pt.x, pt.y, pt.radius + 1.8)}" fill="none" stroke="${JOINT_CS_COLOR}" stroke-width="1.1" stroke-opacity="0.7" />` +
      `<polygon points="${diamondPoints(pt.x, pt.y, pt.radius)}" fill="${JOINT_CS_COLOR}" stroke="#ffffff" stroke-width="1.3" />`
    );
  }
  if (pt.isLead) {
    return `<polygon points="${diamondPoints(pt.x, pt.y, pt.radius)}" fill="${LD_REFERENCE_COLOR}" stroke="#ffffff" stroke-width="1.2" />`;
  }
  if (pt.inJointCs) {
    return `<circle cx="${x}" cy="${y}" r="${pt.radius.toFixed(1)}" fill="${JOINT_CS_COLOR}" stroke="#ffffff" stroke-width="1.2" />`;
  }
  if (pt.isSecondarySignal) {
    return `<polygon points="${trianglePoints(pt.x, pt.y, pt.radius, isTop)}" fill="${SECONDARY_WARN_COLOR}" stroke="#ffffff" stroke-width="1.1" />`;
  }
  if (pt.inSingleCs) {
    return (
      `<circle cx="${x}" cy="${y}" r="${(pt.radius + 1.6).toFixed(1)}" fill="none" stroke="#1b1826" stroke-width="0.9" stroke-opacity="0.75" />` +
      `<circle cx="${x}" cy="${y}" r="${pt.radius.toFixed(1)}" fill="${pt.color}" fill-opacity="${pt.opacity.toFixed(2)}" />`
    );
  }
  return `<circle cx="${x}" cy="${y}" r="${pt.radius.toFixed(1)}" fill="${pt.color}" fill-opacity="${pt.opacity.toFixed(2)}" />`;
}

function renderCalloutSvg(ann: MirrorCalloutAnnotation): string {
  const color =
    ann.tone === "cs" ? JOINT_CS_COLOR : ann.tone === "lead" ? LD_REFERENCE_COLOR : "#92400e";
  const text = ann.sublabel ? `${ann.label} (${ann.sublabel})` : ann.label;
  return (
    `<line x1="${ann.x.toFixed(1)}" y1="${ann.y.toFixed(1)}" x2="${ann.labelX.toFixed(1)}" y2="${(ann.labelY - 3).toFixed(1)}" stroke="${color}" stroke-width="0.75" stroke-opacity="0.65" />` +
    `<text x="${ann.labelX.toFixed(1)}" y="${ann.labelY.toFixed(1)}" text-anchor="${ann.anchor}" font-family="ui-monospace, monospace" font-size="8.8" font-weight="600" fill="${color}">${escapeXml(text)}</text>`
  );
}

/**
 * Render a publication-ready two-panel colocalization SVG figure:
 * - Panel A (Left): Mirrored regional association plot with piecewise Y-axis breaks,
 *   CVD-safe ancestry-matched 1000G LD, single-cohort CS rings, cohort lead diamonds,
 *   secondary-signal markers, peak rsID callouts, Mb X-axis, and compact GENCODE gene track.
 * - Panel B (Right): Synchronized LocusCompare scatter (`Signed Z1 vs Z2`) with quadrant
 *   crosshairs, aligned Pearson r_Z, and Joint 95% CS highlights.
 * - Header: 5-hypothesis posterior strip (`H0..H4`), `PP_H4 / (PP_H3 + PP_H4)`, and direction check.
 */
export function buildColocMirrorSvgMarkup(response: ColocApiResponse): string {
  const leftWidth = 740;
  const rightX = 758;
  const rightWidth = 342;
  const totalWidth = rightX + rightWidth + 16;

  const model = buildMirrorPlotModel(response, {
    trackMode: "mlogp",
    width: leftWidth,
    halfHeight: 140,
    topPad: 96,
    footerPad: 42,
  });
  const lcHeight = Math.max(296, model.bottomOuterY - model.topOuterY + 54);
  const lc = buildLocusCompareModel(response, {
    mode: "signed_z",
    width: rightWidth,
    height: lcHeight,
  });
  const summary = summarizeColocForResearcher(response);

  const height = Math.max(model.height, model.topOuterY + lc.height + 44);
  const {
    plotLeft,
    plotRight,
    topOuterY,
    midY,
    bottomOuterY,
    xAxisY,
    xTickLabelY,
    xAxisTitleY,
    start,
    end,
    mapX,
    topScale,
    bottomScale,
    gwsY1,
    gwsY2,
    xTicks,
    topPoints,
    bottomPoints,
    topAnnotations,
    bottomAnnotations,
    geneTrack,
  } = model;

  const title = `Cross-Build Colocalization — ${response.cohort1.shortName} (${response.cohort1.phenocode}) vs ${response.cohort2.shortName} (${response.cohort2.phenocode})`;
  const pp = response.coloc?.posteriors;
  const multiWarnSuffix =
    (response.coloc?.multiSignalWarnings.length ?? 0) > 0 ? " · MULTI_SIGNAL_WARNING" : "";
  const robustLabel = response.coloc?.priorRobustH4 ? "prior-robust" : "prior-sensitive";
  const condRatioText =
    summary.conditionalH4GivenBoth !== null
      ? ` · H4/(H3+H4)=${(summary.conditionalH4GivenBoth * 100).toFixed(1)}%`
      : "";
  const dirText =
    summary.directionStatus === "concordant"
      ? " · β1·β2>0 concordant"
      : summary.directionStatus === "opposite"
        ? " · β1·β2<0 opposite"
        : "";
  const subtitle = pp
    ? `PP_H4=${pp.ppH4.toFixed(3)} (${robustLabel}) · PP_H3=${pp.ppH3.toFixed(3)}${condRatioText} · Joint 95% CS [P(SNP|H4)]=${response.coloc?.jointCsSize ?? 0} SNPs${dirText}${multiWarnSuffix} · ${response.targetBuild} chr${response.window.chrom}:${start.toLocaleString("en-US")}-${end.toLocaleString("en-US")}`
    : `${response.targetBuild} chr${response.window.chrom}:${start.toLocaleString("en-US")}-${end.toLocaleString("en-US")}`;

  const clamp1 = response.coloc?.pvalClampedRecovered?.cohort1 ?? 0;
  const clamp2 = response.coloc?.pvalClampedRecovered?.cohort2 ?? 0;
  const c1Label = `▲ ${response.cohort1.shortName} (${response.cohort1.phenocode}) · ${response.cohort1.ldPopulation} LD · peak −log10(p)=${topScale.strongest.toFixed(1)}${clamp1 > 0 ? " (Wald-recovered)" : ""}`;
  const c2Label = `▼ ${response.cohort2.shortName} (${response.cohort2.phenocode}) · ${response.cohort2.ldPopulation} LD · peak −log10(p)=${bottomScale.strongest.toFixed(1)}${clamp2 > 0 ? " (Wald-recovered)" : ""}`;

  const clipId = "coloc-mirror-clip";
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalWidth} ${height}" width="${totalWidth}" height="${height}" role="img" aria-label="${escapeXml(title)}">`,
    `<title>${escapeXml(title)}</title>`,
    `<defs><clipPath id="${clipId}"><rect x="${plotLeft}" y="${(topOuterY - 8).toFixed(1)}" width="${(plotRight - plotLeft).toFixed(1)}" height="${(bottomOuterY - topOuterY + 16).toFixed(1)}" /></clipPath></defs>`,
    `<rect x="0" y="0" width="${totalWidth}" height="${height}" fill="#ffffff" />`,
    `<text x="${plotLeft}" y="22" font-family="system-ui, -apple-system, sans-serif" font-size="14" font-weight="700" fill="#1b1826">${escapeXml(title)}</text>`,
    `<text x="${plotLeft}" y="39" font-family="ui-monospace, monospace" font-size="10" fill="#4b5563">${escapeXml(subtitle)}</text>`,
  ];

  // Inline 5-hypothesis posterior strip (H0..H4)
  if (pp) {
    const barX = plotLeft;
    const barY = 48;
    const barW = totalWidth - plotLeft - 18;
    const segs: readonly { key: string; val: number; color: string }[] = [
      { key: "H0", val: pp.ppH0, color: "#cbd5e1" },
      { key: "H1", val: pp.ppH1, color: COHORT1_ACCENT },
      { key: "H2", val: pp.ppH2, color: COHORT2_ACCENT },
      { key: "H3", val: pp.ppH3, color: "#d97706" },
      { key: "H4", val: pp.ppH4, color: JOINT_CS_COLOR },
    ];
    let curX = barX;
    parts.push(`<rect x="${barX}" y="${barY}" width="${barW}" height="6" rx="3" fill="#ece9f4" />`);
    for (const seg of segs) {
      const sw = Math.max(0, seg.val * barW);
      if (sw > 0.3) {
        parts.push(`<rect x="${curX.toFixed(1)}" y="${barY}" width="${sw.toFixed(1)}" height="6" fill="${seg.color}" />`);
      }
      curX += sw;
    }
    const hypText = segs.map((s) => `${s.key}=${(s.val * 100).toFixed(1)}%`).join(" · ");
    parts.push(
      `<text x="${barX}" y="${barY + 18}" font-family="ui-monospace, monospace" font-size="9.2" fill="#4b5563">${escapeXml(hypText)}</text>`,
    );
  }

  // Panel A & B headers
  parts.push(
    `<text x="${plotLeft}" y="84" font-family="system-ui, -apple-system, sans-serif" font-size="10.5" font-weight="600" fill="${COHORT1_ACCENT}">${escapeXml(c1Label)}</text>`,
    `<text x="${plotRight}" y="84" text-anchor="end" font-family="system-ui, -apple-system, sans-serif" font-size="10.5" font-weight="600" fill="${COHORT2_ACCENT}">${escapeXml(c2Label)}</text>`,
    `<text x="${rightX + lc.plotLeft}" y="84" font-family="system-ui, -apple-system, sans-serif" font-size="10.5" font-weight="700" fill="#1b1826">LocusCompare (Aligned Signed Z)${lc.pearsonRZ !== null ? ` · r=${lc.pearsonRZ.toFixed(2)}` : ""}</text>`,
  );

  // Panel A: Mirrored regional plot
  parts.push(
    `<text transform="translate(15 ${midY.toFixed(1)}) rotate(-90)" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="10.2" font-weight="600" fill="#374151">−log10(p)</text>`,
    ...renderHalfAxisSvg(topScale, plotLeft, plotRight),
    ...renderHalfAxisSvg(bottomScale, plotLeft, plotRight),
    `<line x1="${plotLeft}" y1="${midY.toFixed(1)}" x2="${plotRight}" y2="${midY.toFixed(1)}" stroke="#64748b" stroke-width="1.2" />`,
    `<text x="${(plotLeft - 7).toFixed(1)}" y="${(midY + 3.2).toFixed(1)}" text-anchor="end" font-family="ui-monospace, monospace" font-size="9.2" fill="#4b5563">0</text>`,
  );

  parts.push(`<g clip-path="url(#${clipId})">`);
  for (const pt of topPoints) {
    if (pt.zRank < 20) parts.push(renderPointSvg(pt, true));
  }
  for (const pt of bottomPoints) {
    if (pt.zRank < 20) parts.push(renderPointSvg(pt, false));
  }
  if (gwsY1 !== null && gwsY2 !== null) {
    parts.push(
      `<line x1="${plotLeft}" y1="${gwsY1.toFixed(1)}" x2="${plotRight}" y2="${gwsY1.toFixed(1)}" stroke="#dc2626" stroke-width="0.9" stroke-dasharray="4 3" stroke-opacity="0.72" />`,
      `<line x1="${plotLeft}" y1="${gwsY2.toFixed(1)}" x2="${plotRight}" y2="${gwsY2.toFixed(1)}" stroke="#dc2626" stroke-width="0.9" stroke-dasharray="4 3" stroke-opacity="0.72" />`,
      `<text x="${(plotRight - 3).toFixed(1)}" y="${(gwsY1 - 2.5).toFixed(1)}" text-anchor="end" font-family="ui-monospace, monospace" font-size="8.4" fill="#b91c1c">5e−8</text>`,
      `<text x="${(plotRight - 3).toFixed(1)}" y="${(gwsY2 + 9.5).toFixed(1)}" text-anchor="end" font-family="ui-monospace, monospace" font-size="8.4" fill="#b91c1c">5e−8</text>`,
    );
  }
  for (const pt of topPoints) {
    if (pt.zRank >= 20) parts.push(renderPointSvg(pt, true));
  }
  for (const pt of bottomPoints) {
    if (pt.zRank >= 20) parts.push(renderPointSvg(pt, false));
  }
  for (const ann of topAnnotations) parts.push(renderCalloutSvg(ann));
  for (const ann of bottomAnnotations) parts.push(renderCalloutSvg(ann));
  parts.push("</g>");

  // Panel A X-axis
  parts.push(`<line x1="${plotLeft}" y1="${xAxisY.toFixed(1)}" x2="${plotRight}" y2="${xAxisY.toFixed(1)}" stroke="#9ca3af" stroke-width="1" />`);
  for (const tick of xTicks) {
    const tx = mapX(tick.bp);
    if (tx < plotLeft - 1 || tx > plotRight + 1) continue;
    parts.push(
      `<line x1="${tx.toFixed(1)}" y1="${xAxisY.toFixed(1)}" x2="${tx.toFixed(1)}" y2="${(xAxisY + 4).toFixed(1)}" stroke="#9ca3af" stroke-width="0.9" />`,
      `<text x="${tx.toFixed(1)}" y="${xTickLabelY.toFixed(1)}" text-anchor="middle" font-family="ui-monospace, monospace" font-size="9.2" fill="#4b5563">${escapeXml(tick.label)}</text>`,
    );
  }
  parts.push(
    `<text x="${((plotLeft + plotRight) / 2).toFixed(1)}" y="${xAxisTitleY.toFixed(1)}" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="10.2" font-weight="600" fill="#374151">Chromosome ${escapeXml(response.window.chrom)} position (Mb · ${escapeXml(response.targetBuild)})</text>`,
  );

  // Panel A Gene Track
  if (geneTrack) {
    parts.push(
      `<line x1="${plotLeft}" y1="${geneTrack.top.toFixed(1)}" x2="${plotRight}" y2="${geneTrack.top.toFixed(1)}" stroke="#e5e7eb" stroke-width="0.8" />`,
      `<text x="${(plotLeft - 7).toFixed(1)}" y="${(geneTrack.top + 14).toFixed(1)}" text-anchor="end" font-family="system-ui, -apple-system, sans-serif" font-size="9.2" font-weight="600" fill="#6b7280">Genes</text>`,
    );
    for (const { gene, row, labelBp } of geneTrack.placed) {
      const rowTop = geneTrack.top + 4 + row * MIRROR_GENE_ROW_HEIGHT;
      const cy = rowTop + 6;
      const x0 = mapX(gene.start);
      const rawX1 = mapX(gene.end);
      if (rawX1 < plotLeft || x0 > plotRight) continue;
      const from = Math.max(plotLeft, x0);
      const to = Math.min(plotRight, Math.max(rawX1, x0 + 4));
      const color = gene.type === null || isCodingGene(gene) ? GENE_TRACK_COLOR : GENE_TRACK_MUTED;
      if (gene.exons.length > 0) {
        parts.push(`<line x1="${from.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${to.toFixed(1)}" y2="${cy.toFixed(1)}" stroke="${color}" stroke-width="1.2" />`);
        if (gene.strand !== null) {
          const dir = gene.strand === "-" ? -1 : 1;
          for (let ax = from + 18; ax < to - 8; ax += 38) {
            parts.push(
              `<polyline points="${(ax - 2 * dir).toFixed(1)},${(cy - 2.5).toFixed(1)} ${(ax + 2 * dir).toFixed(1)},${cy.toFixed(1)} ${(ax - 2 * dir).toFixed(1)},${(cy + 2.5).toFixed(1)}" fill="none" stroke="${color}" stroke-width="0.9" />`,
            );
          }
        }
        for (const [exStart, exEnd] of gene.exons) {
          const ex0 = mapX(exStart);
          const rawEx1 = mapX(exEnd);
          if (rawEx1 < plotLeft || ex0 > plotRight) continue;
          const e0 = Math.max(plotLeft, ex0);
          const e1 = Math.min(plotRight, Math.max(rawEx1, ex0 + 1.4));
          if (e1 > e0) {
            parts.push(`<rect x="${e0.toFixed(1)}" y="${(cy - 3).toFixed(1)}" width="${(e1 - e0).toFixed(1)}" height="6" fill="${color}" />`);
          }
        }
      } else {
        parts.push(`<rect x="${from.toFixed(1)}" y="${(cy - 2.5).toFixed(1)}" width="${Math.max(4, to - from).toFixed(1)}" height="5" rx="1" fill="${color}" fill-opacity="0.85" />`);
      }
      parts.push(
        `<text x="${mapX(labelBp).toFixed(1)}" y="${(rowTop + 19).toFixed(1)}" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="9.2" font-style="italic" fill="#34303c">${escapeXml(gene.name)}</text>`,
      );
    }
    if (geneTrack.hiddenGeneCount > 0) {
      parts.push(
        `<text x="${plotRight}" y="${(geneTrack.bottom - 2).toFixed(1)}" text-anchor="end" font-family="system-ui, -apple-system, sans-serif" font-size="8.8" fill="#6b7280">+${geneTrack.hiddenGeneCount} more gene${geneTrack.hiddenGeneCount === 1 ? "" : "s"} in window</text>`,
      );
    }
  }

  // Panel B: LocusCompare Signed Z1 vs Z2 scatter
  const lcOffsetY = topOuterY - 12;
  parts.push(`<g transform="translate(${rightX} ${lcOffsetY.toFixed(1)})">`);
  parts.push(
    `<rect x="${lc.plotLeft}" y="${lc.plotTop}" width="${(lc.plotRight - lc.plotLeft).toFixed(1)}" height="${(lc.plotBottom - lc.plotTop).toFixed(1)}" fill="#fafafc" stroke="#e2e8f0" stroke-width="1" />`,
  );
  for (const t of lc.xTicks) {
    parts.push(
      `<line x1="${t.pos.toFixed(1)}" y1="${lc.plotTop}" x2="${t.pos.toFixed(1)}" y2="${lc.plotBottom}" stroke="#eef0f5" stroke-width="0.8" />`,
      `<text x="${t.pos.toFixed(1)}" y="${(lc.plotBottom + 13).toFixed(1)}" text-anchor="middle" font-family="ui-monospace, monospace" font-size="8.8" fill="#4b5563">${escapeXml(t.label)}</text>`,
    );
  }
  for (const t of lc.yTicks) {
    parts.push(
      `<line x1="${lc.plotLeft}" y1="${t.pos.toFixed(1)}" x2="${lc.plotRight}" y2="${t.pos.toFixed(1)}" stroke="#eef0f5" stroke-width="0.8" />`,
      `<text x="${(lc.plotLeft - 6).toFixed(1)}" y="${(t.pos + 3).toFixed(1)}" text-anchor="end" font-family="ui-monospace, monospace" font-size="8.8" fill="#4b5563">${escapeXml(t.label)}</text>`,
    );
  }
  if (lc.zeroX !== null && lc.zeroY !== null) {
    parts.push(
      `<line x1="${lc.zeroX.toFixed(1)}" y1="${lc.plotTop}" x2="${lc.zeroX.toFixed(1)}" y2="${lc.plotBottom}" stroke="#94a3b8" stroke-width="0.95" stroke-dasharray="3 2" />`,
      `<line x1="${lc.plotLeft}" y1="${lc.zeroY.toFixed(1)}" x2="${lc.plotRight}" y2="${lc.zeroY.toFixed(1)}" stroke="#94a3b8" stroke-width="0.95" stroke-dasharray="3 2" />`,
    );
  }
  for (const pt of lc.points) {
    if (pt.inJointCs) {
      parts.push(
        `<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${pt.radius.toFixed(1)}" fill="${JOINT_CS_COLOR}" stroke="#ffffff" stroke-width="1.2" />`,
      );
    } else if (pt.isLead1 || pt.isLead2) {
      parts.push(
        `<polygon points="${diamondPoints(pt.x, pt.y, pt.radius)}" fill="${LD_REFERENCE_COLOR}" stroke="#ffffff" stroke-width="1.1" />`,
      );
    } else {
      parts.push(
        `<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${pt.radius.toFixed(1)}" fill="${pt.color}" fill-opacity="${pt.opacity.toFixed(2)}" />`,
      );
    }
  }
  if (lc.topJointCallout) {
    const cx = lc.topJointCallout.x;
    const cy = lc.topJointCallout.y;
    const anchor = cx > lc.plotRight - 72 ? "end" : "start";
    const lx = anchor === "end" ? cx - 7 : cx + 7;
    const ly = cy < lc.plotTop + 16 ? cy + 12 : cy - 6;
    parts.push(
      `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="${anchor}" font-family="ui-monospace, monospace" font-size="8.6" font-weight="600" fill="${JOINT_CS_COLOR}">${escapeXml(lc.topJointCallout.label)}</text>`,
    );
  }
  parts.push(
    `<text x="${((lc.plotLeft + lc.plotRight) / 2).toFixed(1)}" y="${(lc.plotBottom + 28).toFixed(1)}" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="9.5" font-weight="600" fill="${COHORT1_ACCENT}">${escapeXml(response.cohort1.shortName)} aligned Z</text>`,
    `<text transform="translate(12 ${((lc.plotTop + lc.plotBottom) / 2).toFixed(1)}) rotate(-90)" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="9.5" font-weight="600" fill="${COHORT2_ACCENT}">${escapeXml(response.cohort2.shortName)} aligned Z</text>`,
  );
  parts.push("</g>");

  // Shared CVD-safe legend & snapshot footer
  const legendY = height - 24;
  let lx = plotLeft;
  parts.push(
    `<text x="${lx}" y="${legendY}" font-family="system-ui, -apple-system, sans-serif" font-size="9.5" font-weight="600" fill="#374151">Ancestry r²:</text>`,
  );
  lx += 68;
  for (const bin of LD_BINS) {
    parts.push(
      `<circle cx="${lx}" cy="${legendY - 3}" r="3.1" fill="${bin.color}" />`,
      `<text x="${lx + 6}" y="${legendY}" font-family="ui-monospace, monospace" font-size="8.8" fill="#4b5563">${escapeXml(bin.label)}</text>`,
    );
    lx += 56;
  }
  parts.push(
    `<circle cx="${lx}" cy="${legendY - 3}" r="2.9" fill="${LD_NO_DATA_COLOR}" />`,
    `<text x="${lx + 6}" y="${legendY}" font-family="system-ui, -apple-system, sans-serif" font-size="8.8" fill="#4b5563">No LD</text>`,
  );
  lx += 46;
  parts.push(
    `<polygon points="${diamondPoints(lx, legendY - 3, 4.1)}" fill="${LD_REFERENCE_COLOR}" stroke="#ffffff" stroke-width="0.8" />`,
    `<text x="${lx + 7}" y="${legendY}" font-family="system-ui, -apple-system, sans-serif" font-size="8.8" fill="#4b5563">Cohort lead</text>`,
  );
  lx += 72;
  parts.push(
    `<circle cx="${lx}" cy="${legendY - 3}" r="3.6" fill="none" stroke="#1b1826" stroke-width="1" />`,
    `<text x="${lx + 7}" y="${legendY}" font-family="system-ui, -apple-system, sans-serif" font-size="8.8" fill="#4b5563">Single-cohort CS</text>`,
  );
  lx += 94;
  parts.push(
    `<circle cx="${lx}" cy="${legendY - 3}" r="4.0" fill="${JOINT_CS_COLOR}" stroke="#ffffff" stroke-width="0.9" />`,
    `<text x="${lx + 7}" y="${legendY}" font-family="system-ui, -apple-system, sans-serif" font-size="8.8" fill="#4b5563">Joint 95% CS</text>`,
  );
  lx += 82;
  parts.push(
    `<polygon points="${trianglePoints(lx, legendY - 3, 4.1, true)}" fill="${SECONDARY_WARN_COLOR}" stroke="#ffffff" stroke-width="0.8" />`,
    `<text x="${lx + 7}" y="${legendY}" font-family="system-ui, -apple-system, sans-serif" font-size="8.8" fill="#4b5563">2° signal</text>`,
  );

  parts.push(
    `<text x="${plotLeft}" y="${height - 7}" font-family="ui-monospace, monospace" font-size="8.8" fill="#6b7280">PheMesh · Snapshot ${escapeXml(response.snapshotId)} · Dashed red = p=5e−8 · // = compressed upper axis (&gt;20) · Signed Z aligned to shared effect allele</text>`,
    "</svg>",
  );
  return parts.join("\n");
}
