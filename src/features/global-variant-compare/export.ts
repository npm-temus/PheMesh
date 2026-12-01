import {
  formatBeta,
  formatCount,
  formatFreq,
  formatOddsRatio,
  formatOddsRatioValue,
  formatPShort,
  MINUS,
  NO_VALUE,
} from "@/features/variant-page/format";
import { formatDelimitedRecord, type DelimitedRow } from "@/features/visualizations-next/export/delimited";
import { DATASET_ANCESTRY_GROUPS, DATASETS } from "@/lib/datasets";
import { effectScaleLabel, type AlleleOrientation } from "@/lib/genomics/allele-alignment";
import type { HierarchicalHeterogeneityResult } from "@/lib/genomics/heterogeneity";
import type { ReleaseKind, SourceReceipt } from "@/lib/pheweb/provenance-types";
import type { CohortLiftoverInfo, CohortVariantResult, ParsedCompareQuery } from "./contracts";
import {
  ANCESTRY_COLOR,
  cohortAncestryText,
  type AlignedForestRow,
  type ComparePlotMetric,
  type GlobalCompareFilters,
  type GlobalCompareSummary,
  type GlobalForestScale,
  type ScaleAxisPartition,
} from "./model";
import { compareQueryText } from "./query";

export const GLOBAL_COMPARE_EXPORT_COLUMNS = [
  "query",
  "target_ref",
  "target_alt",
  "effect_allele",
  "dataset_id",
  "dataset_name",
  "ancestry_group",
  "genome_build",
  "api_contract",
  "release_id",
  "resolution_method",
  "lifted_from_build",
  "lifted_source_variant_id",
  "source_variant_id",
  "source_ref",
  "source_alt",
  "alignment_status",
  "palindromic_snv",
  "strand_flip_suspected",
  "sign_multiplier",
  "phenocode",
  "phenotype_label",
  "stratum",
  "effect_scale",
  "plot_axis_group",
  "raw_beta",
  "aligned_beta",
  "se",
  "ci95_low",
  "ci95_high",
  "aligned_or",
  "or_ci95_low",
  "or_ci95_high",
  "pval",
  "raw_af",
  "aligned_eaf",
  "num_samples",
  "num_cases",
  "num_controls",
  "retrieved_at",
  "snapshot_id",
] as const;

export function buildDelimitedCompareRows(input: {
  readonly query: ParsedCompareQuery;
  readonly targetOrientation: AlleleOrientation | null;
  readonly rows: readonly AlignedForestRow[];
  readonly snapshotId: string | null;
}): DelimitedRow[] {
  const queryText = compareQueryText(input.query);
  return input.rows.map((row) => ({
    query: queryText,
    target_ref: input.targetOrientation?.ref ?? row.aligned.targetRef,
    target_alt: input.targetOrientation?.alt ?? row.aligned.targetAlt,
    effect_allele: input.targetOrientation?.alt ?? row.aligned.targetAlt,
    dataset_id: row.cohort.datasetId,
    dataset_name: row.cohort.datasetName,
    ancestry_group: cohortAncestryText(row.cohort.ancestryGroup),
    genome_build: row.cohort.genomeBuild,
    api_contract: row.cohort.apiLabel,
    release_id: row.cohort.releaseId ?? null,
    resolution_method: row.cohort.resolutionMethod ?? null,
    lifted_from_build: row.cohort.liftover?.fromBuild ?? null,
    lifted_source_variant_id: row.cohort.liftover?.sourceVariantId ?? null,
    source_variant_id: row.cohort.variant?.variantId ?? null,
    source_ref: row.aligned.sourceRef,
    source_alt: row.aligned.sourceAlt,
    alignment_status: row.aligned.classification.status,
    palindromic_snv: row.aligned.classification.palindromic,
    strand_flip_suspected: row.aligned.classification.status === "palindromic_strand_flip_suspected",
    sign_multiplier: row.aligned.classification.sign,
    phenocode: row.association.phenocode,
    phenotype_label: row.association.label,
    stratum: row.association.stratumLabel,
    effect_scale: row.association.effectScale,
    plot_axis_group: row.plotAxisScale ?? "unplotted",
    raw_beta: row.aligned.rawBeta,
    aligned_beta: row.aligned.alignedBeta,
    se: row.aligned.alignedSe ?? row.aligned.rawSe,
    ci95_low: row.aligned.ci95 ? row.aligned.ci95[0] : null,
    ci95_high: row.aligned.ci95 ? row.aligned.ci95[1] : null,
    aligned_or: row.aligned.alignedOr,
    or_ci95_low: row.aligned.alignedOrCi95 ? row.aligned.alignedOrCi95[0] : null,
    or_ci95_high: row.aligned.alignedOrCi95 ? row.aligned.alignedOrCi95[1] : null,
    pval: row.association.pval,
    raw_af: row.aligned.rawAf,
    aligned_eaf: row.aligned.alignedAf,
    num_samples: row.association.samples,
    num_cases: row.association.cases,
    num_controls: row.association.controls,
    retrieved_at: row.cohort.retrievedAt,
    snapshot_id: input.snapshotId,
  }));
}

