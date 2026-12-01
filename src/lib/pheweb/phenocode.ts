import type { Ancestry } from "@/lib/ancestry";

/**
 * PheWeb's unit is the *phenocode*; this app's unit is the (trait, ancestry)
 * series. This module is the only place that converts between them.
 *
 * The two facts that shape everything below:
 *
 *  1. Ancestry is NOT parsed out of the phenocode. Both `pheno-list.json` and
 *     `phenotypes.json` carry an explicit `ancestry` field, and that field is
 *     authoritative. Regexing `^[BPS]_` would work on today's cohort and break
 *     silently on the first trait whose own code begins `B_`.
 *  2. The trait id IS a prefix-strip, because PheWeb has no trait concept at
 *     all -- `dlab27_hba1c_percent` (All-mega) and `B_dlab27_hba1c_percent`
 *     (Bangladesh) are unrelated phenocodes to PheWeb, and only the shared
 *     suffix says they are the same phenotype.
 *
 * Do NOT strip the first underscore-delimited token unconditionally with
 * `phenocode.replace(/^[^_]+_/, "")`. That turns `dlab27_hba1c_percent` into
 * `hba1c_percent` while `B_dlab27_hba1c_percent` becomes `dlab27_hba1c_percent`
 * — silently splitting one phenotype into two partial trait keys.
 */

/** A phenocode as it appears on disk, plus what it resolves to. */
export interface SeriesKey {
  readonly phenocode: string;
  readonly trait: string;
  readonly ancestry: Ancestry;
}

/**
 * Work out each stratum's phenocode prefix from the data rather than hardcoding
 * `B_`/`P_`/`S_`.
 *
 * A shared initial token is only a candidate: another ancestry must name the
 * same suffix, either as a bare trait or behind its own consistent prefix.
 * This also works when the traits share further text (`B_fan31`, `B_fan32`)
 * or a stratum has only one trait. Without cross-ancestry evidence, preserve
 * the complete code rather than guessing that a trait's own `B_` is metadata.
 */
export function deriveAncestryPrefixes(
  entries: ReadonlyArray<{ phenocode: string; ancestry: Ancestry }>,
): ReadonlyMap<Ancestry, string> {
  const byAncestry = new Map<Ancestry, string[]>();
  for (const entry of entries) {
    const list = byAncestry.get(entry.ancestry);
    if (list) list.push(entry.phenocode);
    else byAncestry.set(entry.ancestry, [entry.phenocode]);
  }
  const candidatePrefixes = new Map<Ancestry, string>();
  for (const [ancestry, codes] of byAncestry) {
    const candidate = /^([A-Za-z]_).+/.exec(codes[0])?.[1] ?? "";
    candidatePrefixes.set(ancestry,
      candidate && codes.every((code) => code.startsWith(candidate) && code.length > candidate.length)
        ? candidate : "");
  }

  const owners = new Map<string, Set<Ancestry>>();
  const suffixOwners = new Map<string, Set<Ancestry>>();
  const addOwner = (index: Map<string, Set<Ancestry>>, key: string, ancestry: Ancestry) => {
    const existing = index.get(key);
    if (existing) existing.add(ancestry);
    else index.set(key, new Set([ancestry]));
  };
  for (const { phenocode, ancestry } of entries) {
    addOwner(owners, phenocode, ancestry);
    const prefix = candidatePrefixes.get(ancestry);
    if (prefix) addOwner(suffixOwners, phenocode.slice(prefix.length), ancestry);
  }
  const hasOtherOwner = (index: Map<string, Set<Ancestry>>, key: string, ancestry: Ancestry) => {
    const matches = index.get(key);
    return matches !== undefined && (matches.size > 1 || !matches.has(ancestry));
  };

  const prefixes = new Map<Ancestry, string>();
  for (const [ancestry, codes] of byAncestry) {
    const candidate = candidatePrefixes.get(ancestry)!;
    const supported = candidate && codes.some((code) => {
      const suffix = code.slice(candidate.length);
      return hasOtherOwner(owners, suffix, ancestry) || hasOtherOwner(suffixOwners, suffix, ancestry);
    });
    prefixes.set(ancestry, supported ? candidate : "");
  }
  return prefixes;
}

/**
 * Resolve every phenocode to a (trait, ancestry) pair, and prove the result.
 *
 * The proof matters more than the parse. A prefix rule that is subtly wrong
 * produces a catalog that still renders -- just with traits that have one
 * stratum instead of four, which reads as "this phenotype was only analysed in
 * one population" rather than as a bug.
 *
 * What is actually asserted here is one property: no (trait, ancestry) pair
 * resolves from two different phenocodes. That is what catches a prefix rule
 * that strips too little and lets two codes collapse onto one series.
 *
 * It does NOT catch a prefix rule that strips too much and fragments one
 * phenotype across several trait ids -- the ETL regex's failure mode -- because
 * fragmentation produces distinct, individually-valid keys. That case is caught
 * by the catalog test asserting every trait carries all four strata, which is a
 * property of this cohort rather than of the parse, so it lives with the data.
 */
export function buildSeriesKeys(
  entries: ReadonlyArray<{ phenocode: string; ancestry: Ancestry }>,
): readonly SeriesKey[] {
  const prefixes = deriveAncestryPrefixes(entries);
  const keys: SeriesKey[] = [];
  const seen = new Map<string, string>();

  for (const entry of entries) {
    const prefix = prefixes.get(entry.ancestry) ?? "";
    const trait = prefix.length > 0 && entry.phenocode.startsWith(prefix)
      ? entry.phenocode.slice(prefix.length)
      : entry.phenocode;
    if (trait.length === 0) {
      throw new Error(`Phenocode ${JSON.stringify(entry.phenocode)} is entirely an ancestry prefix`);
    }
    const pairKey = `${trait}\u0000${entry.ancestry}`;
    const previous = seen.get(pairKey);
    if (previous) {
      throw new Error(
        `Trait ${trait} / ancestry ${entry.ancestry} resolves from two phenocodes: ` +
          `${previous} and ${entry.phenocode}`,
      );
    }
    seen.set(pairKey, entry.phenocode);
    keys.push({ phenocode: entry.phenocode, trait, ancestry: entry.ancestry });
  }
  return keys;
}

/**
 * How many strata each trait actually has, for the "tested vs not tested"
 * distinction the UI draws. A trait missing a stratum was not analysed in that
 * population; it is not a null result.
 *
 * Each trait's strata come back in `order` (the registry's), not in the order
 * the data file listed them.
 */
export function ancestriesByTrait(
  keys: readonly SeriesKey[],
  order: readonly Ancestry[],
): ReadonlyMap<string, readonly Ancestry[]> {
  const map = new Map<string, Ancestry[]>();
  for (const key of keys) {
    const list = map.get(key.trait);
    if (list) list.push(key.ancestry);
    else map.set(key.trait, [key.ancestry]);
  }
  const rank = new Map(order.map((a, i) => [a, i]));
  for (const list of map.values()) {
    list.sort((a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0));
  }
  return map;
}
