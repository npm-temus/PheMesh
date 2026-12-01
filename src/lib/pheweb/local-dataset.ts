import "server-only";

import fs from "node:fs";
import path from "node:path";
import {
  DATASET_ANCESTRY_GROUPS,
  LOCAL_DATASET,
  PUBLIC_DATASETS,
  type Dataset,
  type DatasetAncestryGroup,
  type DatasetLdPopulation,
  type DatasetModality,
} from "@/lib/datasets";
import { COHORT_OVERLAP_GROUPS } from "@/lib/genomics/allele-alignment";

const VALID_ANCESTRY_GROUPS = new Set<DatasetAncestryGroup>([...DATASET_ANCESTRY_GROUPS, "Unverified"]);
const VALID_LD_POPULATIONS = new Set<DatasetLdPopulation>(["ALL", "AFR", "AMR", "EAS", "EUR", "SAS"]);
const KNOWN_OVERLAP_IDS = new Set<string>([
  ...COHORT_OVERLAP_GROUPS.map((g) => g.id.toLowerCase()),
  ...PUBLIC_DATASETS.map((d) => d.id.toLowerCase()),
]);
const CUSTOM_OVERLAP_GROUP_RE = /^custom:[a-z0-9][a-z0-9._-]{0,63}$/i;
const VALID_MODALITIES = new Set<DatasetModality>([
  "EHR & Disease",
  "Biomarkers & Labs",
  "Metabolomics",
  "Imaging",
  "Multi-domain",
]);

/** Metadata and notes travel with the mounted tree, independently of its optional results. */
export function localDatasetFile(file: string): string {
  if (!/^[\w./-]+\.md$/.test(file) || file.startsWith("/") || file.split("/").some((part) => part === ".." || part === "." || part === "")) {
    throw new TypeError("releaseNotesFile must be a relative Markdown path inside the dataset directory");
  }
  return `${localDatasetRoot()}${path.sep}${file}`;
}

function localDatasetRoot(): string {
  const configured = process.env.PHEWEB_DATA_DIR?.trim() || "./data";
  return path.isAbsolute(configured) ? configured : `${process.cwd()}${path.sep}${configured}`;
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`dataset.json ${field} must be non-empty text`);
  }
  return value.trim();
}

/** Local dataset record augmented with optional custodian-authored overlap declarations from `dataset.json`. */
export type LocalDatasetMetadata = Dataset & {
  /** Optional custodian-authored overlap group IDs shared with public cohorts (e.g. `["ukb"]`, `["finngen"]`). */
  readonly overlapGroups?: readonly string[];
  /** Explicit custodian attestation that the local cohort shares no participants with the 19 public biobanks. */
  readonly declaredDisjointPublic?: boolean;
};

