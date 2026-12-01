import "server-only";
import type { ReactNode } from "react";
import NextLink from "next/link";
import { ArrowRight, Database, Globe, ShieldAlert, ShieldCheck } from "lucide-react";
import { withDatasetData } from "@/lib/pheweb/dataset-context";
import Breadcrumb from "@/components/Breadcrumb";
import Link from "@/components/DatasetLink";
import { EMPTY_ANCESTRY_LOOKUP, joinNames, type AncestryLookup } from "@/lib/ancestry";
import { GENOME_WIDE_SIG, PEAK_PVAL_THRESHOLD } from "@/lib/constants";
import { getAncestries, getCatalogCounts, getCoverageRange, type CoverageRange } from "@/lib/pheweb/queries";
import { AssociationDataUnavailable } from "@/components/associations/AssociationDataUnavailable";
import { datasetCapabilities } from "@/lib/dataset-capabilities";
import {
  ALL_DATASETS_PATH,
  GLOBAL_VARIANT_COMPARE_PATH,
  datasetApiLabel,
  datasetFilterCounts,
  datasetHref,
  datasetsWithLocal,
  type Dataset,
} from "@/lib/datasets";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import { hasLocalRelease, isNoValidRelease } from "@/lib/pheweb/paths";
import styles from "./about.module.css";

const millions = (variants: number) => `${(variants / 1e6).toFixed(2)}M`;

function formatHostPath(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./, "");
    const path = parsed.pathname.replace(/\/$/, "");
    return `${host}${path}`;
  } catch {
    return url;
  }
}

function ScientificThreshold({ value }: { value: number }) {
  const [mantissa, exp] = value.toExponential(0).split("e");
  const exponent = Number(exp);
  const sign = exponent < 0 ? "−" : "";
  return (
    <span className={styles.mathToken}>
      p ≤ {mantissa}×10<sup>{sign}{Math.abs(exponent)}</sup>
    </span>
  );
}

