import "server-only";
import { Fragment, Suspense } from "react";
import Link from "next/link";
import { ArrowRight, BookOpen, GitFork } from "lucide-react";
import { withDatasetData } from "@/lib/pheweb/dataset-context";
import SearchBar from "@/components/SearchBar";
import QuickLinkCard from "@/components/QuickLinkCard";
import { HitIcon, PhenotypeIcon } from "@/components/icons";
import SectionHeader from "@/components/SectionHeader";
import ReleaseNotes from "@/components/ReleaseNotes";
import { getCatalogCounts } from "@/lib/pheweb/queries";
import {
  formatCompactVariants,
  formatParticipants,
  getHomeSummary,
  type HomeSummary,
} from "@/lib/pheweb/home-summary";
import { loadDatasetReleaseNotes } from "@/lib/release-notes-source";
import { APP_TITLE } from "@/lib/constants";
import { AssociationDataUnavailable } from "@/components/associations/AssociationDataUnavailable";
import { datasetCapabilities } from "@/lib/dataset-capabilities";
import {
  ALL_DATASETS_PATH,
  DATASETS,
  PUBLIC_DATASETS,
  datasetApiLabel,
  type Dataset,
} from "@/lib/datasets";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import { hasLocalRelease, isNoValidRelease } from "@/lib/pheweb/paths";
import { ExampleQueries } from "@/components/home/ExampleQueries";
import { StrongestSignals } from "@/components/home/StrongestSignals";
import { DatasetDirectory } from "@/components/home/DatasetDirectory";

function Divider() {
  return (
    <div className="app-container py-2">
      <div className="h-px bg-foreground/[.08]" />
    </div>
  );
}

/** Keep compound study labels like `TOPMed-imputed` on one unbroken word. */
function formatHeroDatasetName(name: string): string {
  return name.replace(/-/g, "\u2011");
}

function buildHeroMetadata(
  dataset: Dataset,
  counts: { traits: number; ancestries: number; series: number },
): {
  build: string | null;
  facts: string[];
} {
  const capabilities = datasetCapabilities(dataset);
  const facts: string[] = [];
  if (dataset.ancestryGroup !== "Unverified") {
    facts.push(dataset.ancestryGroup);
  }
  if (dataset.source === "public") {
    facts.push(dataset.modality);
  }
  const compactVariants = formatCompactVariants(dataset.variants);
  if (compactVariants) facts.push(`${compactVariants} variants`);
  const participants = formatParticipants(dataset.participants);
  if (participants) facts.push(`${participants} participants`);
  if (counts.ancestries > 1) {
    const groupNoun =
      dataset.source === "public" && capabilities.stratifiedGroups
        ? "analysis groups"
        : dataset.source === "public"
          ? "study cohorts"
          : "ancestries";
    facts.push(`${counts.ancestries.toLocaleString("en-US")} ${groupNoun}`);
  }
  if (capabilities.interactions.phenotypeSummary) {
    facts.push("Additive & G×E");
  } else if (dataset.source === "public" && capabilities.stratifiedGroups) {
    facts.push("Ancestry & Sex");
  }
  if (dataset.dataUsage?.license?.name) facts.push(dataset.dataUsage.license.name);
  return {
    build: dataset.genomeBuild,
    facts,
  };
}

