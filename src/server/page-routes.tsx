import "server-only";

import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AncestryProvider } from "@/components/AncestryProvider";
import { DatasetLoadStatus } from "@/components/DatasetLoadStatus";
import { DatasetUnavailable } from "@/components/DatasetUnavailable";
import { getDataset, scopeDatasetHref, scopedDataset, type Dataset } from "@/lib/datasets";
import { withDatasetData } from "@/lib/pheweb/dataset-context";
import { InvalidPublicData } from "@/lib/pheweb/public-model";
import { PublicSourceError } from "@/lib/pheweb/public-http";
import { publicStrata } from "@/lib/pheweb/public-source";
import { getTraitSeries } from "@/lib/pheweb/queries";
import { isNoValidRelease } from "@/lib/pheweb/paths";
import { phenotypeTitle } from "@/features/phenotype-page/title";
import { variantTitle } from "@/features/variant-page/title";
import { isInvalidGenomeBuildError, type SearchParamRecord } from "@/features/visualizations-next/contracts";
import { buildLegacyGeneRegionRedirect } from "@/features/visualizations-next/region/navigation";

/** Only route adapters decode Next's encoded params; feature controllers take identities. */
export function decodeRouteSegment(raw: string): string {
  try { return decodeURIComponent(raw); } catch { notFound(); }
}

export function publicRouteDataset(raw: string): Dataset {
  const dataset = scopedDataset(raw);
  if (!dataset) notFound();
  return dataset;
}

/** Metadata receives decoded params in this Next release, unlike page/layout params. */
export function publicMetadataDataset(id: string): Dataset {
  const dataset = getDataset(id);
  if (!dataset || dataset.source !== "public") notFound();
  return dataset;
}

function unconfirmedGenomeBuildView(dataset: Dataset): ReactNode {
  return (
    <div className="app-container space-y-5 py-10">
      <h1 className="text-2xl font-bold">{dataset.name}</h1>
      <p>This study’s genome build has not been confirmed. Genomic plots are unavailable.</p>
    </div>
  );
}

export async function renderPageRoute(input: {
  dataset: Dataset;
  /** Encoded route pathname, kept separate from decoded data identities. */
  pathname: string;
  searchParams: SearchParamRecord;
  overview?: boolean;
  genomic?: boolean;
  /** Study metadata can render without contacting an association source. */
  metadataOnly?: boolean;
  render: () => Promise<ReactNode>;
}): Promise<ReactNode> {
  const { dataset } = input;
  if (input.genomic && dataset.source === "public" && !dataset.genomeBuild) {
    return unconfirmedGenomeBuildView(dataset);
  }
  try {
    if (dataset.source !== "public" || input.metadataOnly) return await input.render();
    // Keep remote reads inside the page's loading/error boundary. A source
    // outage must not block the shared shell or the source-independent About page.
    const [page, ancestries] = await Promise.all([
      input.render(),
      publicStrata(dataset).catch(() => []),
    ]);
    return <AncestryProvider key={dataset.id} ancestries={ancestries}>
      <DatasetLoadStatus datasetId={dataset.id} failed={false} checkedAt={Date.now()} />
      {page}
    </AncestryProvider>;
  } catch (error) {
    if (input.genomic && !dataset.genomeBuild && isInvalidGenomeBuildError(error)) {
      return unconfirmedGenomeBuildView(dataset);
    }
    if (error instanceof PublicSourceError && error.reason === "not_found") notFound();
    if (!(error instanceof PublicSourceError) && !(error instanceof InvalidPublicData)) throw error;
    return <DatasetUnavailable dataset={dataset} message={error.message} invalid={error instanceof InvalidPublicData} checkedAt={Date.now()} />;
  }
}

/** A metadata lookup that met an unreachable or unreadable source, or no mounted release: the title falls back. */
function isMetadataSourceFailure(error: unknown): boolean {
  return error instanceof PublicSourceError || error instanceof InvalidPublicData || isNoValidRelease(error);
}

export async function datasetPageMetadata(input: {
  dataset: Dataset;
  kind: "home" | "about" | "phenotypes" | "top-hits" | "pheno" | "variant" | "gene" | "region";
  identity?: string;
  pathname: string;
  searchParams: SearchParamRecord;
}): Promise<Metadata> {
  const { dataset, kind, identity = "" } = input;
  const fallback = dataset.source === "public" ? `${dataset.name} · PheMesh` : "PheMesh";
  let title = fallback;
  try {
    if (kind === "variant") title = variantTitle(identity);
    else if (kind === "pheno" || kind === "region") {
      // Metadata only needs definitions, never a Manhattan/QQ response or a scan.
      const label = await withDatasetData(dataset, ["phenotypes"], async () => getTraitSeries(identity)[0]?.traitLabel);
      title = kind === "pheno" ? phenotypeTitle(identity, () => label) : label ? `${label} · Regional association · PheMesh` : fallback;
    } else if (kind === "gene") title = `${identity} · PheMesh`;
    else if (kind !== "home") title = `${kind === "top-hits" ? "Top hits" : kind === "phenotypes" ? "Phenotypes" : "About"} · PheMesh`;
    if (title === "PheMesh") title = fallback;
    if (dataset.source === "public" && title !== fallback) title = `${title.replace(/ · PheMesh$/, "")} · ${dataset.name} · PheMesh`;
  } catch (error) {
    if (!isMetadataSourceFailure(error)) throw error;
    title = fallback;
  }
  const description = dataset.source === "public" ? dataset.description : undefined;
  return {
    title,
    ...(description ? { description } : {}),
    openGraph: {
      title,
      ...(description ? { description } : {}),
      siteName: "PheMesh",
      type: "website",
    },
    twitter: {
      card: "summary",
      title,
      ...(description ? { description } : {}),
    },
  };
}

