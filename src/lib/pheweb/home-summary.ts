import "server-only";

import { GENOME_WIDE_SIG, normalizeChrom } from "@/lib/constants";
import type { Dataset } from "@/lib/datasets";
import {
  clampToChromosome,
  formatWindowMb,
  parseRegionLoose,
  regionString,
  startsPastChromosome,
} from "@/lib/genomics/region-window";

import { getCatalog, type PhewebLocus, type PhewebSeries } from "./catalog";
import { strongestSeries } from "./queries";

export interface HomeExampleQuery {
  readonly kind: "phenotype" | "gene" | "variant" | "locus";
  readonly label: string;
  readonly href: string;
}

export interface HomeTopSignal {
  readonly trait: string;
  readonly traitLabel: string;
  readonly category: string | null;
  readonly ancestry: string;
  readonly numPeaks: number;
  readonly pval: number;
  readonly variantId: string;
  readonly rsid: string | null;
  readonly nearestGene: string | null;
}

export interface HomeSummary {
  readonly phenotypesWithHits: number;
  readonly totalPeaks: number;
  readonly examples: readonly HomeExampleQuery[];
  readonly topSignals: readonly HomeTopSignal[];
}

const TOP_SIGNALS_LIMIT = 6;
const MAX_EXAMPLES = 4;
const CONCISE_LABEL_MAX_LEN = 34;
const LOCUS_LEFT_FLANK_BP = 149_999;
const LOCUS_RIGHT_FLANK_BP = 150_000;

const NON_CONCRETE_METADATA =
  /^(?:varies\b|live\b|not\s+(?:supplied|reported|available)$|unknown$|n\/?a$)/i;

const PLACEHOLDER_TOKENS = new Set([
  ".",
  "-",
  "--",
  "?",
  "na",
  "n/a",
  "none",
  "null",
  "nan",
  "unknown",
  "unmapped",
  "intergenic",
  "missing",
]);

function formatScaled(value: number, suffix: string): string {
  const rounded = Number(value.toFixed(1));
  return `${rounded}${suffix}`;
}

export function formatCompactVariants(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || NON_CONCRETE_METADATA.test(trimmed)) return null;

  const wordMatch = /^(~)?\s*(\d+(?:\.\d+)?)\s*(billion|million|thousand)\b/i.exec(trimmed);
  if (wordMatch) {
    const prefix = wordMatch[1] ?? "";
    const num = Number(wordMatch[2]);
    if (!Number.isFinite(num) || num <= 0) return null;
    const unit = wordMatch[3].toLowerCase();
    const suffix = unit === "billion" ? "B" : unit === "million" ? "M" : "K";
    return `${prefix}${formatScaled(num, suffix)}`;
  }

  const compactMatch = /^(~)?\s*(\d+(?:\.\d+)?)\s*([KMB])$/i.exec(trimmed);
  if (compactMatch) {
    const prefix = compactMatch[1] ?? "";
    const num = Number(compactMatch[2]);
    if (!Number.isFinite(num) || num <= 0) return null;
    return `${prefix}${formatScaled(num, compactMatch[3].toUpperCase())}`;
  }

  const numericMatch = /^(~)?\s*(\d{1,3}(?:,\d{3})+|\d+)$/.exec(trimmed);
  if (numericMatch) {
    const prefix = numericMatch[1] ?? "";
    const count = Number(numericMatch[2].replaceAll(",", ""));
    if (!Number.isFinite(count) || count <= 0) return null;
    if (count >= 999_950_000) return `${prefix}${formatScaled(count / 1e9, "B")}`;
    if (count >= 999_950) return `${prefix}${formatScaled(count / 1e6, "M")}`;
    if (count >= 1_000) return `${prefix}${formatScaled(count / 1e3, "K")}`;
    return `${prefix}${count.toLocaleString("en-US")}`;
  }

  return null;
}

export function formatParticipants(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || NON_CONCRETE_METADATA.test(trimmed)) return null;
  if (!/\d/.test(trimmed)) return null;
  return trimmed;
}