export async function renderHomePage({ dataset }: { dataset: Dataset }) {
  const publicSource = dataset.source === "public";
  const capabilities = datasetCapabilities(dataset);
  const showTopHitsCard = capabilities.topHits;
  const showInteractionsCard = capabilities.interactions.phenotypeSummary;
  const showAboutFallbackCard = !showTopHitsCard && !showInteractionsCard;
  const quickAccessCardCount =
    1 +
    (showTopHitsCard ? 1 : 0) +
    (showInteractionsCard ? 1 : 0) +
    (showAboutFallbackCard ? 1 : 0);

  let counts: Awaited<ReturnType<typeof getCatalogCounts>>;
  let summary: HomeSummary;
  try {
    ({ counts, summary } = await withDatasetData(dataset, [], async () => {
      const catalogCounts = getCatalogCounts();
      return {
        counts: catalogCounts,
        summary: getHomeSummary(dataset, catalogCounts),
      };
    }));
  } catch (error) {
    // Unreadable data is an expected operational state — the usual cause is
    // PHEWEB_DATA_DIR pointing somewhere without a `release/` directory — and
    // it deserves the app's own vocabulary, not the error boundary. Anything
    // else is a real fault and must keep propagating.
    if (!isNoValidRelease(error)) throw error;
    return (
      <>
        <div className="app-container py-16">
          {/* An <h1>: the layout's wordmark no longer is one, and this is the only
              heading on the page. */}
          <h1 className="font-heading text-2xl font-bold tracking-tight">
            {APP_TITLE}
          </h1>
          {/* There is no build step: the app reads a PheWeb output tree directly
              in place, so guide operators to configure PHEWEB_DATA_DIR or try a
              public study. */}
          <p className="mt-2 max-w-[640px] text-sm text-foreground/70">
            No local association dataset is currently available to browse. Configure
            a PheWeb release directory via <code className="font-mono text-xs">PHEWEB_DATA_DIR</code>,
            or explore any of the public biobank datasets below.
          </p>
          <div className="mt-6 max-w-xl">
            <AssociationDataUnavailable />
          </div>
        </div>
        <DatasetDirectory currentDatasetId={dataset.id} localDataset={null} />
      </>
    );
  }

  const releaseNotes = publicSource ? null : await loadDatasetReleaseNotes(dataset);
  const localAvailable = dataset.source === "local" || hasLocalRelease();
  const localDataset = dataset.source === "local" ? dataset : localAvailable ? getLocalDataset() : null;
  const totalDatasets = localAvailable ? DATASETS.length : PUBLIC_DATASETS.length;
  const heroDatasetName = formatHeroDatasetName(dataset.name);
  const heroSubtitle = dataset.heroSummary ?? dataset.description;
  const heroMeta = buildHeroMetadata(dataset, counts);

  const phenotypesMeta =
    summary.phenotypesWithHits > 0
      ? `${counts.traits.toLocaleString("en-US")} phenotypes · ${summary.phenotypesWithHits.toLocaleString("en-US")} with genome-wide hits`
      : `${counts.traits.toLocaleString("en-US")} phenotypes`;

  const topHitsMeta =
    summary.totalPeaks > 0
      ? `${summary.totalPeaks.toLocaleString("en-US")} genome-wide loci`
      : "p ≤ 5×10⁻⁸";

  return (
    <div className="leading-[normal]">
      {/* Hero. The dot grid and purple depth layers stay inline so they cannot
          vanish with a stale stylesheet, which would leave white text on a bare background. */}
      <section
        aria-labelledby="home-hero-heading"
        className="relative border-b border-[#22154a]/25 py-[clamp(48px,6.5vw,76px)]"
        style={{
          backgroundColor: "#584199",
          backgroundImage: [
            "radial-gradient(circle, rgba(255, 255, 255, 0.11) 1.5px, transparent 1.6px)",
            "radial-gradient(ellipse 70% 85% at 50% -12%, rgba(164, 140, 236, 0.3), transparent 64%)",
            "radial-gradient(ellipse 68% 85% at 50% 114%, rgba(28, 16, 66, 0.34), transparent 60%)",
            "linear-gradient(180deg, #5d46a1 0%, #584199 52%, #4c3789 100%)",
          ].join(", "),
          backgroundSize: "30px 30px, 100% 100%, 100% 100%, 100% 100%",
        }}
      >
        <div className="app-container">
          <div className="relative mx-auto max-w-[860px] text-center">
            <h1
              id="home-hero-heading"
              className="mx-auto max-w-[840px] text-[length:clamp(28px,4.4vw,44px)] font-bold leading-[1.14] tracking-[-0.02em] text-white [text-wrap:balance]"
            >
              Explore {heroDatasetName} association results
            </h1>

            <p className="mx-auto mt-3.5 max-w-[620px] text-[length:clamp(15px,1.6vw,17.5px)] leading-[1.5] text-white/90 [text-wrap:balance]">
              {heroSubtitle}
            </p>

            {heroMeta.build || heroMeta.facts.length > 0 ? (
              <p
                aria-label="Dataset details"
                className="mx-auto mt-3 flex flex-wrap items-center justify-center gap-x-2 gap-y-1.5 text-[13px] leading-none tabular-nums text-white/85"
              >
                {heroMeta.build ? (
                  heroMeta.facts.length === 0 ? (
                    <span className="inline-flex items-center gap-1.5">
                      <span>Genome build</span>
                      <span className="inline-flex items-center rounded border border-white/25 bg-[#1e1244]/30 px-1.5 py-0.5 font-mono text-[11.5px] font-medium text-white">
                        {heroMeta.build}
                      </span>
                    </span>
                  ) : (
                    <span
                      title={`Reference genome build: ${heroMeta.build}`}
                      className="inline-flex items-center rounded border border-white/25 bg-[#1e1244]/30 px-1.5 py-0.5 font-mono text-[11.5px] font-medium text-white"
                    >
                      {heroMeta.build}
                    </span>
                  )
                ) : null}
                {heroMeta.facts.map((fact, index) => (
                  <Fragment key={fact}>
                    {heroMeta.build !== null || index > 0 ? (
                      <span aria-hidden="true" className="text-white/45">
                        &middot;
                      </span>
                    ) : null}
                    <span className="font-medium text-white/90">{fact}</span>
                  </Fragment>
                ))}
              </p>
            ) : null}

            {/* The app's only unscoped search: the header has none, and nothing
                else lists genes or variants, so this is the way in by name. */}
            <div className="mx-auto mt-7 max-w-[640px]">
              <Suspense fallback={null}>
                <SearchBar variant="hero" />
              </Suspense>
              <ExampleQueries examples={summary.examples} publicSource={publicSource} />
              <div className="mt-4 flex justify-center">
                <Link
                  href={ALL_DATASETS_PATH}
                  prefetch={false}
                  className="group inline-flex items-center gap-1.5 rounded-sm text-[13px] font-medium text-white/85 transition-colors duration-150 hover:text-white focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#584199]"
                >
                  <span className="underline decoration-white/35 underline-offset-4 transition-colors duration-150 group-hover:decoration-white">
                    Search all {totalDatasets} datasets
                  </span>
                  <ArrowRight
                    size={13}
                    strokeWidth={2}
                    aria-hidden="true"
                    className="transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:group-hover:translate-x-0"
                  />
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Quick access */}
      <section aria-label="Common views" className="app-container py-12">
        <div className="mb-6">
          <SectionHeader
            eyebrow="Quick Access"
            title="Common views"
            description={
              showTopHitsCard
                ? "Go straight to the full phenotype catalog or browse genome-wide significant associations."
                : "Go straight to the full phenotype catalog or review study methods and citations."
            }
          />
        </div>
        <div
          className={
            quickAccessCardCount >= 3
              ? "grid grid-cols-1 gap-4 md:grid-cols-3"
              : "grid grid-cols-1 gap-4 md:grid-cols-2"
          }
        >
          <QuickLinkCard
            href="/phenotypes"
            title="Browse all phenotypes"
            meta={phenotypesMeta}
            description={
              showTopHitsCard
                ? "Every phenotype, with its strongest association and signal at a glance."
                : "Every phenotype, with sample counts and genome-wide locus counts at a glance."
            }
            icon={<PhenotypeIcon />}
          />
          {showTopHitsCard ? (
            <QuickLinkCard
              href="/top-hits"
              title="Top hits"
              meta={topHitsMeta}
              description={
                publicSource
                  ? "The strongest associations reported by the selected study."
                  : "The strongest associations across every phenotype and ancestry."
              }
              icon={<HitIcon />}
            />
          ) : null}
          {showInteractionsCard ? (
            <QuickLinkCard
              href="/interactions"
              title="Interactions"
              meta="Gene × environment"
              description="Explore stratified interaction models and source tests."
              icon={<GitFork size={22} strokeWidth={2} aria-hidden="true" />}
            />
          ) : null}
          {showAboutFallbackCard ? (
            <QuickLinkCard
              href="/about"
              title="About & citations"
              meta={[datasetApiLabel(dataset), dataset.genomeBuild].filter(Boolean).join(" · ")}
              description="Cohort design, data freeze details, upstream portal links, and citation guidance."
              icon={<BookOpen size={22} strokeWidth={2} aria-hidden="true" />}
            />
          ) : null}
        </div>
      </section>

      <StrongestSignals
        signals={summary.topSignals}
        publicSource={publicSource}
        multiStratum={counts.ancestries > 1}
        supportsTopHits={showTopHitsCard}
      />

      <DatasetDirectory currentDatasetId={dataset.id} localDataset={localDataset} />

      {releaseNotes && releaseNotes.releases.length > 0 ? (
        <>
          <Divider />
          <ReleaseNotes {...releaseNotes} />
        </>
      ) : null}
    </div>
  );
}
