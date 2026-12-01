import "server-only";

import { requireGenomeBuild } from "@/features/visualizations-next/contracts";
import { datasetHref, type Dataset } from "@/lib/datasets";
import { searchAutocomplete } from "@/lib/pheweb/autocomplete";
import { isNoValidRelease } from "@/lib/pheweb/paths";
import { withProvenanceCapture } from "@/lib/pheweb/provenance";
import { publicVariantByGroup } from "@/lib/pheweb/public-adapter";
import { PublicSourceError } from "@/lib/pheweb/public-http";
import { InvalidPublicData, publicLabels } from "@/lib/pheweb/public-model";
import { publicSearch, publicSearchRoute, publicStrata, publicVariant } from "@/lib/pheweb/public-source";
import { variantPhewas } from "@/lib/pheweb/tabix";
import { safeNextPath } from "@/lib/safe-next-path";
import type { Suggestion, SuggestionKind } from "@/lib/search-kinds";
import { canonicalVariantId, parseDecodedVariantId, type ParsedVariant } from "@/lib/variants";

/**
 * One query, asked of one dataset. The all-datasets search calls this once per dataset and
 * keeps the answers apart: studies differ in genome build, phenotype coding and sample size,
 * so nothing here ranks or merges across them.
 */

/**
 * How long a row waits before it says so. Shorter than the 15 s a source request is allowed:
 * the request carries on and fills the cache, so trying again is answered at once. Ten seconds
 * because a position without alleles is a scan of the source's variant index, measured at
 * 2.6-6.4 s (2026-11-11); six cut the slower sources off mid-answer.
 */
export const DISPLAY_DEADLINE_MS = 10_000;

/** As many local rows as the page can show: five per kind, and the local search caps at 25. */
const LOCAL_ROWS = 25;

export interface SearchRow {
  kind: SuggestionKind;
  label: string;
  /** What the label alone leaves out: a category, a chromosome, the variant an rsID names. */
  detail: string | null;
  href: string;
}

export type DatasetSearchResult =
  | {
      status: "ready";
      rows: SearchRow[];
      /**
       * When the source was actually asked, which on a cached answer is earlier than now.
       * Null where nothing was fetched: the local dataset is read from its files.
       */
      retrievedAt: string | null;
    }
  /** The source did not answer, or answered with an error. */
  | { status: "unavailable" }
  /** Still waiting when the display deadline passed. */
  | { status: "slow" }
  /** The source answered with something this app does not accept. */
  | { status: "invalid" }
  /** The local dataset has no readable release. */
  | { status: "no_data" };

/** The variant a full id names, or null for any other text. */
function typedVariant(text: string): ParsedVariant | null {
  const route = publicSearchRoute(text);
  return route.kind === "variant" ? parseDecodedVariantId(route.id) : null;
}

/**
 * A variant this dataset was found to hold. The search box takes a full id on trust and lets
 * the variant page 404; here the question is which datasets have it, so each one is asked.
 */
function variantRow(dataset: Dataset, variant: ParsedVariant, rsids: readonly string[], results: number): SearchRow {
  const id = canonicalVariantId(variant);
  const count = `${results.toLocaleString("en-US")} association ${results === 1 ? "result" : "results"}`;
  return { kind: "variant", label: id, detail: [rsids.join(", "), count].filter(Boolean).join(" · "), href: datasetHref(dataset, "variant", id) };
}

/**
 * A complete rsID means that variant. The sources complete a prefix, so `rs7903146` also
 * brings back `rs79031462` and its neighbours: kept only when the one asked for is absent.
 */
function exactRsid(text: string, rows: SearchRow[]): SearchRow[] {
  if (!/^rs\d+$/i.test(text)) return rows;
  const wanted = text.toLowerCase();
  const names = (row: SearchRow) => `${row.label} ${row.detail ?? ""}`.toLowerCase().split(/[^a-z0-9]+/).includes(wanted);
  return rows.some((row) => row.kind === "variant" && names(row))
    ? rows.filter((row) => row.kind !== "variant" || names(row))
    : rows;
}

const LOCAL_SECTION: Partial<Record<SuggestionKind, string>> = { trait: "pheno", gene: "gene", variant: "variant" };

