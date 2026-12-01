import "server-only";
import { requireGenomeBuild } from "@/features/visualizations-next/contracts";
import { withDatasetData } from "@/lib/pheweb/dataset-context";
import { notFound, redirect } from "next/navigation";
import { loadAssociationPageData } from "@/lib/associations/page-data";
import { heroIdentity } from "@/features/variant-page/hero-identity";
import { globalVariantCompareHref } from "@/features/global-variant-compare/query";
import { isRsid } from "@/features/variant-page/lookup-contracts";
import { loadVariantPage } from "@/features/variant-page/server";
import { VariantExplorer } from "@/features/variant-page/variant-explorer";
import { VariantHero } from "@/features/variant-page/variant-hero";
import { VariantLookupLinks } from "@/features/variant-page/variant-lookup-links";
import { RetryableAssociationDataUnavailable } from "@/components/associations/RetryableAssociationDataUnavailable";
import { VariantIssue } from "@/features/variant-page/variant-states";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";
import {
  buildCanonicalPhewasVariantHref,
  parsePhewasRequestedState,
} from "@/features/visualizations-next/phewas/state";
import { canonicalVariantId, parseDecodedVariantId } from "@/lib/variants";
import { scopeDatasetHref, type Dataset } from "@/lib/datasets";

export async function renderVariantPage({ dataset, id, searchParams: rawSearchParams }: { dataset: Dataset; id: string; searchParams: SearchParamRecord }) {
  const parsed = parseDecodedVariantId(id);
  if (!parsed) notFound();

  const canonical = canonicalVariantId(parsed);
  if (id !== canonical) {
    redirect(scopeDatasetHref(dataset, buildCanonicalPhewasVariantHref(canonical, rawSearchParams)));
  }

  /* Until the results load, all that is known about the variant is what the URL
     says: no rsID and no gene are shown, rather than a placeholder that looks
     like data. */
  const identity = heroIdentity(parsed, dataset.genomeBuild);

  if (!dataset.genomeBuild) {
    return (
      <>
        <VariantHero variant={identity} />
        <VariantIssue issue={{ status: "unavailable", code: "no_valid_release", metadata: null }} />
      </>
    );
  }

  const pageData = await withDatasetData(dataset, ["variant", id], () => loadAssociationPageData("variant", () => loadVariantPage(dataset, parsed)));
  if (pageData.state === "unavailable") {
    return (
      <>
        <VariantHero variant={identity} />
        <RetryableAssociationDataUnavailable />
      </>
    );
  }
  const result = pageData.data;
  if (result.status === "not_found") notFound();
  if (result.status === "issue") {
    return (
      <>
        <VariantHero variant={identity} />
        <VariantIssue issue={result.issue} />
      </>
    );
  }

  const { variant, release, payload } = result.data;
  const requested = parsePhewasRequestedState(rawSearchParams);
  const firstRsid = variant.rsids.find(isRsid);
  const compareHref = globalVariantCompareHref({
    q: firstRsid ?? canonical,
    build: firstRsid ? undefined : dataset.genomeBuild,
    from: dataset.id,
  });
  return (
    <>
      <VariantHero
        variant={{ ...identity, rsids: variant.rsids, geneName: variant.gene_name, consequence: variant.consequence }}
        compareHref={compareHref}
        lookups={dataset.source === "local" ? <VariantLookupLinks genomeBuild={requireGenomeBuild(dataset.genomeBuild)} variantId={canonical} chrom={parsed.chrom} pos={parsed.pos} rsids={variant.rsids} /> : undefined}
      />
      <VariantExplorer
        key={canonical}
        payload={payload}
        variantId={canonical}
        release={release}
        requested={requested}
      />
    </>
  );
}
