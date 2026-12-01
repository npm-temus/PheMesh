import { GLOBAL_VARIANT_COMPARE_API_PATH, GLOBAL_VARIANT_COMPARE_PATH } from "@/lib/datasets";
import type { GenomeBuild } from "@/lib/genomics/genome-build";
import { canonicalVariantId, parseDecodedVariantId } from "@/lib/variants";
import type { ParsedCompareQuery } from "./contracts";

const RSID_RE = /^rs[1-9]\d{0,11}$/i;

export interface CompareExample {
  readonly rsid: string;
  readonly gene: string;
  readonly summary: string;
  readonly traitHint: string;
}

/**
 * Curated multi-ancestry showcase variants with strong live signal across
 * European, East Asian, Multi-ancestry, and Middle Eastern biobanks.
 */
export const COMPARE_EXAMPLES: readonly CompareExample[] = [
  {
    rsid: "rs7903146",
    gene: "TCF7L2",
    summary: "Type 2 diabetes flagship · EUR vs EAS allele-frequency divergence",
    traitHint: "diabetes",
  },
  {
    rsid: "rs671",
    gene: "ALDH2",
    summary: "East Asian-enriched Glu504Lys missense · dramatic EAS vs EUR AF shift",
    traitHint: "",
  },
  {
    rsid: "rs4814176",
    gene: "SPTLC3",
    summary: "Sphingolipid composition across Singapore HELIOS LC-MS & European NMR",
    traitHint: "sphingomyelin",
  },
  {
    rsid: "rs429358",
    gene: "APOE",
    summary: "Lipids & circulating NMR metabolomics across disease and biomarker portals",
    traitHint: "LDL",
  },
  {
    rsid: "rs738409",
    gene: "PNPLA3",
    summary: "Liver disease & transaminases across European, Asian & Middle Eastern cohorts",
    traitHint: "",
  },
];

export type ParseCompareQueryResult =
  | Readonly<{ ok: true; query: ParsedCompareQuery }>
  | Readonly<{ ok: false; problem: "empty" | "invalid"; message: string }>;

export function parseGenomeBuildParam(raw: string | undefined | null): GenomeBuild | null {
  if (!raw) return null;
  const cleaned = raw.trim().toUpperCase();
  if (cleaned === "GRCH38" || cleaned === "HG38" || cleaned === "38") return "GRCh38";
  if (cleaned === "GRCH37" || cleaned === "HG19" || cleaned === "37") return "GRCh37";
  return null;
}

/**
 * Parse a cross-biobank variant query: accepts either an rsID (`rs7903146`,
 * spanning both GRCh38 and GRCh37 biobanks) or a full variant identifier
 * (`10:112998590:C:T`, `chr10-112998590-C-T`, etc.).
 */
export function parseCompareQuery(
  raw: string | undefined | null,
  rawBuild?: string | undefined | null,
): ParseCompareQueryResult {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) {
    return {
      ok: false,
      problem: "empty",
      message: "Enter an rsID (e.g. rs7903146) or a variant ID (e.g. 10:112998590:C:T).",
    };
  }
  if (trimmed.length > 256) {
    return {
      ok: false,
      problem: "invalid",
      message: "Variant query must be at most 256 characters.",
    };
  }
  if (RSID_RE.test(trimmed)) {
    return {
      ok: true,
      query: {
        kind: "rsid",
        rsid: trimmed.toLowerCase(),
        raw: trimmed,
      },
    };
  }
  const parsed = parseDecodedVariantId(trimmed);
  if (parsed && (parsed.ref.length > 0 || parsed.alt.length > 0)) {
    const requestedBuild = parseGenomeBuildParam(rawBuild) ?? "GRCh38";
    return {
      ok: true,
      query: {
        kind: "variant_id",
        variant: parsed,
        canonicalId: canonicalVariantId(parsed),
        requestedBuild,
        raw: trimmed,
      },
    };
  }
  return {
    ok: false,
    problem: "invalid",
    message:
      "Enter a single rsID (such as rs7903146) or full variant ID with alleles (such as 10:112998590:C:T).",
  };
}

/** True when a free-text search query (e.g. from `/search`) can be launched directly into 16-biobank comparison. */
export function isComparableVariantQuery(raw: string | undefined | null): boolean {
  return parseCompareQuery(raw).ok;
}

export function globalVariantCompareHref(params: {
  q?: string;
  build?: GenomeBuild | null;
  trait?: string;
  from?: string;
}): string {
  const search = new URLSearchParams();
  if (params.q && params.q.trim()) search.set("q", params.q.trim());
  if (params.build) search.set("build", params.build);
  if (params.trait && params.trait.trim()) search.set("trait", params.trait.trim());
  if (params.from && params.from.trim()) search.set("from", params.from.trim());
  const qs = search.toString();
  return qs ? `${GLOBAL_VARIANT_COMPARE_PATH}?${qs}` : GLOBAL_VARIANT_COMPARE_PATH;
}

/** The text a query is addressed by in URLs, exports and filenames: the normalized rsID or the canonical variant ID. */
export function compareQueryText(query: ParsedCompareQuery): string {
  return query.kind === "rsid" ? query.rsid : query.canonicalId;
}

/** The compare page for a query and trait filter. A variant ID carries the build it was asked in. */
export function compareQueryHref(query: ParsedCompareQuery, trait: string): string {
  return globalVariantCompareHref({
    q: compareQueryText(query),
    build: query.kind === "variant_id" ? query.requestedBuild : undefined,
    trait: trait || undefined,
  });
}

/** The compare API URL for a query: `q`, then `extra` in its order, then `build` for a variant ID. */
export function compareApiUrl(query: ParsedCompareQuery, extra: Readonly<Record<string, string>>): string {
  const params = new URLSearchParams({ q: compareQueryText(query), ...extra });
  if (query.kind === "variant_id") params.set("build", query.requestedBuild);
  return `${GLOBAL_VARIANT_COMPARE_API_PATH}?${params}`;
}
