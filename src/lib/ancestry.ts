/**
 * The ancestry model: which strata a release has, and how each one is shown.
 *
 * Nothing in this file names a cohort. A release declares its strata in
 * `pheno-list.json` (an `ancestry` on every entry) and may describe how to
 * present them in an optional `ancestries.json` beside it; switch the data and
 * the strata, their order, labels and colours follow it. The one thing a name
 * can never tell us is whether a stratum POOLS the others (and so must not be
 * counted as an independent replication of them). That is a claim about how the
 * release was analysed, so it defaults to `false` and is declared, never guessed.
 *
 * Shared by server and browser: no filesystem access and no catalog here. The
 * server builds the registry once per release (`catalog.ancestries`), and the
 * browser receives the same plain list, through `AncestryProvider` or inside a
 * payload that has to describe itself.
 */

/**
 * A stratum's id: the lower-cased, hyphenated form of the spelling the data
 * uses, e.g. `Srilanka` -> `srilanka`. It is URL-visible (`?ancestry=`), so a
 * release that renames a stratum breaks links to it. Plain `string` on purpose:
 * the set is a property of the data, not of the code.
 */
export type Ancestry = string;

/** A URL-visible identity uses the same bounded text size as the request parsers. */
export const MAX_ANCESTRY_ID_LENGTH = 512;

export interface AncestryInfo {
  readonly id: Ancestry;
  /** What the reader sees. The data's own spelling unless `ancestries.json` says otherwise. */
  readonly label: string;
  /** `#rrggbb`. One colour per stratum for every chart, table and legend. */
  readonly color: string;
  /** Combines the other strata, so it is not an independent replication of them. */
  readonly pooled: boolean;
}

/** How `ancestries.json` describes one stratum. Everything but `id` is optional. */
export interface AncestryDeclaration {
  /** Any spelling that slugs to the stratum's id: `Sri Lanka`, `sri_lanka`, `sri-lanka`... */
  readonly id: string;
  readonly label?: string;
  readonly color?: string;
  readonly pooled?: boolean;
}

/**
 * The slug for a source spelling, or null when it is empty or exceeds the ID limit.
 *
 * Anything that is not a letter or a digit becomes a hyphen, so the result is
 * always safe in a URL, a DOM id and a `key`. The old rule (trim, lower-case,
 * whitespace and underscores to hyphens) is a subset of this one, which is why
 * `Srilanka` is still `srilanka` and existing links keep working.
 */
export function slugifyAncestry(raw: unknown): Ancestry | null {
  if (typeof raw !== "string") return null;
  const slug = raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug.length > 0 && slug.length <= MAX_ANCESTRY_ID_LENGTH ? slug : null;
}

/** True when `value` is already a slug, i.e. could be an id. Says nothing about whether a release has it. */
export function isAncestrySlug(value: string): boolean {
  return slugifyAncestry(value) === value;
}

/** A readable name for an id nobody described: `all-mega` -> `All-mega`. */
export function labelFromSlug(id: string): string {
  return id.length > 0 ? `${id.charAt(0).toUpperCase()}${id.slice(1)}` : id;
}

/** For an id the registry does not know (a stale link, a payload from another release). */
export const UNKNOWN_ANCESTRY_COLOR = "#596170";

/**
 * CVD-safe colours handed to strata `ancestries.json` did not colour, in registry order.
 * Every swatch meets >= 4.6:1 contrast on white, avoids significant red and brand purple,
 * and maintains strong separation under deuteranopia, protanopia, and tritanopia. Past the
 * sixth stratum they repeat; declare colours in `ancestries.json` for a release with more.
 */
export const FALLBACK_ANCESTRY_PALETTE = [
  "#0072b2",
  "#c45100",
  "#00827f",
  "#882255",
  "#1f2937",
  "#9a3412",
] as const;

const compareCodeUnits = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export interface AncestryRegistry {
  readonly ancestries: readonly AncestryInfo[];
  /** Strata the data has that `ancestries.json` does not mention (they got defaults). Empty without a file. */
  readonly undeclared: readonly Ancestry[];
  /** Strata `ancestries.json` mentions that the data does not have (ignored). */
  readonly unused: readonly Ancestry[];
}

/**
 * The release's strata, from the spellings its data uses and, optionally, what
 * `ancestries.json` says about them.
 *
 * The set is ALWAYS what the data has: a declaration for a stratum the data
 * lacks is ignored, so a stale file cannot make the page offer a stratum nobody
 * analysed.
 *
 * Order is declared order first, then the undeclared strata by id. It is never
 * the data file's order: `strongestSeries` breaks p-value ties by registry
 * position, and a tie must not resolve differently because a release listed
 * its strata in another order.
 *
 * `observed` holds raw spellings (duplicates welcome); the first spelling seen
 * for an id is the default label, so the data's own capitalisation survives.
 * Throws a plain Error for a spelling with no usable characters or an id
 * declared twice; the catalog reports those as an unreadable release.
 */