/**
 * Encode aligned cross-biobank rows into formula-safe TSV or CSV text using
 * the repository's shared spreadsheet-injection guard (`formatDelimitedRecord`).
 */
export function buildDelimitedCompareDocument(input: {
  readonly query: ParsedCompareQuery;
  readonly targetOrientation: AlleleOrientation | null;
  readonly rows: readonly AlignedForestRow[];
  readonly snapshotId: string | null;
  readonly format: "tsv" | "csv";
}): string {
  const delimiter = input.format === "csv" ? "," : "\t";
  const rows = buildDelimitedCompareRows(input);
  const chunks: string[] = [formatDelimitedRecord(GLOBAL_COMPARE_EXPORT_COLUMNS, null, delimiter)];
  for (const row of rows) {
    chunks.push(formatDelimitedRecord(GLOBAL_COMPARE_EXPORT_COLUMNS, row, delimiter));
  }
  return chunks.join("");
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(1, maxChars - 1))}…`;
}

function formatCiSummary(row: AlignedForestRow, metric: ComparePlotMetric): string {
  if (metric === "or") {
    if (row.plotPoint === null) return NO_VALUE;
    const orText = formatOddsRatio(row.aligned.alignedBeta);
    if (!orText) return NO_VALUE;
    if (row.aligned.alignedOrCi95) {
      const lo = formatOddsRatioValue(row.aligned.alignedOrCi95[0]) ?? NO_VALUE;
      const hi = formatOddsRatioValue(row.aligned.alignedOrCi95[1]) ?? NO_VALUE;
      return `${orText} (${lo}-${hi})`;
    }
    return orText;
  }
  if (row.aligned.alignedBeta === null) return NO_VALUE;
  const b = formatBeta(row.aligned.alignedBeta);
  if (row.aligned.ci95) {
    const lo = formatBeta(row.aligned.ci95[0]);
    const hi = formatBeta(row.aligned.ci95[1]);
    return `${b} (${lo}, ${hi})`;
  }
  return b;
}

function formatSamplesShort(row: AlignedForestRow): string {
  const { cases, controls, samples } = row.association;
  if (cases !== null && controls !== null) {
    return `${formatCount(cases)} / ${formatCount(controls)}`;
  }
  if (samples !== null) return formatCount(samples);
  return NO_VALUE;
}

interface SvgForestSection {
  readonly id: string;
  readonly headerLabel: string | null;
  readonly rows: readonly AlignedForestRow[];
  readonly scale: GlobalForestScale | null;
  readonly axisLabel: string | null;
}

/**
 * Render a standalone, publication-ready vector SVG of the 16-biobank
 * allele-aligned forest plot & synchronized effect-allele frequency (EAF) chart.
 *
 * Confirmed regression scales (`log_odds` vs `quantitative`) are rendered on
 * separate stacked axes so raw β magnitudes are never conflated across scales.
 */
export function buildGlobalForestSvgMarkup(input: {
  readonly query: ParsedCompareQuery;
  readonly targetOrientation: AlleleOrientation | null;
  readonly rows: readonly AlignedForestRow[];
  readonly scale: GlobalForestScale;
  readonly scalePartitions?: readonly ScaleAxisPartition[];
  readonly summary: GlobalCompareSummary;
  readonly metric: ComparePlotMetric;
  readonly traitFilter: string;
  readonly snapshotId: string | null;
  readonly localReleaseId?: string | null;
  readonly queriedAt: string | null;
}): string {
  const width = 1120;
  const headerHeight = 90;
  const colHeaderHeight = 30;
  const sectionHeaderHeight = 26;
  const rowHeight = 44;
  const axisHeight = 38;

  const unplottedRows = input.rows.filter((row) => row.plotPoint === null);
  const partitions = input.scalePartitions ?? [];
  const usePartitionedBeta =
    input.metric === "beta" &&
    (partitions.length > 1 || (partitions.length >= 1 && unplottedRows.length > 0));

  const sections: SvgForestSection[] = [];
  if (usePartitionedBeta) {
    for (const part of partitions) {
      sections.push({
        id: part.scale,
        headerLabel: `${part.label} (${part.rows.length} ${part.rows.length === 1 ? "row" : "rows"} · ${part.positiveCount}+ / ${part.negativeCount}−)`,
        rows: part.rows,
        scale: part.forestScale,
        axisLabel: part.axisCaption,
      });
    }
    if (unplottedRows.length > 0) {
      sections.push({
        id: "unplotted",
        headerLabel: `Table-only / excluded from shared β magnitude axes (${unplottedRows.length} ${unplottedRows.length === 1 ? "row" : "rows"})`,
        rows: unplottedRows,
        scale: null,
        axisLabel: null,
      });
    }
  } else {
    const activeScale = partitions[0]?.forestScale ?? input.scale;
    const axisLabel =
      input.metric === "or"
        ? "Odds Ratio (95% CI, log scale · confirmed log-odds cohorts)"
        : (partitions[0]?.axisCaption ?? "Aligned effect size β (95% CI · confirmed scale)");
    sections.push({
      id: partitions[0]?.scale ?? input.metric,
      headerLabel: null,
      rows: input.rows,
      scale: input.metric === "or" || partitions.length > 0 || input.rows.some((r) => r.plotPoint !== null) ? activeScale : null,
      axisLabel: input.metric === "or" || partitions.length > 0 || input.rows.some((r) => r.plotPoint !== null) ? axisLabel : null,
    });
  }

  let bodyHeight = 0;
  for (const section of sections) {
    if (section.headerLabel) bodyHeight += sectionHeaderHeight;
    bodyHeight += Math.max(1, section.rows.length) * rowHeight;
    if (section.scale) bodyHeight += axisHeight;
  }
  const footerLineCount =
    1 +
    (input.summary.mixedScales ? 1 : 0) +
    (input.summary.strandFlipSuspectedCount > 0 ? 1 : 0) +
    (input.summary.overlaps.length > 0 ? 1 : 0);
  const footerHeight = 32 + footerLineCount * 16;
  const height = headerHeight + colHeaderHeight + bodyHeight + footerHeight;

  // Column x-coordinates across the 1120px canvas.
  const xCohort = 24;
  const xPheno = 250;
  const xEafBar = 472;
  const eafBarWidth = 84;
  const xEafVal = 564;
  const xForestStart = 626;
  const xForestEnd = 846;
  const forestSpan = xForestEnd - xForestStart;
  const xEffect = 862;
  const xPval = 1020;
  const xOrient = 1098;

  const queryLabel = compareQueryText(input.query);
  const orientLabel = input.targetOrientation
    ? `Effect allele: ${input.targetOrientation.alt} (Ref ${input.targetOrientation.ref} → Alt ${input.targetOrientation.alt})`
    : "Allele orientation pending";
  const metricDesc =
    input.metric === "or"
      ? "Odds Ratio (95% CI, log scale · confirmed log-odds cohorts)"
      : usePartitionedBeta
        ? "Aligned effect size β partitioned onto separate confirmed scale axes"
        : "Aligned effect size β (95% CI · confirmed scale)";
  const titleText = `Cross-Biobank Allele-Aligned Forest Plot — ${queryLabel}`;
  const subtitleParts = [
    orientLabel,
    `${input.summary.plottedRowCount} plotted / ${input.summary.readyCount} matched of ${input.summary.totalDatasets} biobanks`,
    input.traitFilter.trim() ? `Trait filter: "${input.traitFilter.trim()}"` : "Top association per biobank",
  ];

  const yHeaderEnd = headerHeight;
  const yRowsStart = yHeaderEnd + colHeaderHeight;
  const yFooter = yRowsStart + bodyHeight;

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escapeXml(titleText)}">`,
  );
  parts.push(`<title>${escapeXml(titleText)}</title>`);
  parts.push(
    `<desc>${escapeXml(`${subtitleParts.join(" · ")}. ${metricDesc}.`)}</desc>`,
  );
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff" />`);

  // Header band
  parts.push(`<rect x="0" y="0" width="${width}" height="${headerHeight}" fill="#faf9fd" />`);
  parts.push(`<line x1="0" y1="${headerHeight}" x2="${width}" y2="${headerHeight}" stroke="#e2e4e8" stroke-width="1" />`);
  parts.push(
    `<text x="${xCohort}" y="30" font-family="system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="16" font-weight="700" fill="#1b1826">${escapeXml(titleText)}</text>`,
  );
  parts.push(
    `<text x="${xCohort}" y="52" font-family="system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="11.5" fill="#4b5563">${escapeXml(subtitleParts.join(" · "))}</text>`,
  );

  // Ancestry legend on header line 3
  const hasLocalFallback = input.rows.some((row) => row.cohort.ancestryGroup === "Unverified");
  const legendGroups = [
    ...(hasLocalFallback ? [{ label: "Local", color: ANCESTRY_COLOR.Unverified }] : []),
    ...DATASET_ANCESTRY_GROUPS.map((group) => ({ label: group, color: ANCESTRY_COLOR[group] })),
  ];
  let lx = xCohort;
  for (const item of legendGroups) {
    parts.push(`<circle cx="${lx + 4}" cy="71" r="4" fill="${item.color}" />`);
    parts.push(
      `<text x="${lx + 13}" y="75" font-family="system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="10.5" fill="#4b5563">${escapeXml(item.label)}</text>`,
    );
    lx += item.label.length * 6.4 + 28;
  }

  // Column headers
  parts.push(`<rect x="0" y="${yHeaderEnd}" width="${width}" height="${colHeaderHeight}" fill="#f4f3f8" />`);
  parts.push(`<line x1="0" y1="${yRowsStart}" x2="${width}" y2="${yRowsStart}" stroke="#d6d3df" stroke-width="1" />`);
  const colStyle =
    `font-family="system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="10.5" font-weight="700" fill="#4b5563"`;
  parts.push(`<text x="${xCohort}" y="${yHeaderEnd + 19}" ${colStyle}>BIOBANK · BUILD</text>`);
  parts.push(`<text x="${xPheno}" y="${yHeaderEnd + 19}" ${colStyle}>PHENOTYPE · SCALE</text>`);
  parts.push(`<text x="${xEafBar}" y="${yHeaderEnd + 19}" ${colStyle}>EFFECT AF</text>`);
  parts.push(
    `<text x="${(xForestStart + xForestEnd) / 2}" y="${yHeaderEnd + 19}" text-anchor="middle" ${colStyle}>${input.metric === "or" ? "ODDS RATIO (95% CI)" : "ALIGNED β (95% CI)"}</text>`,
  );
  parts.push(
    `<text x="${xEffect}" y="${yHeaderEnd + 19}" ${colStyle}>${input.metric === "or" ? "OR (95% CI)" : "β (95% CI)"}</text>`,
  );
  parts.push(`<text x="${xPval}" y="${yHeaderEnd + 19}" text-anchor="end" ${colStyle}>P-VALUE</text>`);
  parts.push(`<text x="${xOrient}" y="${yHeaderEnd + 19}" text-anchor="end" ${colStyle}>ALIGN</text>`);

  // Render each scale partition (and optional table-only section) with its own null line and axis.
  let yCursor = yRowsStart;
  for (const section of sections) {
    if (section.headerLabel) {
      parts.push(
        `<rect x="0" y="${yCursor}" width="${width}" height="${sectionHeaderHeight}" fill="#f4f2fa" data-svg-scale-partition="${escapeXml(section.id)}" />`,
      );
      parts.push(
        `<line x1="0" y1="${yCursor}" x2="${width}" y2="${yCursor}" stroke="#d8d3e6" stroke-width="1" />`,
      );
      parts.push(
        `<line x1="0" y1="${yCursor + sectionHeaderHeight}" x2="${width}" y2="${yCursor + sectionHeaderHeight}" stroke="#e2deee" stroke-width="1" />`,
      );
      parts.push(
        `<text x="${xCohort}" y="${yCursor + 17}" font-family="system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="11" font-weight="700" fill="#493582">${escapeXml(section.headerLabel)}</text>`,
      );
      yCursor += sectionHeaderHeight;
    }

    const sectionRowsStart = yCursor;
    const sectionRowsEnd = sectionRowsStart + Math.max(1, section.rows.length) * rowHeight;
    const sectionScale = section.scale;
    const mapForestX = sectionScale
      ? (val: number) => xForestStart + sectionScale.fractionOf(val) * forestSpan
      : null;

    if (sectionScale) {
      const nullX = xForestStart + sectionScale.nullFraction * forestSpan;
      parts.push(
        `<line x1="${nullX.toFixed(1)}" y1="${sectionRowsStart}" x2="${nullX.toFixed(1)}" y2="${sectionRowsEnd}" stroke="#9ca3af" stroke-width="1.2" stroke-dasharray="3 3" />`,
      );
    }

    section.rows.forEach((row, index) => {
      const yTop = sectionRowsStart + index * rowHeight;
      const yMid = yTop + rowHeight / 2;
      const color = ANCESTRY_COLOR[row.cohort.ancestryGroup] ?? "#584199";
      if (index % 2 === 1) {
        parts.push(`<rect x="0" y="${yTop}" width="${width}" height="${rowHeight}" fill="#fafafc" />`);
      }
      parts.push(`<line x1="0" y1="${yTop + rowHeight}" x2="${width}" y2="${yTop + rowHeight}" stroke="#eceef2" stroke-width="1" />`);

      // Cohort name + build / stratum
      parts.push(`<circle cx="${xCohort + 5}" cy="${yMid - 6}" r="4.2" fill="${color}" />`);
      const cohortTitle = row.expandedStratum
        ? `${row.cohort.shortName} · ${row.association.stratumLabel}`
        : row.cohort.shortName;
      parts.push(
        `<text x="${xCohort + 15}" y="${yMid - 2}" font-family="system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="12" font-weight="600" fill="#1b1826">${escapeXml(truncateText(cohortTitle, 28))}</text>`,
      );
      const subMeta = [
        row.cohort.genomeBuild ?? "Unknown build",
        cohortAncestryText(row.cohort.ancestryGroup),
        row.cohort.liftover ? "Lifted" : null,
        `N=${formatSamplesShort(row)}`,
      ]
        .filter(Boolean)
        .join(" · ");
      parts.push(
        `<text x="${xCohort + 15}" y="${yMid + 13}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="9.5" fill="#6b7280">${escapeXml(truncateText(subMeta, 34))}</text>`,
      );

      // Phenotype + scale
      parts.push(
        `<text x="${xPheno}" y="${yMid - 2}" font-family="system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="11.5" font-weight="500" fill="#1f2937">${escapeXml(truncateText(row.association.label, 30))}</text>`,
      );
      const phenoSub = `${row.association.phenocode} · ${effectScaleLabel(row.association.effectScale)}`;
      parts.push(
        `<text x="${xPheno}" y="${yMid + 13}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="9.5" fill="#6b7280">${escapeXml(truncateText(phenoSub, 34))}</text>`,
      );

      // Synchronized EAF bar
      parts.push(`<rect x="${xEafBar}" y="${yMid - 5}" width="${eafBarWidth}" height="10" rx="2" fill="#eceaf2" />`);
      if (row.aligned.alignedAf !== null) {
        const w = Math.max(2, Math.min(eafBarWidth, row.aligned.alignedAf * eafBarWidth));
        parts.push(`<rect x="${xEafBar}" y="${yMid - 5}" width="${w.toFixed(1)}" height="10" rx="2" fill="${color}" fill-opacity="0.82" />`);
      }
      parts.push(
        `<text x="${xEafVal}" y="${yMid + 4}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="10.5" fill="#374151">${escapeXml(formatFreq(row.aligned.alignedAf))}</text>`,
      );

      // Forest track
      if (row.plotPoint !== null && mapForestX) {
        parts.push(
          `<line x1="${xForestStart}" y1="${yMid}" x2="${xForestEnd}" y2="${yMid}" stroke="#eceaf2" stroke-width="1.2" />`,
        );
        const px = mapForestX(row.plotPoint);
        if (row.plotCi) {
          const xLo = mapForestX(row.plotCi[0]);
          const xHi = mapForestX(row.plotCi[1]);
          parts.push(
            `<line x1="${xLo.toFixed(1)}" y1="${yMid}" x2="${xHi.toFixed(1)}" y2="${yMid}" stroke="${color}" stroke-width="2" />`,
          );
          parts.push(
            `<line x1="${xLo.toFixed(1)}" y1="${yMid - 4.5}" x2="${xLo.toFixed(1)}" y2="${yMid + 4.5}" stroke="${color}" stroke-width="1.6" />`,
          );
          parts.push(
            `<line x1="${xHi.toFixed(1)}" y1="${yMid - 4.5}" x2="${xHi.toFixed(1)}" y2="${yMid + 4.5}" stroke="${color}" stroke-width="1.6" />`,
          );
        }
        const radius = row.genomeWideSignificant ? 5.2 : 4;
        parts.push(
          `<circle cx="${px.toFixed(1)}" cy="${yMid}" r="${radius}" fill="${color}" stroke="#ffffff" stroke-width="1.5" />`,
        );
      } else {
        const unplottedLabel =
          row.aligned.classification.status === "palindromic_strand_flip_suspected"
            ? "STRAND_FLIP (excl.)"
            : input.metric === "beta" &&
                row.aligned.classification.sign !== null &&
                (row.association.effectScale === "binary_unconfirmed" ||
                  row.association.effectScale === "unspecified")
              ? "Table only (scale unconfirmed)"
              : "Not plotted";
        parts.push(
          `<text x="${(xForestStart + xForestEnd) / 2}" y="${yMid + 3.5}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="9.5" fill="#9ca3af">${escapeXml(unplottedLabel)}</text>`,
        );
      }

      // Effect + CI text
      parts.push(
        `<text x="${xEffect}" y="${yMid + 4}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="10.5" fill="#1f2937">${escapeXml(formatCiSummary(row, input.metric))}</text>`,
      );

      // P-value
      const pText = formatPShort(row.association.pval, row.association.atFloor);
      const pFill = row.genomeWideSignificant ? "#b91c1c" : "#4b5563";
      const pWeight = row.genomeWideSignificant ? "700" : "400";
      parts.push(
        `<text x="${xPval}" y="${yMid + 4}" text-anchor="end" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="10.5" font-weight="${pWeight}" fill="${pFill}">${escapeXml(pText)}</text>`,
      );

      // Orientation tag
      const orientShort =
        row.aligned.classification.status === "aligned"
          ? row.aligned.classification.palindromic ? "PAL" : "OK"
          : row.aligned.classification.status === "flipped"
            ? "FLIP"
            : row.aligned.classification.status === "strand_flipped" || row.aligned.classification.status === "strand_and_allele_flipped"
              ? "STR"
              : row.aligned.classification.status === "palindromic_strand_flip_suspected"
                ? "FLIP?"
                : row.aligned.classification.status === "palindromic_ambiguous"
                  ? "AMB"
                  : "ERR";
      const orientFill =
        orientShort === "OK"
          ? "#15803d"
          : orientShort === "FLIP" || orientShort === "STR"
            ? "#584199"
            : orientShort === "FLIP?" || orientShort === "ERR"
              ? "#b91c1c"
              : "#b45309";
      parts.push(
        `<text x="${xOrient}" y="${yMid + 4}" text-anchor="end" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="10" font-weight="700" fill="${orientFill}">${orientShort}</text>`,
      );
    });

    yCursor = sectionRowsEnd;

    if (sectionScale) {
      parts.push(
        `<line x1="${xForestStart}" y1="${yCursor}" x2="${xForestEnd}" y2="${yCursor}" stroke="#9ca3af" stroke-width="1" data-svg-scale-axis="${escapeXml(section.id)}" />`,
      );
      for (const tick of sectionScale.ticks) {
        const tx = xForestStart + tick.fraction * forestSpan;
        parts.push(`<line x1="${tx.toFixed(1)}" y1="${yCursor}" x2="${tx.toFixed(1)}" y2="${yCursor + 5}" stroke="#6b7280" stroke-width="1" />`);
        parts.push(
          `<text x="${tx.toFixed(1)}" y="${yCursor + 17}" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="10" fill="#4b5563">${escapeXml(tick.label)}</text>`,
        );
      }
      if (section.axisLabel) {
        parts.push(
          `<text x="${(xForestStart + xForestEnd) / 2}" y="${yCursor + 31}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="10" fill="#6b7280">${escapeXml(section.axisLabel)}</text>`,
        );
      }
      yCursor += axisHeight;
    }
  }

  // Footer provenance & scientific guardrails
  parts.push(`<rect x="0" y="${yFooter}" width="${width}" height="${footerHeight}" fill="#faf9fd" />`);
  parts.push(`<line x1="0" y1="${yFooter}" x2="${width}" y2="${yFooter}" stroke="#e2e4e8" stroke-width="1" />`);
  let fy = yFooter + 18;
  if (input.summary.mixedScales) {
    parts.push(
      `<text x="${xCohort}" y="${fy}" font-family="system-ui, sans-serif" font-size="10.5" font-weight="600" fill="#92400e">Strict scale partitioning active (${escapeXml(input.summary.scalesPresent.map(effectScaleLabel).join(", "))}) — logistic log-odds β and quantitative β are plotted on separate axes; unconfirmed binary scales stay table-only.</text>`,
    );
    fy += 16;
  }
  if (input.summary.strandFlipSuspectedCount > 0) {
    parts.push(
      `<text x="${xCohort}" y="${fy}" font-family="system-ui, sans-serif" font-size="10.5" font-weight="600" fill="#991b1b">STRAND_FLIP_SUSPECTED: ${input.summary.strandFlipSuspectedCount} same-ancestry palindromic row(s) with complementary EAF excluded fail-closed.</text>`,
    );
    fy += 16;
  }
  if (input.summary.overlaps.length > 0) {
    const overlapLabels = input.summary.overlaps.map((o) => o.label).join("; ");
    parts.push(
      `<text x="${xCohort}" y="${fy}" font-family="system-ui, sans-serif" font-size="10.5" fill="#4b5563">Participant overlap present (${escapeXml(overlapLabels)}) — no pooled meta-analysis computed.</text>`,
    );
    fy += 16;
  }
  const hasLiftedRows = input.rows.some((row) => Boolean(row.cohort.liftover));
  const legendSegment = [
    `Red P-values: p ≤ 5×10${MINUS}⁸`,
    "OK=aligned, FLIP=ref/alt flipped, PAL=palindromic match, FLIP?=suspected strand flip, AMB=ambiguous excluded",
    hasLiftedRows ? "LIFT=GRCh38↔GRCh37 lifted" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const provenanceLine = [
    `PheMesh · Live ${input.summary.totalDatasets || DATASETS.length}-Biobank Comparison`,
    input.snapshotId ? `Snapshot ${input.snapshotId}` : "Live view",
    input.localReleaseId ? `Local release ${input.localReleaseId}` : null,
    input.queriedAt ? `Queried ${input.queriedAt}` : null,
    legendSegment,
  ]
    .filter(Boolean)
    .join(" · ");
  parts.push(
    `<text x="${xCohort}" y="${fy + 4}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="9.5" fill="#6b7280">${escapeXml(provenanceLine)}</text>`,
  );

  parts.push("</svg>");
  return parts.join("\n");
}

