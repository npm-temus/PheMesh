import "server-only";
import { ArrowRight, BookOpen, Info } from "lucide-react";
import Breadcrumb from "@/components/Breadcrumb";
import Link from "@/components/DatasetLink";
import { AssociationDataUnavailable } from "@/components/associations/AssociationDataUnavailable";
import { TopHitsExplorer } from "@/features/top-hits/top-hits-explorer";
import { loadAssociationPageData } from "@/lib/associations/page-data";
import {
  PEAK_SPRAWL_DIST,
  TOP_HITS_LIMIT,
  TOP_HITS_PVAL_CUTOFF,
} from "@/lib/constants";
import { datasetCapabilities } from "@/lib/dataset-capabilities";
import { datasetApiLabel, type Dataset } from "@/lib/datasets";
import { withDatasetData } from "@/lib/pheweb/dataset-context";
import { isNoValidRelease } from "@/lib/pheweb/paths";
import { getDatasetProvenance, type ReleaseKind } from "@/lib/pheweb/provenance";
import { getAncestries, getTopHits } from "@/lib/pheweb/queries";
import { datasetIdentity } from "@/lib/pheweb/result-snapshots";
import { cn, focusRing } from "@/lib/utils";

function resolveTopHitsProvenance(dataset: Dataset): {
  releaseId: string;
  releaseKind: ReleaseKind;
} {
  if (dataset.source === "public") {
    const provenance = getDatasetProvenance(dataset);
    return { releaseId: provenance.releaseId, releaseKind: provenance.releaseKind };
  }
  try {
    const identity = datasetIdentity(dataset, `${dataset.id}-live`);
    if ("releaseId" in identity) {
      return { releaseId: identity.releaseId, releaseKind: identity.releaseKind };
    }
    const provenance = getDatasetProvenance(identity);
    return { releaseId: provenance.releaseId, releaseKind: provenance.releaseKind };
  } catch (error) {
    if (!isNoValidRelease(error)) throw error;
    return { releaseId: `${dataset.id}-live`, releaseKind: "live_fingerprint" };
  }
}

export async function renderTopHitsPage({ dataset }: { dataset: Dataset }) {
  if (!datasetCapabilities(dataset).topHits) {
    const apiLabel = datasetApiLabel(dataset);
    return (
      <div className="app-container py-8">
        <Breadcrumb items={[{ label: "Home", href: "/" }, { label: "Top hits" }]} />
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h1 className="font-heading text-2xl font-bold uppercase tracking-tight">
            Top hits
          </h1>
          <p className="text-xs font-medium text-muted-foreground">
            {[apiLabel, dataset.genomeBuild].filter(Boolean).join(" · ")}
          </p>
        </div>

        <section
          aria-labelledby="top-hits-unsupported-heading"
          className="mt-6 max-w-2xl rounded-md border border-[#dcd9e4] bg-white p-6 shadow-[0_1px_2px_rgba(27,24,38,0.03)] sm:p-7"
        >
          <div className="flex items-start gap-3.5">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-[#584199]/15 bg-[#f7f5fb] text-[#584199]">
              <Info size={18} strokeWidth={1.9} aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#584199]">
                Upstream capability notice
              </p>
              <h2
                id="top-hits-unsupported-heading"
                className="mt-1 font-heading text-[18px] font-semibold leading-snug tracking-[-0.015em] text-foreground"
              >
                Cross-phenotype top hits are not published by {dataset.name}
              </h2>
              <p className="mt-2.5 text-[14px] leading-[1.65] text-foreground/75">
                {dataset.name} ({apiLabel}) does not publish a cross-phenotype top-hits summary
                endpoint. Browse the full phenotype catalog sorted by genome-wide significant locus
                count, open individual Manhattan and regional plots, or search genes and variants
                directly.
              </p>
              <div className="mt-5 flex flex-wrap items-center gap-3">
                <Link
                  href="/phenotypes"
                  prefetch={false}
                  className={cn(
                    "group inline-flex min-h-10 items-center gap-2 rounded-md bg-[#584199] px-4 py-2 text-[13.5px] font-semibold text-white transition-colors hover:bg-[#493582]",
                    focusRing,
                  )}
                >
                  <span>Browse all phenotypes</span>
                  <ArrowRight
                    size={15}
                    aria-hidden="true"
                    className="transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:group-hover:translate-x-0"
                  />
                </Link>
                <Link
                  href="/about"
                  prefetch={false}
                  className={cn(
                    "inline-flex min-h-10 items-center gap-2 rounded-md border border-[#dcd9e4] bg-[#faf9fc] px-4 py-2 text-[13.5px] font-semibold text-foreground transition-colors hover:border-[#584199]/40 hover:bg-[#f3eff8] hover:text-[#584199]",
                    focusRing,
                  )}
                >
                  <BookOpen size={15} aria-hidden="true" />
                  <span>Study About page</span>
                </Link>
              </div>
            </div>
          </div>
        </section>
      </div>
    );
  }

  const publicSource = dataset.source === "public";
  const pageData = await withDatasetData(dataset, ["top-hits"], () =>
    loadAssociationPageData("top-hits", async () => ({
      ...getTopHits(TOP_HITS_LIMIT),
      ancestries: getAncestries().list,
      provenance: resolveTopHitsProvenance(dataset),
    })),
  );
  if (pageData.state === "unavailable") {
    return (
      <div className="app-container py-8">
        <Breadcrumb items={[{ label: "Home", href: "/" }, { label: "Top hits" }]} />
        <h1 className="mb-6 font-heading text-2xl font-bold uppercase tracking-tight">
          Top hits
        </h1>
        <AssociationDataUnavailable />
      </div>
    );
  }
  const { rows: hits, total, ancestries, provenance } = pageData.data;
  const singleStratumLabel = ancestries.length === 1 ? ancestries[0].label : null;

  return (
    <div className="app-container py-8">
      <Breadcrumb items={[{ label: "Home", href: "/" }, { label: "Top hits" }]} />
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h1 className="font-heading text-2xl font-bold uppercase tracking-tight">
          Top hits
        </h1>
        {(singleStratumLabel || dataset.genomeBuild) ? (
          <p className="text-xs font-medium text-muted-foreground">
            {[singleStratumLabel, dataset.genomeBuild].filter(Boolean).join(" · ")}
          </p>
        ) : null}
      </div>
      <p className="mt-2 max-w-[74ch] text-sm text-foreground/75">
        {publicSource ? (
          "The strongest associations reported by the selected study. The upstream summary can be capped and does not contain every locus."
        ) : (
          <>
            The strongest association per locus, across every phenotype and ancestry.
            Loci are as PheWeb computed them: within one series, variants at p &le;{" "}
            {TOP_HITS_PVAL_CUTOFF.toExponential(0)} are joined while consecutive
            positions are at most {(PEAK_SPRAWL_DIST / 1000).toFixed(0)} kb apart,
            and only each locus&rsquo;s strongest variant is listed — so a single
            peak does not fill the table.
          </>
        )}
      </p>
      {publicSource ? null : (
        <p className="mt-1 max-w-[74ch] text-xs text-muted-foreground">
          Note: distance-based linkage is a proxy for LD, not an LD-aware clump.
        </p>
      )}

      <TopHitsExplorer
        hits={hits}
        total={total}
        cap={TOP_HITS_LIMIT}
        ancestries={ancestries}
        genomeBuild={dataset.genomeBuild}
        publicSource={publicSource}
        datasetId={dataset.id}
        releaseId={provenance.releaseId}
        releaseKind={provenance.releaseKind}
      />
    </div>
  );
}
