export type ReleaseKind = "manifest" | "upstream_release" | "live_fingerprint";

export type DatasetProvenance = Readonly<{
  datasetId: string;
  releaseId: string;
  releaseKind: ReleaseKind;
}>;

/** A receipt describes evidence actually read, rather than a new fetch on cache hit. */
export type SourceReceipt = Readonly<{
  sourceId: string;
  contentDigest: string;
  retrievedAt: string;
  identityKind: "content" | "live_file";
  etag?: string;
  lastModified?: string;
}>;

export type ResultSnapshot = DatasetProvenance & Readonly<{
  snapshotId: string;
  sources: readonly SourceReceipt[];
}>;