export function buildAncestryRegistry(
  observed: readonly string[],
  declared: readonly AncestryDeclaration[] | null,
): AncestryRegistry {
  const spelling = new Map<Ancestry, string>();
  for (const raw of observed) {
    const id = slugifyAncestry(raw);
    if (id === null) throw new Error(`${JSON.stringify(raw)} is not a usable ancestry name`);
    if (!spelling.has(id)) spelling.set(id, raw.trim());
  }

  const declarations = new Map<Ancestry, AncestryDeclaration>();
  for (const entry of declared ?? []) {
    const id = slugifyAncestry(entry.id);
    if (id === null) throw new Error(`${JSON.stringify(entry.id)} is not a usable ancestry name`);
    if (declarations.has(id)) throw new Error(`ancestry ${JSON.stringify(id)} is declared twice`);
    declarations.set(id, entry);
  }

  const ids = [
    ...[...declarations.keys()].filter((id) => spelling.has(id)),
    ...[...spelling.keys()].filter((id) => !declarations.has(id)).sort(compareCodeUnits),
  ];

  // A colour someone chose is never handed out again as a fallback.
  const chosen = new Set(ids.flatMap((id) => {
    const color = declarations.get(id)?.color;
    return color ? [color.toLowerCase()] : [];
  }));
  const free = FALLBACK_ANCESTRY_PALETTE.filter((color) => !chosen.has(color));
  const palette = free.length > 0 ? free : FALLBACK_ANCESTRY_PALETTE;
  let next = 0;

  const ancestries = ids.map((id): AncestryInfo => {
    const declaration = declarations.get(id);
    return {
      id,
      label: declaration?.label ?? spelling.get(id) ?? labelFromSlug(id),
      color: declaration?.color?.toLowerCase() ?? palette[next++ % palette.length],
      pooled: declaration?.pooled ?? false,
    };
  });

  return {
    ancestries,
    undeclared: declared === null ? [] : ids.filter((id) => !declarations.has(id)),
    unused: [...declarations.keys()].filter((id) => !spelling.has(id)),
  };
}

/** A registry list with the lookups every consumer needs. */
export interface AncestryLookup {
  readonly list: readonly AncestryInfo[];
  readonly ids: readonly Ancestry[];
  /** The strata that are not pooled: the independent populations. */
  readonly cohorts: readonly AncestryInfo[];
  /** The strata that pool the others. */
  readonly pooled: readonly AncestryInfo[];
  /** Whether the release has this stratum. */
  has(id: string): boolean;
  /** Registry position, or -1. */
  indexOf(id: string): number;
  /** Never undefined: an id the registry does not know gets a readable placeholder. */
  info(id: string): AncestryInfo;
  label(id: string): string;
  color(id: string): string;
  isPooled(id: string): boolean;
}

const lookups = new WeakMap<readonly AncestryInfo[], AncestryLookup>();

export function createAncestryLookup(list: readonly AncestryInfo[]): AncestryLookup {
  const cached = lookups.get(list);
  if (cached) return cached;
  const byId = new Map(list.map((info, index) => [info.id, { info, index }]));
  const info = (id: string): AncestryInfo =>
    byId.get(id)?.info ?? { id, label: labelFromSlug(id), color: UNKNOWN_ANCESTRY_COLOR, pooled: false };
  const lookup: AncestryLookup = {
    list,
    ids: list.map((entry) => entry.id),
    cohorts: list.filter((entry) => !entry.pooled),
    pooled: list.filter((entry) => entry.pooled),
    has: (id) => byId.has(id),
    indexOf: (id) => byId.get(id)?.index ?? -1,
    info,
    label: (id) => info(id).label,
    color: (id) => info(id).color,
    isPooled: (id) => info(id).pooled,
  };
  lookups.set(list, lookup);
  return lookup;
}

/** What `useAncestries` returns outside a provider: knows nothing, but never throws. */
export const EMPTY_ANCESTRY_LOOKUP: AncestryLookup = createAncestryLookup([]);

/* ------------------------------------------------------------------------ copy
 * Sentences that used to say "the other three" in the source.
 * They are derived from the registry so they stay true when the strata change.
 */

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"] as const;

/** `3` -> `three`; past ten, the digits. */
export function numberWord(n: number): string {
  return NUMBER_WORDS[n] ?? String(n);
}

/** "A", "A and B", "A, B and C". */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

const pluralPopulations = (n: number) => (n === 1 ? "population" : "populations");

/**
 * Shown next to λ_GC for a pooled stratum. Pooled strata are annotated, not
 * hidden: the release does not say whether the pooled value was already
 * corrected for inflation, and hiding a number we cannot interpret is worse than
 * showing it with its caveat.
 */
export function lambdaCaveat(lookup: AncestryLookup, id: string): string {
  const populations = lookup.cohorts.length;
  const scope = populations > 0
    ? `${lookup.label(id)} pools the ${numberWord(populations)} ${pluralPopulations(populations)}.`
    : `${lookup.label(id)} pools overlapping strata.`;
  return (
    `${scope} ` +
    "If the upstream analysis already corrected for genomic inflation, this value is ~1 by construction rather than by evidence."
  );
}

/** Tooltip for a pooled column: "Pools Bangladesh, Pakistan and Sri Lanka". */
export function pooledTitle(lookup: AncestryLookup): string {
  if (lookup.cohorts.length === 0) return "Pooled stratum";
  return `Pools ${joinNames(lookup.cohorts.map((entry) => entry.label))}`;
}

/**
 * The sentence that stops a pooled stratum being read as an independent
 * replication (or, on the phenotype page, an independent group), or "" when the
 * release has no pooled stratum.
 */
export function pooledNotIndependentSentence(lookup: AncestryLookup, noun: "replication" | "group" = "replication"): string {
  const pooled = lookup.pooled;
  if (pooled.length === 0 || lookup.cohorts.length === 0) return "";
  const names = joinNames(pooled.map((entry) => entry.label));
  if (pooled.length === 1) {
    return `${names} pools the other ${numberWord(lookup.list.length - 1)}, so it is not an independent ${noun}.`;
  }
  return `${names} each pool the other populations, so none of them is an independent ${noun}.`;
}
