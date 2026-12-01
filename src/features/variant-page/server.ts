import "server-only";
import type { Dataset } from "@/lib/datasets";
import { isNoValidRelease } from "@/lib/pheweb/paths";
import { PublicSourceError } from "@/lib/pheweb/public-http";
import { InvalidPublicData } from "@/lib/pheweb/public-model";
import { phewasResultSnapshot } from "@/lib/pheweb/result-snapshots";

import type { CapabilityIssue } from "@/features/visualizations-next/contracts";
import {
  getPhewasReleaseMetadata,
  type PhewasReleaseMetadata,
} from "@/features/visualizations-next/phewas/server";
import { encodeVariantPayload, type VariantDatasetPayload } from "@/features/variant-page/dataset";
import {
  variantPhewasSource as getVariantPhewasSource,
  type PhewasVariantInfo,
} from "@/lib/pheweb/phewas";

export type VariantPageData = Readonly<{
  variant: PhewasVariantInfo;
  release: PhewasReleaseMetadata;
  payload: VariantDatasetPayload;
}>;

export type VariantPageResult =
  | Readonly<{ status: "ready"; data: VariantPageData }>
  | Readonly<{ status: "not_found" }>
  | Readonly<{ status: "issue"; issue: CapabilityIssue }>;

const issue = (value: CapabilityIssue): VariantPageResult => ({ status: "issue", issue: value });

/**
 * Everything the variant page needs, from ONE source read.
 *
 * The page works on the whole variant client-side, so this returns the full
 * dataset as a validated columnar payload rather than a reduced model: nothing
 * here is sampled, binned or truncated. A `result_limit_exceeded` from the reader
 * is passed on as an issue rather than cut short, but the reader enforces no cap
 * today: the payload grows with the variant's trait count (about 264 KB gzipped
 * at 10,000 traits, the scale this site is built for).
 */
export async function loadVariantPage(
  dataset: Dataset,
  identity: Readonly<{ chrom: string; pos: number; ref: string; alt: string }>,
  dependencies: Readonly<{
    getVariantPhewasSource: typeof getVariantPhewasSource;
    getPhewasReleaseMetadata: typeof getPhewasReleaseMetadata;
  }> = { getVariantPhewasSource, getPhewasReleaseMetadata },
): Promise<VariantPageResult> {
  try {
    const source = await dependencies.getVariantPhewasSource(
      identity.chrom,
      identity.pos,
      identity.ref,
      identity.alt,
    );
    switch (source.status) {
      case "variant_not_found":
        return { status: "not_found" };
      case "release_object_missing":
      case "query_timeout":
        return issue({ status: "error", code: source.status, retryable: true, metadata: null });
      case "no_valid_release":
      case "source_invalid":
      case "result_limit_exceeded":
        return issue({ status: "unavailable", code: source.status, metadata: null });
      case "ready":
        break;
    }

    const snapshot = phewasResultSnapshot(dataset, source);
    const release = { ...await dependencies.getPhewasReleaseMetadata(dataset), snapshotId: snapshot.snapshotId, releaseKind: snapshot.releaseKind, sources: snapshot.sources };
    let payload: VariantDatasetPayload;
    try {
      payload = encodeVariantPayload(source.rows, source.ancestries);
    } catch (error) {
      // The public code is deliberately generic; the log keeps which cell was invalid.
      console.error("[variant-page] source rows failed validation", error);
      if (dataset.source === "public") throw new InvalidPublicData();
      return issue({ status: "unavailable", code: "source_invalid", metadata: null });
    }
    return { status: "ready", data: { variant: source.variant, release, payload } };
  } catch (error) {
    if (dataset.source === "public" && (error instanceof PublicSourceError || error instanceof InvalidPublicData)) {
      throw error;
    }
    if (isNoValidRelease(error)) {
      return issue({ status: "unavailable", code: "no_valid_release", metadata: null });
    }
    if (error instanceof InvalidPublicData) {
      console.error("[variant-page] public source data failed validation", error);
      return issue({ status: "unavailable", code: "source_invalid", metadata: null });
    }
    console.error("[variant-page] load failed", error);
    return issue({ status: "error", code: "unknown_failure", retryable: true, metadata: null });
  }
}
