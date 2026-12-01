import "server-only";

import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { normalizeChrom } from "@/lib/constants";
import { complementBase } from "@/lib/genomics/allele-alignment";
import type { GenomeBuild } from "@/lib/genomics/genome-build";
import type { ParsedVariant } from "@/lib/variants";

export interface ChainBlock {
  readonly tStart: number;
  readonly tEnd: number;
  readonly qStart: number;
}

export interface ChainEntry {
  readonly score: number;
  readonly tChrom: string;
  readonly tStart: number;
  readonly tEnd: number;
  readonly qChrom: string;
  readonly qSize: number;
  readonly qStrand: "+" | "-";
  readonly blocks: readonly ChainBlock[];
}

export type ChainIndex = ReadonlyMap<string, readonly ChainEntry[]>;

export type LiftoverFailureReason =
  | "same_build"
  | "unmapped"
  | "non_reciprocal"
  | "minus_strand_indel_unsupported"
  | "invalid_alleles"
  | "chain_unavailable";

export type LiftoverResult =
  | Readonly<{
      ok: true;
      fromBuild: GenomeBuild;
      toBuild: GenomeBuild;
      sourceVariant: ParsedVariant;
      liftedVariant: ParsedVariant;
      strand: "+" | "-";
      chain: "hg38ToHg19.primary" | "hg19ToHg38.primary";
    }>
  | Readonly<{
      ok: false;
      fromBuild: GenomeBuild;
      toBuild: GenomeBuild;
      reason: LiftoverFailureReason;
    }>;

export interface SpanMapping {
  readonly chrom: string;
  readonly start0: number;
  readonly end0: number;
  readonly strand: "+" | "-";
  readonly score: number;
}

function normalizeChainChrom(raw: string): string {
  const stripped = raw.startsWith("chr") ? raw.slice(3) : raw;
  return normalizeChrom(stripped);
}

/**
 * Parse UCSC `.chain` text into per-chromosome chains sorted by `score` descending.
 * Only `+`-strand target chains (standard UCSC liftOver convention) are indexed.
 */
export function parseChainIndex(chainText: string): ChainIndex {
  const byChrom = new Map<string, ChainEntry[]>();
  const lines = chainText.split(/\r?\n/);

  let current: {
    score: number;
    tChrom: string;
    tStart: number;
    tEnd: number;
    qChrom: string;
    qSize: number;
    qStrand: "+" | "-";
    tCur: number;
    qCur: number;
    blocks: ChainBlock[];
  } | null = null;

  const commit = () => {
    if (!current || current.blocks.length === 0) {
      current = null;
      return;
    }
    let list = byChrom.get(current.tChrom);
    if (!list) {
      list = [];
      byChrom.set(current.tChrom, list);
    }
    list.push({
      score: current.score,
      tChrom: current.tChrom,
      tStart: current.tStart,
      tEnd: current.tEnd,
      qChrom: current.qChrom,
      qSize: current.qSize,
      qStrand: current.qStrand,
      blocks: current.blocks,
    });
    current = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("chain ")) {
      commit();
      const parts = line.split(/\s+/);
      if (parts.length < 12) continue;
      const score = Number(parts[1]);
      const tStrand = parts[4];
      const tStart = Number(parts[5]);
      const tEnd = Number(parts[6]);
      const qSize = Number(parts[8]);
      const qStrand = parts[9];
      const qStart = Number(parts[10]);
      if (
        !Number.isFinite(score) ||
        tStrand !== "+" ||
        (qStrand !== "+" && qStrand !== "-") ||
        !Number.isSafeInteger(tStart) ||
        !Number.isSafeInteger(tEnd) ||
        !Number.isSafeInteger(qSize) ||
        !Number.isSafeInteger(qStart)
      ) {
        continue;
      }
      current = {
        score,
        tChrom: normalizeChainChrom(parts[2]),
        tStart,
        tEnd,
        qChrom: normalizeChainChrom(parts[7]),
        qSize,
        qStrand,
        tCur: tStart,
        qCur: qStart,
        blocks: [],
      };
      continue;
    }
    if (!current) continue;
    const cols = line.split(/\s+/);
    const size = Number(cols[0]);
    const dt = cols.length >= 3 ? Number(cols[1]) : 0;
    const dq = cols.length >= 3 ? Number(cols[2]) : 0;
    if (!Number.isSafeInteger(size) || size <= 0) continue;
    current.blocks.push({
      tStart: current.tCur,
      tEnd: current.tCur + size,
      qStart: current.qCur,
    });
    current.tCur += size + (Number.isSafeInteger(dt) ? dt : 0);
    current.qCur += size + (Number.isSafeInteger(dq) ? dq : 0);
  }
  commit();

  for (const list of byChrom.values()) {
    list.sort((a, b) => b.score - a.score || a.tStart - b.tStart);
  }
  return byChrom;
}

