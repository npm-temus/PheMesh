import "server-only";
import { getDataset, type Dataset } from "@/lib/datasets";
import { publicDatasetContext } from "./dataset-context";

export type UpstreamDownloadLink = Readonly<{ href: string; label: string }>;

/** Use declared source groups; a UI slug is not an upstream stratification code. */
export function upstreamStatisticsLink(dataset: Dataset, trait: string, ancestry: string): UpstreamDownloadLink | null {
  const registered = getDataset(dataset.id);
  const context = publicDatasetContext();
  if (dataset.source !== "public" || registered?.url !== dataset.url || context?.dataset.id !== dataset.id || !/^[A-Za-z0-9_.-]{1,200}$/.test(trait) || trait === "." || trait === "..") return null;
  if (dataset.publicApi === "pheweb2") {
    const group = context.stratifications?.get(ancestry);
    if (!group || !/^[a-z0-9_-]{1,64}\.[a-z0-9_-]{1,64}$/i.test(group)) return null;
    // The upstream default whole-series download is a text attachment; its MAF
    // filter API must not inherit this application's raw source-AF controls.
    const params = new URLSearchParams({ min_maf: "0", max_maf: "0.5", indel: "both" });
    return { href: `${dataset.url}/api/v1/phenotypes/${encodeURIComponent(trait)}/.${encodeURIComponent(group)}/download?${params}`, label: "Full associations · study download" };
  }
  // PheWeb 1 and FinnGen installations differ in release/download access policy.
  // The exact phenotype's source page is the verified entry point, not an invented file URL.
  return { href: `${dataset.url}/pheno/${encodeURIComponent(trait)}`, label: "Study download options" };
}