function ExternalSourceLink({
  href,
  children,
  className = styles.externalLink,
}: {
  href: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={className}>
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

function ExploreRail({ dataset }: { dataset: Dataset }) {
  const isPublic = dataset.source === "public";
  const capabilities = datasetCapabilities(dataset);
  const prefetch = isPublic ? false : undefined;
  return (
    <aside className={styles.rail} aria-label="Study navigation and resources">
      <nav aria-labelledby="about-explore-heading" className={styles.railGroup}>
        <p id="about-explore-heading" className={styles.railLabel}>Explore this study</p>
        <ul className={styles.railList}>
          <li>
            <Link href="/phenotypes" prefetch={prefetch} className={styles.railLink}>
              <span>Browse phenotypes</span>
              <ArrowRight size={15} className={styles.railArrow} aria-hidden="true" />
            </Link>
          </li>
          {capabilities.topHits ? (
            <li>
              <Link href="/top-hits" prefetch={prefetch} className={styles.railLink}>
                <span>View top hits</span>
                <ArrowRight size={15} className={styles.railArrow} aria-hidden="true" />
              </Link>
            </li>
          ) : null}
          {capabilities.interactions.phenotypeSummary ? (
            <li>
              <Link href="/interactions" prefetch={false} className={styles.railLink}>
                <span>Interaction analyses</span>
                <ArrowRight size={15} className={styles.railArrow} aria-hidden="true" />
              </Link>
            </li>
          ) : null}
        </ul>
      </nav>
      {isPublic ? (
        <div className={styles.railGroup}>
          <p className={styles.railLabel}>Upstream resources</p>
          <div className={styles.externalRow}>
            <ExternalSourceLink href={dataset.url}>Study website and methods</ExternalSourceLink>
            <p className={styles.hostHint}>{formatHostPath(dataset.url)}</p>
          </div>
        </div>
      ) : null}
    </aside>
  );
}

function strataSentence(ancestries: AncestryLookup): string {
  if (ancestries.list.length === 0) return "";
  if (ancestries.list.length === 1) {
    return `Results are reported for ${ancestries.list[0].label}.`;
  }
  const cohortLabels = ancestries.cohorts.map((entry) => entry.label);
  const populations = cohortLabels.join(", ");
  const pooled = ancestries.pooled;
  if (populations === "") {
    return `Results are reported for ${joinNames(pooled.map((entry) => entry.label))}.`;
  }
  const pooledLabels = joinNames(pooled.map((entry) => entry.label));
  const poolVerb = pooled.length === 1 ? "pools" : "pool";
  if (/[()]/.test(populations)) {
    const cohortsText = joinNames(cohortLabels);
    if (pooled.length === 0) return `Results are reported separately for ${cohortsText}.`;
    const sep = cohortLabels.length > 1 ? ", and" : " and";
    return `Results are reported separately for ${cohortsText}${sep} for ${pooledLabels}, which ${poolVerb} them.`;
  }
  if (pooled.length === 0) return `Results are reported for each population separately (${populations}).`;
  return `Results are reported for each population separately (${populations}) and for ${pooledLabels}, which ${poolVerb} them.`;
}

function formatCoverageEndpoint(variants: number, label: string, usePreposition: boolean): string {
  const count = millions(variants);
  return usePreposition ? `${count} in ${label}` : `${count} (${label})`;
}

function coverageNote(
  range: CoverageRange | null,
  ancestries: AncestryLookup,
): { heading: string; body: string } {
  const singleStratum = ancestries.list.length === 1;
  const foldLabel = range !== null ? range.fold.toFixed(1) : null;
  const hasMeaningfulSpread = foldLabel !== null && foldLabel !== "1.0";
  const spreadText = hasMeaningfulSpread ? `, a ${foldLabel}-fold spread` : "";

  if (singleStratum) {
    const cohortLabel = ancestries.list[0].label;
    const caveat =
      "An absent or weak result may reflect filtering, variant coverage, or statistical power rather than no biological effect.";
    if (range === null) {
      return {
        heading: "Variant coverage.",
        body: `The number of variants analysed can vary across phenotypes in ${cohortLabel}. ${caveat}`,
      };
    }
    const minText = millions(range.smallest.variants);
    const maxText = millions(range.largest.variants);
    const heading = range.fold >= 2 ? "Variant coverage varies greatly." : "Variant coverage.";
    if (minText === maxText) {
      const summary =
        range.smallest.variants === range.largest.variants
          ? `Each phenotype in ${cohortLabel} analyses ${maxText} variants.`
          : `Around ${maxText} variants are analysed per phenotype in ${cohortLabel}.`;
      return { heading, body: `${summary} ${caveat}` };
    }
    return {
      heading,
      body: `Across phenotypes in ${cohortLabel}, the number of variants analysed ranges from ${minText} to ${maxText}${spreadText}. ${caveat}`,
    };
  }

  const multiCaveat =
    "An absent or weak result in a smaller stratum may reflect power rather than biology. A stratum that was not tested for a variant is shown as an empty slot, distinct from a tested null result.";
  if (range === null) {
    return {
      heading: "Strata differ in coverage.",
      body: `The number of variants analysed differs between strata. ${multiCaveat}`,
    };
  }

  const minText = millions(range.smallest.variants);
  const maxText = millions(range.largest.variants);
  const sameAncestry = range.smallest.ancestry === range.largest.ancestry;
  const minLabel = ancestries.label(range.smallest.ancestry);
  const maxLabel = ancestries.label(range.largest.ancestry);

  if (minText === maxText) {
    return {
      heading: "Variant coverage across strata.",
      body: `Around ${maxText} variants are analysed across strata. ${multiCaveat}`,
    };
  }
  if (sameAncestry) {
    const heading = range.fold >= 2 ? "Variant coverage varies greatly." : "Variant coverage across strata.";
    return {
      heading,
      body: `The number of variants analysed ranges from ${minText} to ${maxText}${spreadText}, with both extremes in ${minLabel}. ${multiCaveat}`,
    };
  }
  const heading =
    range.fold >= 2
      ? "Strata differ greatly in coverage."
      : hasMeaningfulSpread
        ? "Strata differ in coverage."
        : "Variant coverage across strata.";
  const usePreposition = /[()]/.test(minLabel) || /[()]/.test(maxLabel);
  const smallest = formatCoverageEndpoint(range.smallest.variants, minLabel, usePreposition);
  const largest = formatCoverageEndpoint(range.largest.variants, maxLabel, usePreposition);
  return {
    heading,
    body: `The number of variants analysed ranges from ${smallest} to ${largest}${spreadText}. ${multiCaveat}`,
  };
}

function PheMeshAuthorshipSection() {
  return (
    <section className={styles.section} aria-labelledby="about-phemesh-citation-heading">
      <h2 id="about-phemesh-citation-heading" className={styles.sectionHeading}>
        Authors, affiliations and citation
      </h2>
      <p className={styles.sectionSubtitle}>
        PheMesh is developed in Singapore as an open-source (MIT) federated GWAS analysis platform.
      </p>
      <p className={styles.prose}>
        <strong>Authors:</strong> Nathan Guo<sup>1,2</sup> (
        <ExternalSourceLink href="https://orcid.org/0009-0006-1872-6530" className={styles.inlineLink}>
          ORCID 0009-0006-1872-6530
        </ExternalSourceLink>
        ) and Max Lam<sup>2,3</sup> (
        <ExternalSourceLink href="https://orcid.org/0000-0002-4256-7844" className={styles.inlineLink}>
          ORCID 0000-0002-4256-7844
        </ExternalSourceLink>
        )
      </p>
      <ol className={styles.affiliationList}>
        <li className={styles.interpretItem}>
          <strong>1.</strong> Data &amp; AI, Temus, Singapore.
        </li>
        <li className={styles.interpretItem}>
          <strong>2.</strong> Precision Health Research, Singapore (PRECISE), Singapore.
        </li>
        <li className={styles.interpretItem}>
          <strong>3.</strong> Lee Kong Chian School of Medicine, Nanyang Technological University, Singapore.
        </li>
      </ol>
      <p className={styles.metaNote}>
        Source code:{" "}
        <ExternalSourceLink href="https://github.com/npm-temus/PheMesh" className={styles.inlineLink}>
          github.com/npm-temus/PheMesh
        </ExternalSourceLink>
        . When citing PheMesh in academic publications, cite the software metadata in{" "}
        <code>CITATION.cff</code> alongside the primary publication(s) of each queried biobank.
      </p>
    </section>
  );
}

export async function renderAboutPage({ dataset }: { dataset: Dataset }) {
  if (dataset.source === "public") {
    const buildLabel = dataset.genomeBuild ?? "Not confirmed";
    const capabilities = datasetCapabilities(dataset);
    const apiLabel = datasetApiLabel(dataset);
    return (
      <div className={`app-container ${styles.page}`}>
        <div className={styles.breadcrumb}>
          <Breadcrumb items={[{ label: "Home", href: "/" }, { label: "About" }]} />
        </div>
        <header className={styles.header}>
          <p className={styles.eyebrow}>Public source summary</p>
          <h1 className={styles.pageTitle}>About PheMesh</h1>
        </header>

        <section className={styles.band} aria-labelledby="about-study-heading">
          <div className={styles.primary}>
            <div className={styles.titleRow}>
              <h2 id="about-study-heading" className={styles.sectionHeading}>{dataset.name}</h2>
              <div className={styles.badgeGroup}>
                <span className={styles.badge}>
                  <Globe size={12} strokeWidth={1.7} aria-hidden="true" />
                  {`Public · ${apiLabel}`}
                </span>
                <span className={`${styles.badge} ${styles.badgeNeutral}`}>{buildLabel}</span>
                {dataset.ancestryGroup !== "Unverified" ? (
                  <span className={`${styles.badge} ${styles.badgeSoft}`}>{dataset.ancestryGroup}</span>
                ) : null}
                <span className={`${styles.badge} ${styles.badgeSoft}`}>{dataset.modality}</span>
              </div>
            </div>

            <p className={styles.lead}>{dataset.description}</p>
            {dataset.methodsSummary ? <p className={styles.prose}>{dataset.methodsSummary}</p> : null}

            <dl className={`${styles.metadata} ${styles.metadataPublic}`}>
              <div className={styles.metadataItem}>
                <dt>Genome build</dt>
                <dd className={styles.monoValue}>{buildLabel}</dd>
              </div>
              {dataset.ancestryGroup !== "Unverified" ? (
                <div className={styles.metadataItem}>
                  <dt>Ancestry group</dt>
                  <dd>{dataset.ancestryGroup}</dd>
                </div>
              ) : null}
              <div className={styles.metadataItem}>
                <dt>Modality</dt>
                <dd>{dataset.modality}</dd>
              </div>
              <div className={styles.metadataItem}>
                <dt>Phenotypes</dt>
                <dd>{dataset.phenotypes}</dd>
              </div>
              <div className={styles.metadataItem}>
                <dt>Variants</dt>
                <dd>{dataset.variants}</dd>
              </div>
              <div className={styles.metadataItem}>
                <dt>Participants</dt>
                <dd>{dataset.participants}</dd>
              </div>
            </dl>
            <p className={styles.metaNote}>
              Catalog summary; actual variant coverage and sample size can vary by phenotype.
            </p>
          </div>

          <ExploreRail dataset={dataset} />
        </section>

        {dataset.dataUsage ? (
          <section className={styles.band} aria-labelledby="about-attribution-heading">
            <div className={styles.primary}>
              <h2 id="about-attribution-heading" className={styles.sectionHeading}>
                Source attribution and data use
              </h2>
              <p className={styles.attributionText}>{dataset.dataUsage.text}</p>
            </div>
            <div className={styles.rail}>
              <div className={styles.railGroup}>
                <p className={styles.railLabel}>
                  {dataset.dataUsage.license ? "Policies and license" : "Attribution and policies"}
                </p>
                <div className={styles.externalRow}>
                  <ExternalSourceLink href={dataset.dataUsage.url}>
                    Source attribution and usage policies
                  </ExternalSourceLink>
                  <p className={styles.hostHint}>{formatHostPath(dataset.dataUsage.url)}</p>
                </div>
                {dataset.dataUsage.license ? (
                  <div className={styles.licenseWrap}>
                    <ExternalSourceLink
                      href={dataset.dataUsage.license.url}
                      className={styles.licensePill}
                    >
                      {dataset.dataUsage.license.name} license
                    </ExternalSourceLink>
                  </div>
                ) : null}
              </div>
            </div>
          </section>
        ) : null}

        <section className={styles.section} aria-labelledby="about-interpreting-heading">
          <h2 id="about-interpreting-heading" className={styles.sectionHeading}>
            Interpreting these results
          </h2>
          <p className={styles.sectionSubtitle}>
            Statistical boundaries and practical notes for reading associations in this public view.
          </p>

          <div className={styles.interpretGrid}>
            <div className={styles.interpretColumn}>
              <h3 className={styles.subheading}>Scientific interpretation</h3>
              <ul className={styles.interpretList}>
                <li className={styles.interpretItem}>
                  <strong>Association is not causation.</strong> A statistically significant association indicates correlation with the phenotype, not that the variant itself is causal or acts through the nearest gene.
                </li>
                <li className={styles.interpretItem}>
                  <strong>Significance thresholds.</strong> Genome-wide significance is evaluated at <ScientificThreshold value={GENOME_WIDE_SIG} />; loci down to <ScientificThreshold value={PEAK_PVAL_THRESHOLD} /> are shown for suggestive follow-up rather than definitive findings.
                </li>
                <li className={styles.interpretItem}>
                  <strong>Missing results are not null results.</strong> Unreported variants, effects, allele frequencies, annotations, or sample sizes remain blank rather than inferred—an absent signal may reflect filtering, imputation coverage, or power rather than no effect.
                </li>
                <li className={styles.interpretItem}>
                  <strong>Fixed genome build.</strong> Coordinates retain the study’s declared genome build ({dataset.genomeBuild ?? "as declared upstream"}); no liftover or coordinate conversion is performed between builds.
                </li>
                {capabilities.stratifiedGroups ? (
                  <li className={styles.interpretItem}>
                    <strong>Overlapping analysis groups.</strong>{" "}
                    {capabilities.interactions.phenotypeSummary ? (
                      <>
                        Standard additive associations are shown by ancestry and sex analysis group; groups overlap and are not independent replications. Phenotype pages provide same-study Miami and regional comparisons, while{" "}
                        <Link href="/interactions" prefetch={false} className={styles.inlineLink}>interaction analyses</Link>{" "}
                        have a separate browser with their own term, model, and source test.
                      </>
                    ) : (
                      "Standard additive associations are shown by ancestry and sex analysis group; groups overlap and are not independent replications. Phenotype pages provide same-study Miami and regional comparisons across analysis groups."
                    )}
                  </li>
                ) : null}
              </ul>
            </div>

            <div className={styles.interpretColumn}>
              <h3 className={styles.subheading}>About this public view</h3>
              <ul className={styles.interpretList}>
                <li className={styles.interpretItem}>
                  <strong>Live upstream summaries.</strong>{" "}
                  {capabilities.topHits
                    ? "Manhattan plots, regional views, variant PheWAS, and top hits are read directly from the upstream study catalog, including precomputed plot summaries and capped top-hit lists. Use the study’s own download resources for complete, unfiltered summary-statistic files."
                    : "Precomputed plot summaries and association queries are read directly from the upstream study portal. Use the study’s own download resources for complete, unfiltered summary-statistic files."}
                </li>
                {dataset.publicApi === "finngen" ? (
                  <li className={styles.interpretItem}>
                    <strong>Per-phenotype portal summaries.</strong> FinnGen portals supply per-phenotype Manhattan, QQ, regional, gene, and variant summaries directly, without a separate cross-phenotype top-hits summary endpoint. Use the{" "}
                    <Link href="/phenotypes" prefetch={false} className={styles.inlineLink}>phenotype catalog</Link>{" "}
                    to sort endpoints by genome-wide significant locus count.
                  </li>
                ) : null}
                <li className={styles.interpretItem}>
                  <strong>Regional annotations and LD.</strong> Where available, gene tracks, recombination rates, catalog annotations, and reference-panel linkage disequilibrium match the study’s declared genome build and load independently, so annotation service outages do not block association results.
                </li>
                <li className={styles.interpretItem}>
                  <strong>Exports and shared links.</strong> Downloads record their dataset and result identity and include the rows or summary ranges supplied by the source. Shared view links load the currently available evidence and indicate when an upstream snapshot has changed.
                </li>
                <li className={styles.interpretItem}>
                  <strong>Dataset isolation.</strong> Every view is scoped to the selected study. Switching datasets opens the target study’s home page so coordinates and phenotype codes never carry across studies or genome builds.
                </li>
              </ul>
            </div>
          </div>
        </section>

        <PheMeshAuthorshipSection />
      </div>
    );
  }

  let counts: Awaited<ReturnType<typeof getCatalogCounts>> | null = null;
  let ancestries: AncestryLookup | null = null;
  let coverage: CoverageRange | null = null;
  try {
    ({ counts, ancestries, coverage } = await withDatasetData(dataset, ["about"], async () => ({
      counts: getCatalogCounts(),
      ancestries: getAncestries(),
      coverage: getCoverageRange(),
    })));
  } catch (error) {
    if (!isNoValidRelease(error)) throw error;
  }
  const strata = ancestries ?? EMPTY_ANCESTRY_LOOKUP;
  const singleStratum = strata.list.length === 1;
  const strataSummary = ancestries ? strataSentence(ancestries) : "";
  const coverageSummary = coverageNote(coverage, strata);
  const pooledNames = joinNames(strata.pooled.map((entry) => entry.label));
  const pooledPlural = strata.pooled.length > 1;
  const identityConfirmed = dataset.identityStatus === "confirmed";
  const buildLabel = dataset.genomeBuild ?? "Not confirmed";

  return (
    <div className={`app-container ${styles.page}`}>
      <div className={styles.breadcrumb}>
        <Breadcrumb items={[{ label: "Home", href: "/" }, { label: "About" }]} />
      </div>
      <header className={styles.header}>
        <p className={styles.eyebrow}>Local study release</p>
        <h1 className={styles.pageTitle}>About PheMesh</h1>
      </header>

      <section className={styles.band} aria-labelledby="about-study-heading">
        <div className={styles.primary}>
          <div className={styles.titleRow}>
            <h2 id="about-study-heading" className={styles.sectionHeading}>{dataset.name}</h2>
            <div className={styles.badgeGroup}>
              <span className={`${styles.badge} ${identityConfirmed ? styles.badgeConfirmed : styles.badgeUnverified}`}>
                {identityConfirmed ? (
                  <ShieldCheck size={12} strokeWidth={1.7} aria-hidden="true" />
                ) : (
                  <ShieldAlert size={12} strokeWidth={1.7} aria-hidden="true" />
                )}
                {identityConfirmed ? "Identity confirmed" : "Identity unverified"}
              </span>
              <span className={`${styles.badge} ${styles.badgeNeutral}`}>{buildLabel}</span>
              {dataset.ancestryGroup !== "Unverified" ? (
                <span className={`${styles.badge} ${styles.badgeSoft}`}>{dataset.ancestryGroup}</span>
              ) : null}
            </div>
          </div>

          <p className={styles.lead}>{dataset.description}</p>
          <p className={styles.prose}>
            <strong>Cohort identity: {dataset.identityStatus ?? "unverified"}.</strong>{" "}
            {dataset.provenance}
          </p>
          <p className={styles.prose}>
            {strataSummary ? `${strataSummary} ` : null}All positions are on{" "}
            <strong>{dataset.genomeBuild ?? "an unconfirmed genome build"}</strong>.
            {counts ? (
              <>
                {" "}Currently serving{" "}
                <span className="font-mono tabular-nums">{counts.traits}</span> phenotypes across{" "}
                <span className="font-mono tabular-nums">{counts.series}</span> ancestry series.
              </>
            ) : null}
          </p>
          <p className={styles.prose}>
            Participants: {dataset.participants}. Sample sizes, cases, and controls are shown per phenotype or association when supplied.
          </p>

          <dl className={styles.metadata}>
            <div className={styles.metadataItem}>
              <dt>Genome build</dt>
              <dd className={styles.monoValue}>{buildLabel}</dd>
            </div>
            <div className={styles.metadataItem}>
              <dt>Cohort identity</dt>
              <dd>{identityConfirmed ? "Confirmed" : "Unverified"}</dd>
            </div>
            {dataset.ancestryGroup !== "Unverified" ? (
              <div className={styles.metadataItem}>
                <dt>Ancestry group</dt>
                <dd>{dataset.ancestryGroup}</dd>
              </div>
            ) : null}
            {counts ? (
              <>
                <div className={styles.metadataItem}>
                  <dt>Phenotypes served</dt>
                  <dd className={styles.monoValue}>{counts.traits.toLocaleString()}</dd>
                </div>
                <div className={styles.metadataItem}>
                  <dt>Ancestry series</dt>
                  <dd className={styles.monoValue}>{counts.series.toLocaleString()}</dd>
                </div>
              </>
            ) : null}
          </dl>
          <p className={styles.metaNote}>
            {singleStratum
              ? "Variant coverage and sample size can vary by phenotype."
              : "Variant coverage and sample size can vary by phenotype and ancestry stratum."}
          </p>
          {counts ? null : (
            <div className={styles.unavailable}>
              <AssociationDataUnavailable />
            </div>
          )}
        </div>

        <ExploreRail dataset={dataset} />
      </section>

      <section className={styles.section} aria-labelledby="about-methods-heading">
        <h2 id="about-methods-heading" className={styles.sectionHeading}>
          Analysis methods and QC
        </h2>
        {dataset.methods?.length ? (
          <div className={styles.methodsGrid}>
            {dataset.methods.map((method) => (
              <section key={method.title} className={styles.methodItem}>
                <h3 className={styles.methodTitle}>{method.title}</h3><p className={styles.methodText}>{method.text}</p>
              </section>
            ))}
          </div>
        ) : (
          <p className={styles.emptyNotice}>
            Analysis methods and QC have not been supplied with this dataset. Confirm the cohort and its source documentation before attributing study methods or release claims.
          </p>
        )}
      </section>

      <section className={styles.section} aria-labelledby="about-interpreting-heading">
        <h2 id="about-interpreting-heading" className={styles.sectionHeading}>
          Interpreting these results
        </h2>
        <p className={styles.sectionSubtitle}>
          {singleStratum
            ? "Key statistical caveats for interpreting associations in this local release."
            : "Key statistical caveats for interpreting associations across strata in this local release."}
        </p>
        <ul className={styles.interpretListFlat}>
          <li className={styles.interpretItem}>
            <strong>Association is not causation.</strong> A significant p-value means the association is unlikely under the null, not that the variant causes the trait.
          </li>
          <li className={styles.interpretItem}>
            <strong>Two thresholds are shown.</strong> Genome-wide significant is{" "}
            <span className={styles.mathToken}>p ≤ 5×10<sup>−8</sup></span>. Locus detection opens at{" "}
            <span className={styles.mathToken}>p ≤ 1×10<sup>−6</sup></span>. Sub-significant loci are for follow-up, not for reporting as findings.
          </li>
          <li className={styles.interpretItem}>
            <strong>{coverageSummary.heading}</strong>{" "}
            {coverageSummary.body}
          </li>
          <li className={styles.interpretItem}>
            <strong>Genomic-inflation context.</strong>{" "}
            {singleStratum ? (
              <>
                A genomic-inflation factor is reported per phenotype for {strata.list[0].label}.
                {pooledNames === "" ? null : (
                  <>
                    {" "}If its p-values were already corrected for genomic inflation upstream, its λ is approximately 1 by construction. The pooled label alone does not establish the analysis model.
                  </>
                )}
              </>
            ) : (
              <>
                A genomic-inflation factor is reported for every stratum
                {pooledNames === "" ? "." : (
                  <>
                    , including {pooledNames}. If {pooledPlural ? "those strata’s" : "that stratum’s"} p-values were already corrected for genomic inflation upstream, {pooledPlural ? "their λ is" : "its λ is"} approximately 1 by construction. The pooled label alone does not establish the analysis model.
                  </>
                )}
              </>
            )}
          </li>
          <li className={styles.interpretItem}>
            <strong>Rare variants carry wide confidence intervals.</strong> Associations resting on few allele copies are fragile even when the p-value is small.
          </li>
        </ul>
      </section>

      <PheMeshAuthorshipSection />
    </div>
  );
}

export async function renderAllDatasetsAboutPage() {
  const localAvailable = hasLocalRelease();
  const localDataset = getLocalDataset();
  const datasets = datasetsWithLocal(localDataset, localAvailable);
  const publicDatasets = datasets.filter((dataset) => dataset.source === "public");
  const { grch38Count, grch37Count, ancestryCounts } = datasetFilterCounts(datasets);
  const protocolCount = new Set(publicDatasets.map((dataset) => datasetApiLabel(dataset))).size;

  return (
    <div className={`app-container ${styles.page}`}>
      <div className={styles.breadcrumb}>
        <Breadcrumb items={[{ label: "All datasets", href: ALL_DATASETS_PATH }, { label: "About" }]} />
      </div>
      <header className={styles.header}>
        <p className={styles.eyebrow}>Federated platform overview</p>
        <h1 className={styles.pageTitle}>About PheMesh</h1>
      </header>

      <section className={styles.band} aria-labelledby="about-platform-heading">
        <div className={styles.primary}>
          <div className={styles.titleRow}>
            <h2 id="about-platform-heading" className={styles.sectionHeading}>
              All datasets
            </h2>
            <div className={styles.badgeGroup}>
              <span className={styles.badge}>
                <Globe size={12} strokeWidth={1.7} aria-hidden="true" />
                {`${publicDatasets.length} public biobanks`}
              </span>
              {localAvailable ? (
                <span className={`${styles.badge} ${styles.badgeSoft}`}>
                  <Database size={12} strokeWidth={1.7} aria-hidden="true" />
                  1 local release
                </span>
              ) : null}
              <span className={`${styles.badge} ${styles.badgeNeutral}`}>GRCh38 &amp; GRCh37</span>
              <span className={`${styles.badge} ${styles.badgeSoft}`}>MIT open-source</span>
            </div>
          </div>

          <p className={styles.lead}>
            PheMesh is an open-source federated GWAS and PheWAS analysis platform spanning{" "}
            {publicDatasets.length} live public biobank sources
            {localAvailable ? ` and the mounted local release (${localDataset.name})` : ""}.
          </p>
          <p className={styles.prose}>
            It queries public PheWeb 1, PheWeb 2, FinnGen, and AWS S3 / NHGRI-EBI GWAS-SSF Cloud
            Tabix archives on demand
            {localAvailable ? " alongside local Tabix and SQLite PheWeb files in place" : ""}, with
            no separate database server and without storing individual-level participant data.
          </p>

          <dl className={`${styles.metadata} ${styles.metadataPublic}`}>
            <div className={styles.metadataItem}>
              <dt>Connected datasets</dt>
              <dd className={styles.monoValue}>{datasets.length}</dd>
            </div>
            <div className={styles.metadataItem}>
              <dt>Public sources</dt>
              <dd className={styles.monoValue}>{publicDatasets.length}</dd>
            </div>
            <div className={styles.metadataItem}>
              <dt>Genome builds</dt>
              <dd className={styles.monoValue}>{`${grch38Count} GRCh38 · ${grch37Count} GRCh37`}</dd>
            </div>
            <div className={styles.metadataItem}>
              <dt>Ancestry groups</dt>
              <dd>{`${ancestryCounts.length} groups`}</dd>
            </div>
            <div className={styles.metadataItem}>
              <dt>Wire protocols</dt>
              <dd>{`${protocolCount} protocols`}</dd>
            </div>
            <div className={styles.metadataItem}>
              <dt>Local release</dt>
              <dd>{localAvailable ? localDataset.shortName : "None mounted"}</dd>
            </div>
          </dl>
          <p className={styles.metaNote}>
            Each public biobank is queried live from its upstream portal or cloud archive. Open an
            individual study below for its cohort methods, policies, and citations.
          </p>
        </div>

        <aside className={styles.rail} aria-label="Cross-dataset navigation and resources">
          <nav aria-labelledby="about-explore-heading" className={styles.railGroup}>
            <p id="about-explore-heading" className={styles.railLabel}>Explore all datasets</p>
            <ul className={styles.railList}>
              <li>
                <NextLink href={ALL_DATASETS_PATH} prefetch={false} className={styles.railLink}>
                  <span>Search all datasets</span>
                  <ArrowRight size={15} className={styles.railArrow} aria-hidden="true" />
                </NextLink>
              </li>
              <li>
                <NextLink href={GLOBAL_VARIANT_COMPARE_PATH} prefetch={false} className={styles.railLink}>
                  <span>Compare a variant</span>
                  <ArrowRight size={15} className={styles.railArrow} aria-hidden="true" />
                </NextLink>
              </li>
              {localAvailable ? (
                <li>
                  <NextLink href="/about" prefetch={false} className={styles.railLink}>
                    <span>{`${localDataset.shortName} study details`}</span>
                    <ArrowRight size={15} className={styles.railArrow} aria-hidden="true" />
                  </NextLink>
                </li>
              ) : null}
            </ul>
          </nav>
          <div className={styles.railGroup}>
            <p className={styles.railLabel}>Open-source project</p>
            <div className={styles.externalRow}>
              <ExternalSourceLink href="https://github.com/npm-temus/PheMesh">
                Source code and documentation
              </ExternalSourceLink>
              <p className={styles.hostHint}>github.com/npm-temus/PheMesh</p>
            </div>
            <div className={styles.licenseWrap}>
              <ExternalSourceLink
                href="https://opensource.org/licenses/MIT"
                className={styles.licensePill}
              >
                MIT license
              </ExternalSourceLink>
            </div>
          </div>
        </aside>
      </section>

      <section className={styles.section} aria-labelledby="about-datasets-heading">
        <h2 id="about-datasets-heading" className={styles.sectionHeading}>
          Connected datasets
        </h2>
        <p className={styles.sectionSubtitle}>
          Every study retains its own genome build, provenance, and upstream data-use terms. Select
          any study to review its methods and citation guidance.
        </p>
        <ul className={styles.datasetGrid}>
          {datasets.map((dataset) => (
            <li key={dataset.id} className={styles.datasetRow}>
              <NextLink
                href={datasetHref(dataset, "about")}
                prefetch={false}
                className={styles.datasetLink}
              >
                {dataset.name}
              </NextLink>
              <span className={styles.datasetMeta}>
                {dataset.ancestryGroup !== "Unverified" ? <span>{dataset.ancestryGroup}</span> : null}
                <span>{datasetApiLabel(dataset)}</span>
                <span className={styles.monoValue}>{dataset.genomeBuild ?? "Not confirmed"}</span>
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className={styles.section} aria-labelledby="about-interpreting-heading">
        <h2 id="about-interpreting-heading" className={styles.sectionHeading}>
          Interpreting cross-biobank results
        </h2>
        <p className={styles.sectionSubtitle}>
          Statistical guardrails and scope boundaries for cross-dataset search, variant comparison,
          and colocalization.
        </p>

        <div className={styles.interpretGrid}>
          <div className={styles.interpretColumn}>
            <h3 className={styles.subheading}>Statistical governance</h3>
            <ul className={styles.interpretList}>
              <li className={styles.interpretItem}>
                <strong>Association is not causation.</strong> PheMesh works exclusively on
                pre-computed summary statistics; it does not run new GWAS, establish causal
                variants, or store individual-level participant data.
              </li>
              <li className={styles.interpretItem}>
                <strong>Significance thresholds.</strong> Genome-wide significance is evaluated at{" "}
                <ScientificThreshold value={GENOME_WIDE_SIG} />; loci down to{" "}
                <ScientificThreshold value={PEAK_PVAL_THRESHOLD} /> are shown for suggestive
                follow-up rather than definitive findings.
              </li>
              <li className={styles.interpretItem}>
                <strong>Allele alignment and cross-build liftover.</strong> Cross-biobank variant
                comparisons align REF/ALT orientations, flag suspected palindromic strand flips, and
                map GRCh38 ↔ GRCh37 coordinates reciprocally via UCSC chains (badged as lifted).
              </li>
              <li className={styles.interpretItem}>
                <strong>Scale partitioning and sample overlap.</strong> Logistic log-odds and
                quantitative betas stay on separate axes; heterogeneity is computed over
                scale-matched, zero-overlap Maximal Independent Subsets (MIS), and overlapping
                cohorts or p-value-truncated windows are blocked by default in colocalization.
              </li>
            </ul>
          </div>

          <div className={styles.interpretColumn}>
            <h3 className={styles.subheading}>About federated views</h3>
            <ul className={styles.interpretList}>
              <li className={styles.interpretItem}>
                <strong>Live upstream queries.</strong> Search, variant comparisons, and
                colocalization windows query each biobank portal or Cloud Tabix archive on demand,
                so an individual source outage affects only that study.
              </li>
              <li className={styles.interpretItem}>
                <strong>Independent phenotype definitions.</strong> Matching phenotype names across
                biobanks do not imply identical clinical definitions, ascertainment, or regression
                models.
              </li>
              <li className={styles.interpretItem}>
                <strong>Export provenance.</strong> Downloads record their dataset identity,
                provenance metadata, and snapshot state. Use each study’s own download resources for
                complete, unfiltered summary-statistic files.
              </li>
              <li className={styles.interpretItem}>
                <strong>Attribution and data use.</strong> Always consult and cite the primary
                publication(s) and usage policies of each queried biobank alongside PheMesh.
              </li>
            </ul>
          </div>
        </div>
      </section>

      <PheMeshAuthorshipSection />
    </div>
  );
}