function findContainingBlock(blocks: readonly ChainBlock[], start0: number, end0: number): ChainBlock | null {
  let lo = 0;
  let hi = blocks.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const block = blocks[mid];
    if (start0 < block.tStart) {
      hi = mid - 1;
    } else if (start0 >= block.tEnd) {
      lo = mid + 1;
    } else {
      return end0 <= block.tEnd ? block : null;
    }
  }
  return null;
}

/**
 * Map a 0-based half-open `[start0, end0)` interval using the highest-scoring
 * chain whose gapless alignment block strictly contains the interval.
 */
export function mapSpanInIndex(
  index: ChainIndex,
  chrom: string,
  start0: number,
  end0: number,
): SpanMapping | null {
  if (!Number.isSafeInteger(start0) || !Number.isSafeInteger(end0) || start0 < 0 || end0 <= start0) {
    return null;
  }
  const normalized = normalizeChainChrom(chrom);
  const chains = index.get(normalized);
  if (!chains) return null;

  for (const chain of chains) {
    if (start0 < chain.tStart || end0 > chain.tEnd) continue;
    const block = findContainingBlock(chain.blocks, start0, end0);
    if (!block) continue;
    const offset = start0 - block.tStart;
    const len = end0 - start0;
    if (chain.qStrand === "+") {
      const qStart0 = block.qStart + offset;
      return {
        chrom: chain.qChrom,
        start0: qStart0,
        end0: qStart0 + len,
        strand: "+",
        score: chain.score,
      };
    }
    const qFwdEnd0 = chain.qSize - (block.qStart + offset);
    const qFwdStart0 = qFwdEnd0 - len;
    if (qFwdStart0 < 0) return null;
    return {
      chrom: chain.qChrom,
      start0: qFwdStart0,
      end0: qFwdEnd0,
      strand: "-",
      score: chain.score,
    };
  }
  return null;
}

const CHAIN_STORE_KEY = Symbol.for("pheweb.liftover-chains.v1");
type ChainDirection = "hg38ToHg19.primary" | "hg19ToHg38.primary";
type ChainCache = Partial<Record<ChainDirection, ChainIndex | null>>;

function chainCache(): ChainCache {
  const scope = globalThis as typeof globalThis & { [CHAIN_STORE_KEY]?: ChainCache };
  return (scope[CHAIN_STORE_KEY] ??= {});
}

function loadChainIndex(direction: ChainDirection): ChainIndex | null {
  const cache = chainCache();
  if (direction in cache) return cache[direction] ?? null;

  const candidates = [
    path.join(process.cwd(), "src/lib/genomics/chains", `${direction}.chain.gz`),
    path.join(__dirname, "chains", `${direction}.chain.gz`),
  ];
  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(/* turbopackIgnore: true */ filePath)) continue;
      const compressed = fs.readFileSync(/* turbopackIgnore: true */ filePath);
      const text = gunzipSync(compressed).toString("utf8");
      const parsed = parseChainIndex(text);
      cache[direction] = parsed;
      return parsed;
    } catch (error) {
      console.error(`[liftover] failed to load chain ${filePath}:`, error);
    }
  }
  cache[direction] = null;
  return null;
}

const VALID_ALLELE_RE = /^[ACGT]+$/;

