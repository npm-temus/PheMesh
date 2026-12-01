import "server-only";
import { requireGenomeBuild } from "@/features/visualizations-next/contracts";
import { datasetHref, type Dataset } from "@/lib/datasets";
import { PRIVATE_NO_STORE } from "@/lib/private-headers";
import { NextRequest, NextResponse } from "next/server";
import { searchAutocomplete } from "@/lib/pheweb/autocomplete";
import { isNoValidRelease } from "@/lib/pheweb/paths";
import { PublicSourceError, segment } from "@/lib/pheweb/public-http";
import { InvalidPublicData, type PublicAssociation } from "@/lib/pheweb/public-model";
import { publicPhenotypes, publicSearch } from "@/lib/pheweb/public-source";
import { SUGGESTION_KINDS, isSuggestionKind, type WireSuggestion } from "@/lib/search-kinds";
import { wordMatcher } from "@/lib/search-text";
import { formatCategoryLabel } from "@/lib/utils";

const DEFAULT_LIMIT = 10;
const MIN_QUERY_LENGTH = 2;

/** A request-size bound, NOT a security boundary: `q` becomes an `ILIKE '%…%'`
 *  pattern, and the longest thing anyone can usefully type here is a variant
 *  id, whose long part is an indel allele. 128 leaves room for one of those and
 *  rejects the pathological rest. */
const MAX_QUERY_LENGTH = 128;

/** Phenotype codes in natural order (`2` before `10`), built once rather than per comparison. */
const CODE_COLLATOR = new Intl.Collator("en", { numeric: true });

function scoreTraitSuggestion(needle: string, row: WireSuggestion): number {
  const value = row.value.toLowerCase();
  const label = row.label.toLowerCase();
  return (
    Number(value === needle || label === needle) * 4 +
    Number(value.startsWith(needle)) * 2 +
    Number(label.startsWith(needle))
  );
}

/** Search a public dataset's cached phenotype catalog directly rather than post-filtering upstream's mixed cap. */
async function publicTraitSuggestions(
  dataset: Dataset,
  q: string,
  cappedLimit: number,
): Promise<WireSuggestion[]> {
  if (q.length < MIN_QUERY_LENGTH) return [];
  const matches = wordMatcher<PublicAssociation>(
    q,
    (row) => `${row.label ?? ""} ${row.phenocode ?? ""} ${row.category ?? ""}`,
  );
  const found = new Map<string, WireSuggestion>();
  for (const row of await publicPhenotypes(dataset)) {
    const code = row.phenocode;
    if (!code || found.has(code) || !matches(row)) continue;
    try {
      segment(code);
    } catch {
      continue;
    }
    found.set(code, {
      type: "trait",
      value: code,
      label: row.label ?? code,
      sublabel: row.category ? formatCategoryLabel(row.category) : dataset.shortName,
      href: datasetHref(dataset, "pheno", code),
    });
  }
  const needle = q.toLowerCase();
  return [...found.values()]
    .map((row) => ({ row, score: scoreTraitSuggestion(needle, row) }))
    .sort((a, b) =>
      b.score - a.score ||
      a.row.value.length - b.row.value.length ||
      CODE_COLLATOR.compare(a.row.value, b.row.value))
    .slice(0, cappedLimit)
    .map(({ row }) => row);
}

/** `Number(null)` is 0 and 0 is finite, so a `Number.isFinite` fallback never
 *  fires for an ABSENT parameter — it yields 0, which the query clamps to
 *  LIMIT 1. Test presence before parsing. */
function parseLimit(raw: string | null): number {
  if (raw === null) return DEFAULT_LIMIT;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_LIMIT;
}

export async function handleAutocompleteRequest(request: NextRequest, dataset: Dataset) {
  const { searchParams } = new URL(request.url);
  const q = (searchParams.get("q") ?? "").trim();
  const limit = parseLimit(searchParams.get("limit"));

  if (q.length > MAX_QUERY_LENGTH) {
    return NextResponse.json(
      { error: `q must be at most ${MAX_QUERY_LENGTH} characters` },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  /* An omitted `scope` means "all kinds", and so does a present-but-empty one:
     `searchParams.get` returns "" for `?scope=`, which is what a URL builder
     emits by accident rather than a kind anyone meant to name. Only a non-empty
     unrecognised value is rejected — silently widening THAT to "all" returns
     rows the caller did not ask for rather than telling it so. */
  const rawScope = searchParams.get("scope");
  const requestedScope = rawScope === null || rawScope === "" ? null : rawScope;
  if (requestedScope !== null && !isSuggestionKind(requestedScope)) {
    return NextResponse.json(
      { error: `scope must be one of ${SUGGESTION_KINDS.join(", ")}` },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }
  const scope = requestedScope === null ? undefined : requestedScope;

  try {
    if (dataset.source === "public") {
      const cappedLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
      if (scope === "trait") {
        const suggestions = await publicTraitSuggestions(dataset, q, cappedLimit);
        return NextResponse.json({ suggestions }, { headers: PRIVATE_NO_STORE });
      }
      const rows = await publicSearch(dataset, q);
      const suggestions = rows
        .filter((row) => !scope || row.type === scope)
        .slice(0, cappedLimit)
        .map((row): WireSuggestion => ({ type: row.type, value: row.value, label: row.label, sublabel: dataset.shortName, href: row.href }));
      return NextResponse.json({ suggestions }, { headers: PRIVATE_NO_STORE });
    }
    if (dataset.genomeBuild !== "GRCh38") {
      return NextResponse.json({ error: "source_unavailable" }, { status: 503, headers: PRIVATE_NO_STORE });
    }
    const rows = await searchAutocomplete(q, limit, scope, requireGenomeBuild(dataset.genomeBuild));
    const suggestions = rows.map((r): WireSuggestion => ({
      type: r.kind,
      value: r.value,
      label: r.label,
      sublabel: r.extra,
      // Only the kinds that decide their own destination (domain, locus) have one; JSON
      // leaves the key out of the rest, so they keep exactly the shape they always had.
      href: r.href,
    }));
    return NextResponse.json({ suggestions }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    if (isNoValidRelease(error)) {
      return NextResponse.json({ error: "source_unavailable" }, { status: 503, headers: PRIVATE_NO_STORE });
    }
    if (error instanceof PublicSourceError && error.reason === "not_found") {
      return NextResponse.json({ error: "result_not_found" }, { status: 404, headers: PRIVATE_NO_STORE });
    }
    if (error instanceof InvalidPublicData) {
      return NextResponse.json({ error: "source_invalid" }, { status: 422, headers: PRIVATE_NO_STORE });
    }
    if (error instanceof PublicSourceError) {
      return NextResponse.json({ error: "source_unavailable" }, { status: 503, headers: PRIVATE_NO_STORE });
    }
    console.error("[api/search/autocomplete]", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500, headers: PRIVATE_NO_STORE },
    );
  }
}
