/**
 * What the variant page's outbound lookups answer, shared by the server that makes them and the
 * page that shows them (no `server-only`, so a client component can import it).
 *
 * The old PheWeb variant page asked three outside services about a variant after it loaded and
 * added a link for each that knew it: ClinVar (is there a record at this position), PubMed (how
 * many articles name each rsID) and Open Targets (does it have a page for the variant). A lookup
 * that found nothing, or could not be made, added nothing, so the answer carries only what is
 * worth a link.
 */
export type VariantLinks = Readonly<{
  /** ClinVar's records at the variant's position, any allele; null when there are none. */
  clinvar: Readonly<{ count: number }> | null;
  /** PubMed's articles per rsID, for the rsIDs that have any, in the order they were asked. */
  pubmed: ReadonlyArray<Readonly<{ rsid: string; count: number }>>;
  /** Open Targets Platform's id for the variant, when it has a page for it. */
  openTargets: Readonly<{ id: string }> | null;
}>;

export const NO_LINKS: VariantLinks = { clinvar: null, pubmed: [], openTargets: null };

/** As many rsIDs as the page's identity band names before it counts the rest. */
export const MAX_LOOKUP_RSIDS = 3;

export const isRsid = (value: string): boolean => /^rs\d{1,12}$/.test(value);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The route's answer, checked before the page believes it; anything else is "no links". */
export function parseVariantLinks(json: unknown): VariantLinks {
  if (!isRecord(json)) return NO_LINKS;
  const count = (value: unknown): number | null => (Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : null);
  const clinvar = isRecord(json.clinvar) && count(json.clinvar.count) !== null ? { count: json.clinvar.count as number } : null;
  const pubmed = Array.isArray(json.pubmed)
    ? json.pubmed.flatMap((entry): Array<{ rsid: string; count: number }> =>
        isRecord(entry) && typeof entry.rsid === "string" && isRsid(entry.rsid) && count(entry.count) !== null
          ? [{ rsid: entry.rsid, count: entry.count as number }]
          : [])
    : [];
  const openTargets = isRecord(json.openTargets) && typeof json.openTargets.id === "string" && /^[0-9XY]{1,2}_\d+_[ACGT]+_[ACGT]+$/.test(json.openTargets.id)
    ? { id: json.openTargets.id }
    : null;
  return { clinvar, pubmed: pubmed.slice(0, MAX_LOOKUP_RSIDS), openTargets };
}