/** A local suggestion as a row with its own destination; the search box builds the same paths from `kind`. */
function localRow(dataset: Dataset, suggestion: Suggestion): SearchRow[] {
  const section = LOCAL_SECTION[suggestion.kind];
  const rawHref = suggestion.href ?? (section ? datasetHref(dataset, section, suggestion.value) : null);
  if (!rawHref) return [];
  const href = safeNextPath(rawHref);
  if (href === "/") return [];
  return [{ kind: suggestion.kind, label: suggestion.label, detail: suggestion.extra, href }];
}

async function searchLocal(dataset: Dataset, text: string): Promise<DatasetSearchResult> {
  if (dataset.genomeBuild !== "GRCh38") return { status: "no_data" };
  // Yield once so public HTTP fetches launch before synchronous disk/SQLite reads block the loop.
  await Promise.resolve();
  try {
    // Parse directly with `parseDecodedVariantId` rather than `publicSearchRoute` so
    // canonical empty-allele indels (e.g. `1:999999999:C:`) seek the local release and
    // return empty rows when absent instead of falling through to autocomplete echoes.
    const variant = parseDecodedVariantId(text);
    if (variant) {
      const hit = await variantPhewas(variant);
      return { status: "ready", rows: hit ? [variantRow(dataset, variant, hit.rsids, hit.cells.length)] : [], retrievedAt: null };
    }
    const rows = searchAutocomplete(text, LOCAL_ROWS, undefined, requireGenomeBuild(dataset.genomeBuild));
    return { status: "ready", rows: exactRsid(text, rows.flatMap((row) => localRow(dataset, row))), retrievedAt: null };
  } catch (error) {
    if (isNoValidRelease(error)) return { status: "no_data" };
    console.error("[global-search] local search failed:", error);
    return { status: "unavailable" };
  }
}

async function publicRows(dataset: Dataset, text: string): Promise<SearchRow[]> {
  const variant = typedVariant(text);
  if (!variant) return (await publicSearch(dataset, text)).map((row) => ({ kind: row.type, label: row.label, detail: null, href: row.href }));
  const id = `${variant.chrom}-${variant.pos}-${variant.ref}-${variant.alt}`;
  if (dataset.publicApi === "pheweb2") {
    const strata = await publicStrata(dataset);
    const supplied = (await publicVariantByGroup(dataset, id, strata, (group) => group.sourceCode)).map(({ found }) => found);
    if (supplied.length === 0) return [];
    const rsids = [...new Set(supplied.flatMap((found) => publicLabels(found.identity.rsids)))];
    const results = supplied.reduce(
      (sum, found) => sum + found.rows.filter((row) => row.pval !== null).length,
      0,
    );
    return [variantRow(dataset, variant, rsids, results)];
  }
  try {
    const found = await publicVariant(dataset, id);
    return [variantRow(dataset, variant, publicLabels(found.identity.rsids), found.rows.filter((row) => row.pval !== null).length)];
  } catch (error) {
    if (error instanceof PublicSourceError && error.reason === "not_found") return [];
    throw error;
  }
}

async function searchPublic(dataset: Dataset, text: string): Promise<DatasetSearchResult> {
  try {
    const { value: rows, receipts } = await withProvenanceCapture(() => publicRows(dataset, text));
    const retrieved = receipts.map((receipt) => receipt.retrievedAt).sort();
    return { status: "ready", rows: exactRsid(text, rows), retrievedAt: retrieved[0] ?? null };
  } catch (error) {
    if (error instanceof InvalidPublicData) return { status: "invalid" };
    if (error instanceof PublicSourceError) return error.reason === "not_found" ? { status: "ready", rows: [], retrievedAt: null } : { status: "unavailable" };
    console.error(`[global-search] ${dataset.id} search failed:`, error);
    return { status: "unavailable" };
  }
}

/**
 * Never rejects: one dataset's failure is that dataset's answer, not the page's.
 */
export async function searchDataset(dataset: Dataset, text: string): Promise<DatasetSearchResult> {
  const answer = dataset.source === "public" ? searchPublic(dataset, text) : searchLocal(dataset, text);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<DatasetSearchResult>((resolve) => {
    timer = setTimeout(() => resolve({ status: "slow" }), DISPLAY_DEADLINE_MS);
  });
  try {
    return await Promise.race([answer, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