/**
 * Titles for the Miami comparison (`/compare/<trait>`) and, given `region`, the
 * paired regional view (`/compare/<trait>/<region>`). The trait label comes from
 * definitions only; a source outage or a missing release falls back to the trait
 * id. Unlike `datasetPageMetadata`, these always name the dataset and carry its
 * description, and set no Open Graph or Twitter fields.
 */
export async function comparisonPageMetadata(input: {
  dataset: Dataset;
  /** Decoded identity: metadata receives decoded params in this Next release. */
  trait: string;
  /** Decoded region segment; passed only by the regional route. */
  region?: string;
  /** Encoded route pathname. */
  pathname: string;
  searchParams: SearchParamRecord;
}): Promise<Metadata> {
  const { dataset, trait, region } = input;
  let label: string | undefined;
  try {
    label = await withDatasetData(dataset, ["phenotypes"], async () => getTraitSeries(trait)[0]?.traitLabel);
  } catch (error) {
    if (!isMetadataSourceFailure(error)) throw error;
  }
  const subject = label || trait;
  if (region === undefined) {
    return {
      title: subject
        ? `${subject} · Group comparison · ${dataset.name} · PheMesh`
        : `Group comparison · ${dataset.name} · PheMesh`,
      description: dataset.description,
    };
  }
  const heading = subject && region ? `${subject} (${region})` : subject || region;
  return {
    title: heading
      ? `${heading} · Regional group comparison · ${dataset.name} · PheMesh`
      : `Regional group comparison · ${dataset.name} · PheMesh`,
    description: dataset.description,
  };
}

/**
 * The legacy `/region/<trait>/gene/<gene>` URL: redirects to the dataset's gene
 * page with the phenocode as `?trait=`. `encodedTrait` and `encodedName` are the
 * page's params as the App Router hands them over, still percent-encoded. A
 * segment that does not decode, or is blank or a dot segment, is a 404.
 */
export async function redirectLegacyGeneRegion(input: {
  dataset: Dataset;
  /** Encoded route pathname. */
  pathname: string;
  searchParams: SearchParamRecord;
  encodedTrait: string;
  encodedName: string;
}): Promise<never> {
  const { dataset } = input;

  /* DECODED here because the App Router does NOT decode `params`, and
     `buildLegacyGeneRegionRedirect` re-encodes what it is given. Passing the raw
     param through produced a DOUBLE-encoded redirect target -- a gene name
     containing a character encodeURIComponent escapes arrived as `%252F` rather
     than `%2F`, so the redirect landed on a /gene page that could not resolve
     the name. Decoding first makes the builder's single encode the only one. */
  const trait = decodeRouteSegment(input.encodedTrait);
  const name = decodeRouteSegment(input.encodedName);
  const trimmedTrait = trait.trim();
  const trimmedName = name.trim();
  if (!trimmedTrait || trimmedTrait === "." || trimmedTrait === ".." || trimmedName === "." || trimmedName === "..") {
    notFound();
  }

  let target: string;
  try {
    target = buildLegacyGeneRegionRedirect(trait, name);
  } catch (error) {
    if (error instanceof TypeError) notFound();
    throw error;
  }

  /* The legacy phenocode rides along as `?trait=`, which is the gene page's own
     documented carrier for it (`GENE_LOCUS_SEARCH_PARAMS`, gene-locus/state.ts:7,
     where `trait` is accepted with `ancestry` null). It used to be discarded, so
     `/region/<phenocode>/gene/<gene>` silently lost the phenotype half of the URL.
     It is not forwarded to `/region/<trait>/<chrom:start-end>` instead because a
     legacy URL names a gene and no window, and this redirect does not look the
     gene up; the gene page does, and plots the phenotype across it.
     `URLSearchParams` does the encoding because `redirect` takes a raw string.
     `scopeDatasetHref` leaves a local dataset's path as it is. */
  const query = new URLSearchParams({ trait });
  redirect(`${scopeDatasetHref(dataset, target)}?${query}`);
}