function cleanText(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isPlaceholder(value: string): boolean {
  return PLACEHOLDER_TOKENS.has(value.trim().toLowerCase());
}

function isCleanGeneSymbol(value: string | null | undefined): value is string {
  const trimmed = cleanText(value);
  if (!trimmed) return false;
  if (trimmed.length < 2 || trimmed.length > 20) return false;
  if (isPlaceholder(trimmed)) return false;
  if (/^ENSG\d+/i.test(trimmed)) return false;
  return /^[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*$/.test(trimmed);
}

function isUsableRsid(value: string | null | undefined): value is string {
  const trimmed = cleanText(value);
  return trimmed !== null && !isPlaceholder(trimmed);
}

interface SignalCandidate {
  readonly series: PhewebSeries;
  readonly best: PhewebLocus;
  readonly signal: HomeTopSignal;
}

function ancestryQuerySuffix(ancestry: string, multiStratum: boolean): string {
  return multiStratum && ancestry ? `?ancestry=${encodeURIComponent(ancestry)}` : "";
}

function buildLocusExample(
  candidates: readonly SignalCandidate[],
  dataset: Dataset,
  multiStratum: boolean,
): HomeExampleQuery | null {
  for (const candidate of candidates) {
    const rawChrom = cleanText(candidate.best.chrom);
    const rawPos = candidate.best.pos;
    if (!rawChrom || typeof rawPos !== "number" || !Number.isFinite(rawPos) || rawPos < 1) {
      continue;
    }
    const chrom = normalizeChrom(rawChrom);
    const pos = Math.round(rawPos);
    if (dataset.genomeBuild && startsPastChromosome({ chrom, start: pos }, dataset.genomeBuild)) {
      continue;
    }

    const rawWindow = {
      chrom,
      start: pos - LOCUS_LEFT_FLANK_BP,
      end: pos + LOCUS_RIGHT_FLANK_BP,
    };
    const window = dataset.genomeBuild
      ? clampToChromosome(rawWindow, dataset.genomeBuild)
      : { chrom, start: Math.max(1, rawWindow.start), end: Math.max(1, rawWindow.end) };

    const regionText = regionString(window);
    if (parseRegionLoose(regionText) === null) continue;

    return {
      kind: "locus",
      label: formatWindowMb(window),
      href: `/region/${encodeURIComponent(candidate.series.trait)}/${encodeURIComponent(regionText)}${ancestryQuerySuffix(candidate.series.ancestry, multiStratum)}`,
    };
  }
  return null;
}

function buildExamples(
  candidates: readonly SignalCandidate[],
  dataset: Dataset,
  multiStratum: boolean,
): HomeExampleQuery[] {
  if (candidates.length === 0) return [];

  const examples: HomeExampleQuery[] = [];
  const seenHrefs = new Set<string>();
  const seenLabels = new Set<string>();

  const addExample = (example: HomeExampleQuery | null): boolean => {
    if (!example || examples.length >= MAX_EXAMPLES) return false;
    const label = cleanText(example.label);
    if (!label || !example.href) return false;
    const labelKey = label.toLowerCase();
    if (seenHrefs.has(example.href) || seenLabels.has(labelKey)) return false;
    seenHrefs.add(example.href);
    seenLabels.add(labelKey);
    examples.push({ ...example, label });
    return true;
  };

  // 1. Concise strong phenotype
  const phenoPick =
    candidates.find((c) => {
      const label = cleanText(c.signal.traitLabel);
      return label !== null && label.length <= CONCISE_LABEL_MAX_LEN;
    }) ?? candidates[0];
  addExample({
    kind: "phenotype",
    label: phenoPick.signal.traitLabel,
    href: `/pheno/${encodeURIComponent(phenoPick.signal.trait)}${ancestryQuerySuffix(phenoPick.signal.ancestry, multiStratum)}`,
  });

  // 2. Real nearest gene from top signals
  const findCleanGene = (): string | null => {
    for (const c of candidates) {
      const gene = c.signal.nearestGene;
      if (!isCleanGeneSymbol(gene)) continue;
      const href = `/gene/${encodeURIComponent(gene)}`;
      if (!seenHrefs.has(href) && !seenLabels.has(gene.toLowerCase())) {
        return gene;
      }
    }
    for (const c of candidates) {
      for (const rawGene of c.best.nearestGenes) {
        if (!isCleanGeneSymbol(rawGene)) continue;
        const gene = rawGene.trim();
        const href = `/gene/${encodeURIComponent(gene)}`;
        if (!seenHrefs.has(href) && !seenLabels.has(gene.toLowerCase())) {
          return gene;
        }
      }
    }
    return null;
  };

  const firstGene = findCleanGene();
  if (firstGene) {
    addExample({
      kind: "gene",
      label: firstGene,
      href: `/gene/${encodeURIComponent(firstGene)}`,
    });
  }

  // 3. Real variant (prefer rsid from a different signal than the chosen phenotype)
  const variantExampleOf = (c: SignalCandidate): HomeExampleQuery | null => {
    const variantId = cleanText(c.signal.variantId);
    if (!variantId) return null;
    const label = isUsableRsid(c.signal.rsid) ? c.signal.rsid.trim() : variantId;
    return {
      kind: "variant",
      label,
      href: `/variant/${encodeURIComponent(variantId)}`,
    };
  };

  const variantPools: readonly (readonly SignalCandidate[])[] = [
    candidates.filter(
      (c) => c.signal.trait !== phenoPick.signal.trait && isUsableRsid(c.signal.rsid) && /^rs\d+$/i.test(c.signal.rsid.trim()),
    ),
    candidates.filter(
      (c) => c.signal.trait !== phenoPick.signal.trait && isUsableRsid(c.signal.rsid),
    ),
    candidates.filter((c) => isUsableRsid(c.signal.rsid) && /^rs\d+$/i.test(c.signal.rsid.trim())),
    candidates.filter((c) => isUsableRsid(c.signal.rsid)),
    candidates.filter((c) => c.signal.trait !== phenoPick.signal.trait),
    candidates,
  ];
  for (const pool of variantPools) {
    let added = false;
    for (const candidate of pool) {
      if (addExample(variantExampleOf(candidate))) {
        added = true;
        break;
      }
    }
    if (added) break;
  }

  // 4. Optional 4th example: bounded locus window for local datasets only.
  // Public datasets stay at one clean example per query kind (phenotype, gene, variant).
  if (examples.length < MAX_EXAMPLES && dataset.source === "local") {
    addExample(buildLocusExample(candidates, dataset, multiStratum));
  }

  return examples;
}

export function getHomeSummary(
  dataset: Dataset,
  counts: { traits: number; ancestries: number; series: number },
): HomeSummary {
  let phenotypesWithHits = 0;
  let totalPeaks = 0;
  let catalogAncestryCount = 0;
  const candidates: SignalCandidate[] = [];

  try {
    const catalog = getCatalog();
    if (
      catalog &&
      typeof catalog.byTrait?.values === "function" &&
      Array.isArray(catalog.ancestries) &&
      typeof strongestSeries === "function"
    ) {
      catalogAncestryCount = catalog.ancestries.length;
      const order = catalog.ancestries.map((ancestry) => ancestry.id);
      for (const rows of catalog.byTrait.values()) {
        if (!Array.isArray(rows) || rows.length === 0) continue;
        const series = strongestSeries(rows, order);
        const peaks =
          typeof series.numPeaks === "number" && Number.isFinite(series.numPeaks) && series.numPeaks > 0
            ? series.numPeaks
            : 0;
        totalPeaks += peaks;

        const best = series.best;
        const hasValidBest =
          best !== null && typeof best.pval === "number" && Number.isFinite(best.pval);
        const hasSigBest = hasValidBest && best.pval >= 0 && best.pval <= GENOME_WIDE_SIG;
        if (peaks > 0 || hasSigBest) {
          phenotypesWithHits += 1;
        }

        if (hasValidBest) {
          candidates.push({
            series,
            best,
            signal: {
              trait: series.trait,
              traitLabel: series.traitLabel,
              category: series.category,
              ancestry: series.ancestry,
              numPeaks: peaks,
              pval: best.pval,
              variantId: best.variantId,
              rsid: cleanText(best.rsids[0]),
              nearestGene: cleanText(best.nearestGenes[0]),
            },
          });
        }
      }
    }
  } catch {
    phenotypesWithHits = 0;
    totalPeaks = 0;
    candidates.length = 0;
  }

  candidates.sort(
    (a, b) =>
      a.best.pval - b.best.pval ||
      b.signal.numPeaks - a.signal.numPeaks ||
      a.series.traitLabel.localeCompare(b.series.traitLabel) ||
      a.series.trait.localeCompare(b.series.trait),
  );

  const topCandidates = candidates.slice(0, TOP_SIGNALS_LIMIT);
  const topSignals = topCandidates.map((candidate) => candidate.signal);
  const multiStratum = counts.ancestries > 1 || catalogAncestryCount > 1;
  const examples = buildExamples(topCandidates, dataset, multiStratum);

  return {
    phenotypesWithHits,
    totalPeaks,
    examples,
    topSignals,
  };
}