export function parseLocalDatasetMetadata(value: unknown): LocalDatasetMetadata {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("dataset.json must be an object");
  }
  const row = value as Record<string, unknown>;
  if (row.schemaVersion !== 1) throw new TypeError("dataset.json schemaVersion must be 1");
  if (row.identityStatus !== "confirmed" && row.identityStatus !== "unverified") {
    throw new TypeError("dataset.json identityStatus must be confirmed or unverified");
  }
  // The local reader and gene resources currently support GRCh38 only.
  if (row.genomeBuild !== "GRCh38") throw new TypeError("the local reader requires genomeBuild GRCh38");
  const name = text(row.name, "name");
  const provenance = text(row.provenance, "provenance");
  const methods = row.methods === undefined ? [] : row.methods;
  if (!Array.isArray(methods)) throw new TypeError("dataset.json methods must be an array");
  const parsedMethods = methods.map((method: unknown) => {
    if (typeof method !== "object" || method === null || Array.isArray(method)) throw new TypeError("dataset.json methods entries must be objects");
    const entry = method as Record<string, unknown>;
    return { title: text(entry.title, "methods.title"), text: text(entry.text, "methods.text") };
  });
  const releaseNotesFile = row.releaseNotesFile === undefined ? undefined : text(row.releaseNotesFile, "releaseNotesFile");
  if (releaseNotesFile) localDatasetFile(releaseNotesFile);

  let ancestryGroup: DatasetAncestryGroup = LOCAL_DATASET.ancestryGroup;
  if (row.ancestryGroup !== undefined) {
    const raw = text(row.ancestryGroup, "ancestryGroup");
    if (!VALID_ANCESTRY_GROUPS.has(raw as DatasetAncestryGroup)) {
      throw new TypeError("dataset.json ancestryGroup must be one of East Asian, European, African, South Asian, Admixed American, Multi-ancestry, Middle Eastern, or Unverified");
    }
    ancestryGroup = raw as DatasetAncestryGroup;
  }

  let binaryEffectScale: "log_odds" | undefined = LOCAL_DATASET.binaryEffectScale;
  if (row.binaryEffectScale !== undefined) {
    if (row.binaryEffectScale !== "log_odds") {
      throw new TypeError("dataset.json binaryEffectScale must be log_odds when supplied");
    }
    binaryEffectScale = "log_odds";
  }

  let defaultLdPopulation: DatasetLdPopulation | undefined = LOCAL_DATASET.defaultLdPopulation;
  if (row.defaultLdPopulation !== undefined) {
    const raw = text(row.defaultLdPopulation, "defaultLdPopulation");
    if (!VALID_LD_POPULATIONS.has(raw as DatasetLdPopulation)) {
      throw new TypeError("dataset.json defaultLdPopulation must be ALL, AFR, AMR, EAS, EUR, or SAS");
    }
    defaultLdPopulation = raw as DatasetLdPopulation;
  }

  let modality: DatasetModality = LOCAL_DATASET.modality;
  if (row.modality !== undefined) {
    const raw = text(row.modality, "modality");
    if (!VALID_MODALITIES.has(raw as DatasetModality)) {
      throw new TypeError("dataset.json modality must be a supported modality");
    }
    modality = raw as DatasetModality;
  }

  let overlapGroups: string[] | undefined;
  if (row.overlapGroups !== undefined) {
    if (!Array.isArray(row.overlapGroups)) {
      throw new TypeError("dataset.json overlapGroups must be an array of non-empty strings");
    }
    const parsedGroups: string[] = [];
    const seen = new Set<string>();
    for (const entry of row.overlapGroups) {
      const cleaned = text(entry, "overlapGroups");
      const key = cleaned.toLowerCase();
      if (!KNOWN_OVERLAP_IDS.has(key) && !CUSTOM_OVERLAP_GROUP_RE.test(key)) {
        throw new TypeError(
          `dataset.json overlapGroups entry "${cleaned}" is not a registered overlap group or public dataset ID; use a known ID or prefix custom internal tags with "custom:"`,
        );
      }
      if (!seen.has(key)) {
        seen.add(key);
        parsedGroups.push(key);
      }
    }
    overlapGroups = parsedGroups;
  }

  let declaredDisjointPublic: boolean | undefined;
  if (row.declaredDisjointPublic !== undefined) {
    if (typeof row.declaredDisjointPublic !== "boolean") {
      throw new TypeError("dataset.json declaredDisjointPublic must be a boolean");
    }
    declaredDisjointPublic = row.declaredDisjointPublic;
  }

  if (declaredDisjointPublic === true && overlapGroups && overlapGroups.length > 0) {
    throw new TypeError(
      "dataset.json cannot set declaredDisjointPublic: true alongside non-empty overlapGroups",
    );
  }

  return {
    ...LOCAL_DATASET,
    name,
    shortName: row.shortName === undefined ? name : text(row.shortName, "shortName"),
    description: text(row.description, "description"),
    genomeBuild: row.genomeBuild,
    ancestryGroup,
    modality,
    ...(binaryEffectScale ? { binaryEffectScale } : {}),
    ...(defaultLdPopulation ? { defaultLdPopulation } : {}),
    ...(overlapGroups !== undefined ? { overlapGroups } : {}),
    ...(declaredDisjointPublic !== undefined ? { declaredDisjointPublic } : {}),
    identityStatus: row.identityStatus,
    provenance,
    participants: row.participants === undefined ? "Not supplied" : text(row.participants, "participants"),
    methods: parsedMethods,
    releaseNotesFile,
  };
}

const LOCAL_DATASET_CACHE = Symbol.for("pheweb.local-dataset.v1");
type LocalDatasetCacheEntry = { identity: string; dataset: LocalDatasetMetadata };
type LocalDatasetCache = Map<string, LocalDatasetCacheEntry>;

function datasetCache(): LocalDatasetCache {
  const scope = globalThis as typeof globalThis & { [LOCAL_DATASET_CACHE]?: LocalDatasetCache };
  return (scope[LOCAL_DATASET_CACHE] ??= new Map());
}

const INVALID_LOCAL_DATASET: LocalDatasetMetadata = {
  ...LOCAL_DATASET,
  genomeBuild: null,
  provenance: "Dataset metadata is invalid or incompatible with this reader. Cohort identity and genome build are unverified; association views are unavailable until it is corrected.",
};

/** Missing or invalid metadata must never turn into a claim about a different cohort. */
export function getLocalDataset(): LocalDatasetMetadata {
  const file = `${localDatasetRoot()}${path.sep}dataset.json`;
  const cache = datasetCache();
  let stat: fs.Stats;
  try {
    stat = fs.statSync(/* turbopackIgnore: true */ file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      cache.delete(file);
      return LOCAL_DATASET;
    }
    console.error("[pheweb] dataset.json is unreadable; showing an unverified local dataset:", error);
    return INVALID_LOCAL_DATASET;
  }
  const identity = stat.isFile()
    ? `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
    : null;
  const cached = cache.get(file);
  if (identity !== null && cached && cached.identity === identity) {
    return cached.dataset;
  }
  let dataset: LocalDatasetMetadata;
  try {
    if (!stat.isFile()) throw new TypeError("dataset.json must be a regular file");
    // This is a runtime mount, excluded from the application bundle.
    dataset = parseLocalDatasetMetadata(JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      cache.delete(file);
      return LOCAL_DATASET;
    }
    console.error("[pheweb] dataset.json is unreadable; showing an unverified local dataset:", error);
    dataset = INVALID_LOCAL_DATASET;
  }
  if (identity !== null) {
    if (cache.size >= 8 && !cache.has(file)) cache.delete(cache.keys().next().value!);
    cache.set(file, { identity, dataset });
  }
  return dataset;
}