export function buildJsonCompareDocument(input: {
  readonly query: ParsedCompareQuery;
  readonly targetOrientation: AlleleOrientation | null;
  readonly rows: readonly AlignedForestRow[];
  readonly scalePartitions?: readonly ScaleAxisPartition[];
  readonly misHeterogeneity?: readonly HierarchicalHeterogeneityResult[];
  readonly cohorts: readonly CohortVariantResult[];
  readonly summary: GlobalCompareSummary;
  readonly filters: GlobalCompareFilters;
  readonly metric: ComparePlotMetric;
  readonly snapshotId: string | null;
  readonly localReleaseId: string | null;
  readonly localReleaseKind: ReleaseKind | null;
  readonly sources: readonly SourceReceipt[];
  readonly bridgedRsid: string | null;
  readonly liftover: CohortLiftoverInfo | null;
  readonly queriedAt: string | null;
  readonly completedAt: string | null;
}): string {
  const payload = {
    schemaVersion: "pheweb-global-variant-compare-export-v1",
    exportedAt: new Date().toISOString(),
    queriedAt: input.queriedAt,
    completedAt: input.completedAt,
    snapshotId: input.snapshotId,
    query: input.query,
    targetOrientation: input.targetOrientation,
    bridgedRsid: input.bridgedRsid,
    liftover: input.liftover,
    filters: {
      traitFilter: input.filters.traitFilter,
      ancestry: input.filters.ancestry,
      build: input.filters.build,
      scale: input.filters.scale,
      metric: input.metric,
      sort: input.filters.sort,
      expandStrata: input.filters.expandStrata,
    },
    scalePartitions: (input.scalePartitions ?? []).map((partition) => ({
      scale: partition.scale,
      label: partition.label,
      axisCaption: partition.axisCaption,
      plottedCount: partition.rows.length,
      positiveCount: partition.positiveCount,
      negativeCount: partition.negativeCount,
      ticks: partition.forestScale.ticks,
      clippedOutlierCount: partition.forestScale.clippedOutlierCount ?? 0,
    })),
    misHeterogeneity: input.misHeterogeneity ?? [],
    provenance: {
      localReleaseId: input.localReleaseId,
      localReleaseKind: input.localReleaseKind,
      cohorts: input.cohorts.map((cohort) => ({
        datasetId: cohort.datasetId,
        datasetName: cohort.datasetName,
        ancestryGroup: cohortAncestryText(cohort.ancestryGroup),
        genomeBuild: cohort.genomeBuild,
        status: cohort.status,
        releaseId: cohort.releaseId ?? null,
        releaseKind: cohort.releaseKind ?? null,
        resolutionMethod: cohort.resolutionMethod ?? null,
        bridgedRsid: cohort.bridgedRsid ?? null,
        liftover: cohort.liftover ?? null,
        retrievedAt: cohort.retrievedAt,
        sources: cohort.sources ?? [],
      })),
      sources: input.sources,
    },
    summary: {
      ...input.summary,
      ancestryGroups: input.summary.ancestryGroups.map((group) => cohortAncestryText(group)),
    },
    rows: input.rows.map((row) => ({
      rowId: row.rowId,
      datasetId: row.cohort.datasetId,
      datasetName: row.cohort.datasetName,
      shortName: row.cohort.shortName,
      ancestryGroup: cohortAncestryText(row.cohort.ancestryGroup),
      genomeBuild: row.cohort.genomeBuild,
      apiContract: row.cohort.apiLabel,
      releaseId: row.cohort.releaseId ?? null,
      releaseKind: row.cohort.releaseKind ?? null,
      resolutionMethod: row.cohort.resolutionMethod ?? null,
      bridgedRsid: row.cohort.bridgedRsid ?? null,
      liftover: row.cohort.liftover ?? null,
      sourceVariant: row.cohort.variant ?? null,
      phenotype: {
        phenocode: row.association.phenocode,
        label: row.association.label,
        category: row.association.category,
        stratumId: row.association.stratumId,
        stratumLabel: row.association.stratumLabel,
        pooled: row.association.pooled,
        effectScale: row.association.effectScale,
        effectScaleReason: row.association.effectScaleReason ?? null,
      },
      alignment: row.aligned.classification,
      strandFlipSuspected:
        row.aligned.classification.status === "palindromic_strand_flip_suspected",
      statistics: {
        targetRef: row.aligned.targetRef,
        targetAlt: row.aligned.targetAlt,
        sourceRef: row.aligned.sourceRef,
        sourceAlt: row.aligned.sourceAlt,
        rawBeta: row.aligned.rawBeta,
        alignedBeta: row.aligned.alignedBeta,
        se: row.aligned.alignedSe ?? row.aligned.rawSe,
        ci95: row.aligned.ci95,
        alignedOr: row.aligned.alignedOr,
        alignedOrCi95: row.aligned.alignedOrCi95,
        pval: row.association.pval,
        atFloor: row.association.atFloor,
        rawAf: row.aligned.rawAf,
        alignedAf: row.aligned.alignedAf,
        alignedCaseAf: row.aligned.alignedCaseAf,
        alignedControlAf: row.aligned.alignedControlAf,
        maf: row.association.maf,
        samples: row.association.samples,
        cases: row.association.cases,
        controls: row.association.controls,
      },
      plotAxisScale: row.plotAxisScale,
      plotPoint: row.plotPoint,
      plotCi: row.plotCi,
      plotExclusionReason: row.plotExclusionReason,
      retrievedAt: row.cohort.retrievedAt,
      sources: row.cohort.sources ?? [],
    })),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function compareExportFilename(
  query: ParsedCompareQuery,
  extension: "svg" | "tsv" | "csv" | "json",
): string {
  const stem = compareQueryText(query)
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "variant";
  return `global-${DATASETS.length}-biobank-${stem}.${extension}`;
}