/**
 * Reciprocal coordinate liftover between GRCh38 and GRCh37 using bundled
 * primary-chromosome UCSC chain files (`hg38ToHg19.primary` / `hg19ToHg38.primary`).
 *
 * Fails closed when:
 * - the span crosses an alignment gap or is unmapped
 * - reverse liftover (`toBuild -> fromBuild`) does not land back on the exact
 *   source coordinates with matching strand polarity (`non_reciprocal`)
 * - an indel lands on a `-`-strand inversion (where VCF left-alignment shifts anchor)
 */
export function liftoverVariantWithIndices(
  variant: ParsedVariant,
  fromBuild: GenomeBuild,
  toBuild: GenomeBuild,
  forwardIndex: ChainIndex,
  reverseIndex: ChainIndex,
  chainName: ChainDirection,
): LiftoverResult {
  if (fromBuild === toBuild) {
    return { ok: false, fromBuild, toBuild, reason: "same_build" };
  }
  const ref = variant.ref.trim().toUpperCase();
  const alt = variant.alt.trim().toUpperCase();
  const chrom = normalizeChainChrom(variant.chrom);
  if (
    !Number.isSafeInteger(variant.pos) ||
    variant.pos < 1 ||
    !VALID_ALLELE_RE.test(ref) ||
    !VALID_ALLELE_RE.test(alt) ||
    ref === alt
  ) {
    return { ok: false, fromBuild, toBuild, reason: "invalid_alleles" };
  }

  const start0 = variant.pos - 1;
  const end0 = start0 + ref.length;
  const forward = mapSpanInIndex(forwardIndex, chrom, start0, end0);
  if (!forward) {
    return { ok: false, fromBuild, toBuild, reason: "unmapped" };
  }

  const reverse = mapSpanInIndex(reverseIndex, forward.chrom, forward.start0, forward.end0);
  if (
    !reverse ||
    reverse.chrom !== chrom ||
    reverse.start0 !== start0 ||
    reverse.end0 !== end0 ||
    reverse.strand !== forward.strand
  ) {
    return { ok: false, fromBuild, toBuild, reason: "non_reciprocal" };
  }

  let liftedRef = ref;
  let liftedAlt = alt;
  if (forward.strand === "-") {
    if (ref.length !== 1 || alt.length !== 1) {
      return { ok: false, fromBuild, toBuild, reason: "minus_strand_indel_unsupported" };
    }
    const cRef = complementBase(ref);
    const cAlt = complementBase(alt);
    if (!cRef || !cAlt) {
      return { ok: false, fromBuild, toBuild, reason: "invalid_alleles" };
    }
    liftedRef = cRef;
    liftedAlt = cAlt;
  }

  return {
    ok: true,
    fromBuild,
    toBuild,
    sourceVariant: { chrom, pos: variant.pos, ref, alt },
    liftedVariant: {
      chrom: forward.chrom,
      pos: forward.start0 + 1,
      ref: liftedRef,
      alt: liftedAlt,
    },
    strand: forward.strand,
    chain: chainName,
  };
}

export function liftoverVariant(
  variant: ParsedVariant,
  fromBuild: GenomeBuild,
  toBuild: GenomeBuild,
): LiftoverResult {
  if (fromBuild === toBuild) {
    return { ok: false, fromBuild, toBuild, reason: "same_build" };
  }
  const chainName: ChainDirection =
    fromBuild === "GRCh38" ? "hg38ToHg19.primary" : "hg19ToHg38.primary";
  const reverseName: ChainDirection =
    fromBuild === "GRCh38" ? "hg19ToHg38.primary" : "hg38ToHg19.primary";
  const forwardIndex = loadChainIndex(chainName);
  const reverseIndex = loadChainIndex(reverseName);
  if (!forwardIndex || !reverseIndex) {
    return { ok: false, fromBuild, toBuild, reason: "chain_unavailable" };
  }
  return liftoverVariantWithIndices(
    variant,
    fromBuild,
    toBuild,
    forwardIndex,
    reverseIndex,
    chainName,
  );
}
