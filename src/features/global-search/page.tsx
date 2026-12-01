import "server-only";

import Link from "next/link";
import { ArrowRight, Check, ChevronDown, Database, GitCompareArrows, Globe, Info, Minus, ScanSearch, TriangleAlert } from "lucide-react";
import { Suspense, type ReactNode } from "react";
import { globalVariantCompareHref, isComparableVariantQuery } from "@/features/global-variant-compare/query";
import {
  GLOBAL_VARIANT_COMPARE_PATH,
  datasetFilterCounts,
  datasetHref,
  datasetSwitchHref,
  datasetsWithLocal,
  type Dataset,
} from "@/lib/datasets";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import { hasLocalRelease } from "@/lib/pheweb/paths";
import { isCoordinateText } from "@/lib/pheweb/public-source";
import type { SuggestionKind } from "@/lib/search-kinds";
import { buildBadgeClass } from "./badges";
import { DatasetIdentity, SourceLink } from "./dataset-identity";
import { DirectorySection } from "./directory-section";
import {
  isNumericFigure,
  orderDatasets,
  sourceFacts,
  sourceLabel,
  toDirectoryItems,
} from "./format";
import { globalSearchHref, searchQuery, searchQueryError } from "./query";
import { ResultsToolbar } from "./results-toolbar";
import { GlobalSearchBox } from "./search-box";
import styles from "./global-search.module.css";
import { searchDataset, type DatasetSearchResult, type SearchRow } from "./server";

/** Shown per kind before the rest is left to the dataset's own pages. */
const ROWS_PER_KIND = 5;

const GROUPS: readonly { kind: SuggestionKind; title: string }[] = [
  { kind: "trait", title: "Phenotypes" },
  { kind: "domain", title: "Domains" },
  { kind: "gene", title: "Genes" },
  { kind: "variant", title: "Variants" },
  { kind: "locus", title: "Loci" },
];

/** Signal on public sources across ancestry groups and modalities. */
const EXAMPLES = [
  { label: "Variant", text: "rs7903146" },
  { label: "Gene", text: "TCF7L2" },
  { label: "EAS Variant", text: "rs671" },
  { label: "Metabolite Gene", text: "SPTLC3" },
  { label: "Phenotype", text: "type 2 diabetes" },
];

/** A dataset's answer once it settles. */
type Answer = Promise<DatasetSearchResult>;

/**
 * Every search starts here, at once, before anything renders: a row then waits only for its
 * own answer, and the page is as slow as its slowest dataset rather than the sum of them.
 */
export function startSearches(datasets: readonly Dataset[], text: string): Map<string, Answer> {
  return new Map(datasets.map((dataset) => [dataset.id, searchDataset(dataset, text)]));
}

/** Since the source was asked: a cached answer is as old as its fetch, not as new as this page. */
export function retrievedLabel(retrievedAt: string, now = Date.now()): string {
  const minutes = Math.floor(Math.max(0, now - Date.parse(retrievedAt)) / 60_000);
  return minutes < 1 ? "Asked just now" : `Asked ${minutes} min ago, kept for up to an hour`;
}

/**
 * The registry's figures in one line. Only figures: "Live catalog" and "Varies by phenotype"
 * are honest in a column of their own and say nothing here.
 */
export function holdingsLine(dataset: Dataset): string | null {
  const parts = [
    [dataset.phenotypes, "phenotypes"],
    [dataset.variants, "variants"],
    [dataset.participants, "participants"],
  ].filter(([value]) => isNumericFigure(value)).map(([value, noun]) => `${value} ${noun}`);
  return parts.length ? parts.join(" · ") : null;
}

function Note({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <p className={styles.note}>
      {children}
      {action ? <> {action}</> : null}
    </p>
  );
}

/** A full reload, not a client transition: the point is to ask the source again. */
function Retry({ text }: { text: string }) {
  return <a href={globalSearchHref(text)}>Try again</a>;
}

/** One dataset's answer. Its states never borrow from another dataset's. */
export function ResultBody({ dataset, text, result }: { dataset: Dataset; text: string; result: DatasetSearchResult }) {
  if (result.status === "slow")
    return <Note action={<Retry text={text} />}>Still waiting for this study’s server. The request is still running, so trying again is usually quick.</Note>;
  if (result.status === "unavailable")
    return <Note action={<Retry text={text} />}>This study’s server did not answer.</Note>;
  if (result.status === "invalid")
    return <Note>This study’s server answered in a format this browser does not read.</Note>;
  if (result.status === "no_data")
    return <Note>No data is available for this dataset.</Note>;
  if (result.rows.length === 0) return <Note>No matches.</Note>;

  const groups = GROUPS.flatMap((group) => {
    const rows = result.rows.filter((row) => row.kind === group.kind);
    return rows.length ? [{ ...group, rows }] : [];
  });
  return (
    <dl className={styles.groups}>
      {groups.map((group) => (
        <div key={group.kind}>
          <dt className={styles.groupTitle}>{group.title}</dt>
          <dd>
            <ul className={styles.matchList}>
              {group.rows.slice(0, ROWS_PER_KIND).map((row, index) => (
                <ResultRow key={`${row.kind}:${row.href}:${index}`} row={row} />
              ))}
            </ul>
            {group.kind === "trait" ? (
              <p className={styles.more}>
                <Link href={`${datasetHref(dataset, "phenotypes")}?${new URLSearchParams({ q: text })}`} prefetch={false}>
                  {`All matching phenotypes in ${dataset.shortName}`}
                </Link>
              </p>
            ) : group.rows.length > ROWS_PER_KIND ? (
              <p className={styles.more}>{`and ${group.rows.length - ROWS_PER_KIND} more`}</p>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ResultRow({ row }: { row: SearchRow }) {
  return (
    <li className={styles.matchItem}>
      <Link href={row.href} prefetch={false} className={styles.matchLink}>
        <span>{row.label}</span>
        <ArrowRight size={13} strokeWidth={1.5} aria-hidden="true" />
      </Link>
      {row.detail ? <span className={styles.matchDetail}>{row.detail}</span> : null}
    </li>
  );
}

type Standing = "found" | "none" | "failed";

function standing(result: DatasetSearchResult): Standing {
  if (result.status !== "ready") return "failed";
  return result.rows.length > 0 ? "found" : "none";
}

const FAILED: Record<Exclude<DatasetSearchResult["status"], "ready">, string> = {
  unavailable: "Unavailable",
  slow: "Still waiting",
  invalid: "Unreadable",
  no_data: "No data",
};

function StatusChip({ result }: { result: DatasetSearchResult }) {
  if (result.status !== "ready")
    return <span data-result-status="failed" className={`${styles.status} ${styles.failed}`}><TriangleAlert size={12} aria-hidden="true" />{FAILED[result.status]}</span>;
  return result.rows.length > 0
    ? <span data-result-status="found" className={`${styles.status} ${styles.found}`}><Check size={12} aria-hidden="true" />Found</span>
    : <span data-result-status="none" className={`${styles.status} ${styles.none}`}><Minus size={12} aria-hidden="true" />No match</span>;
}

async function Status({ answer }: { answer: Answer }) {
  return <StatusChip result={await answer} />;
}

async function Matches({ dataset, text, answer }: { dataset: Dataset; text: string; answer: Answer }) {
  return <ResultBody dataset={dataset} text={text} result={await answer} />;
}

/** The last line of the source cell: known only once the dataset has answered. */
async function Retrieved({ dataset, answer }: { dataset: Dataset; answer: Answer }) {
  const result = await answer;
  if (result.status !== "ready") return null;
  const said = dataset.source === "local" ? "Read for this request" : result.retrievedAt ? retrievedLabel(result.retrievedAt) : null;
  return said ? <div>{said}</div> : null;
}

function Waiting({ dataset }: { dataset: Dataset }) {
  return (
    <div>
      <span className="sr-only">{`Searching ${dataset.shortName}…`}</span>
      <div aria-hidden="true" className="animate-pulse motion-reduce:animate-none space-y-2">
        <div className="h-4 w-full max-w-[380px] rounded bg-muted" />
        <div className="h-4 w-3/5 max-w-[240px] rounded bg-muted" />
      </div>
    </div>
  );
}

function DatasetCell({ dataset, holdings, text, answer }: { dataset: Dataset; holdings: string | null; text: string; answer: Answer }) {
  return (
    <th scope="row" className={styles.cell}>
      <DatasetIdentity dataset={dataset} href={datasetSwitchHref(dataset)}>
        <span className={buildBadgeClass(dataset.genomeBuild)}>
          {dataset.genomeBuild ?? "Build not reported"}
        </span>
      </DatasetIdentity>
      <details className={styles.details}>
        <summary>Study details <ChevronDown size={12} aria-hidden="true" /></summary>
        <div className={styles.detailsBody}>
          <SourceDetails dataset={dataset} text={text} answer={answer} />
          {holdings ? <p className={styles.holdings}>{holdings}</p> : null}
        </div>
      </details>
    </th>
  );
}

function SourceDetails({ dataset, text, answer }: { dataset: Dataset; text: string; answer: Answer }) {
  const label = sourceLabel(dataset);
  return (
    <div className={styles.source}>
      {dataset.source === "public" ? <SourceLink url={dataset.url} label={label} /> : <span className={styles.sourceLocal}>{label}</span>}
      <div className={styles.sourceMeta}>{sourceFacts(dataset)}</div>
      <Suspense key={`retrieved:${dataset.id}:${text}`} fallback={null}>
        <Retrieved dataset={dataset} answer={answer} />
      </Suspense>
    </div>
  );
}

/** One dataset asked the question: whether it has it, and what matched. */
function ResultRowFor({ dataset, text, answer }: { dataset: Dataset; text: string; answer: Answer }) {
  return (
    <tr
      id={`dataset-${dataset.id}`}
      data-dataset-row=""
      data-ancestry={dataset.ancestryGroup}
      data-build={dataset.genomeBuild ?? "unknown"}
      className={styles.resultRow}
    >
      <DatasetCell dataset={dataset} holdings={holdingsLine(dataset)} text={text} answer={answer} />
      <td className={`${styles.cell} ${styles.matchesCell}`}>
        <Suspense key={`matches:${dataset.id}:${text}`} fallback={<Waiting dataset={dataset} />}>
          <Matches dataset={dataset} text={text} answer={answer} />
        </Suspense>
      </td>
      <td className={`${styles.cell} ${styles.statusCell}`}>
        <Suspense key={`status:${dataset.id}:${text}`} fallback={<span data-result-status="pending" aria-hidden="true" className="inline-block h-5 w-16 animate-pulse rounded bg-muted motion-reduce:animate-none" />}>
          <Status answer={answer} />
        </Suspense>
      </td>
    </tr>
  );
}

/** How many datasets have it, in the words the list pages count their rows with. Settles when the slowest dataset does. */
async function Summary({ datasets, answers }: { datasets: readonly Dataset[]; answers: ReadonlyMap<string, Answer> }) {
  const standings = await Promise.all(
    datasets.map(async (dataset) => {
      const answer = answers.get(dataset.id);
      return answer ? standing(await answer) : ("failed" as const);
    }),
  );
  const count = (wanted: Standing) => standings.filter((value) => value === wanted).length;
  const failed = count("failed");
  return (
    <>
      Found in <strong>{count("found")}</strong> of <strong>{datasets.length}</strong> datasets
      {failed ? ` · ${failed} did not answer` : null}
    </>
  );
}

export async function renderGlobalSearchPage({ query }: { query: string | undefined }) {
  const datasets = datasetsWithLocal(getLocalDataset(), hasLocalRelease());
  const orderedDatasets = orderDatasets(datasets);
  const parsed = searchQuery(query);
  const text = "text" in parsed ? parsed.text : null;
  const answers = text === null ? null : startSearches(orderedDatasets, text);
  const asked = answers ? answers.size : 0;
  const publicCount = datasets.filter((dataset) => dataset.source === "public").length;
  const localCount = datasets.length - publicCount;
  const { grch38Count, grch37Count, ancestryCounts } = datasetFilterCounts(orderedDatasets);
  const coordinateSearch = text !== null && isCoordinateText(text);
  const initialError =
    text === null && "problem" in parsed && parsed.problem !== "empty"
      ? searchQueryError(parsed.problem)
      : null;

  return (
    <div className={styles.page}>
      <section className={styles.hero} aria-labelledby="global-search-title">
        <div className={`app-container ${styles.heroContent}`}>
          <header className={styles.intro}>
            <div className={styles.introCopy}>
              <p className={styles.eyebrow}><ScanSearch size={15} strokeWidth={1.6} aria-hidden="true" />Explore across studies</p>
              <h1 id="global-search-title" className={styles.title}>Search all datasets</h1>
              <p className={styles.description}>
                {`Find a phenotype, gene or variant across all ${datasets.length} datasets in one search. See where it appears, then open a match to explore that study’s association results.`}
              </p>
            </div>
            <dl className={styles.scope} aria-label="Dataset sources">
              <div className={styles.scopeItem}>
                <dt><Globe size={13} strokeWidth={1.7} aria-hidden="true" />{publicCount === 1 ? "Public dataset" : "Public datasets"}</dt>
                <dd>{publicCount}<span className={styles.scopeHint}>live biobank APIs</span></dd>
              </div>
              {localCount > 0 ? (
                <div className={styles.scopeItem}>
                  <dt><Database size={13} strokeWidth={1.7} aria-hidden="true" />{localCount === 1 ? "Local dataset" : "Local datasets"}</dt>
                  <dd>{localCount}<span className={styles.scopeHint}>mounted release</span></dd>
                </div>
              ) : null}
            </dl>
          </header>

          <div className={styles.searchArea}>
            <Suspense fallback={null}>
              <GlobalSearchBox initialQuery={text ?? (query ?? "").trim()} initialError={initialError} />
            </Suspense>
            <div className={styles.examples} role="group" aria-label="Example searches">
              <span className={styles.exampleLabel}>Try an example</span>
              {EXAMPLES.map((example) => (
                <Link
                  key={example.text}
                  href={globalSearchHref(example.text)}
                  prefetch={false}
                  aria-current={example.text === text ? "true" : undefined}
                  className={styles.example}
                >
                  <span className={styles.exampleKind}>{example.label}</span>
                  <span className={styles.exampleTerm}>{example.text}</span>
                </Link>
              ))}
              <Link
                href={GLOBAL_VARIANT_COMPARE_PATH}
                prefetch={false}
                className={styles.example}
              >
                <GitCompareArrows size={12} aria-hidden="true" />
                <span className={styles.exampleTerm}>Global {datasets.length}-biobank forest plot</span>
              </Link>
            </div>
          </div>
        </div>
      </section>

      <section className={`app-container ${styles.results}`} aria-labelledby="dataset-results-title">
        {text === null || answers === null ? (
          <DirectorySection items={toDirectoryItems(orderedDatasets)} />
        ) : (
          <>
            <div className={styles.resultsHeading}>
              <div className={styles.resultsTitle}>
                <h2 id="dataset-results-title">Results by dataset</h2>
                <span className={styles.query}>{text}</span>
              </div>
              <p className={styles.summary} role="status" aria-live="polite" aria-atomic="true">
                <Suspense key={`summary:${text}`} fallback={<span>{`Searching ${asked} datasets…`}</span>}>
                  <Summary datasets={orderedDatasets} answers={answers} />
                </Suspense>
              </p>
            </div>
            <div className={`${styles.context} ${coordinateSearch ? styles.coordinateNote : ""}`}>
              {coordinateSearch ? <TriangleAlert size={14} aria-hidden="true" /> : <Info size={14} aria-hidden="true" />}
              <p>
                {coordinateSearch
                  ? <><strong>A position names a different site on GRCh37 and on GRCh38.</strong>{` Each dataset looked up ${text} on its own build, so matches are not the same variant across builds. Search an rsID to follow one variant.`}</>
                  : "Each dataset is searched on its own genome build. Matches open within that study; results are not combined or ranked across studies."}
              </p>
            </div>

            {isComparableVariantQuery(text) ? (
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-[#d6ccf0] bg-[#f6f3fc] px-4 py-3 text-sm">
                <div className="flex items-start gap-2.5">
                  <GitCompareArrows size={18} className="mt-0.5 shrink-0 text-[#584199]" aria-hidden="true" />
                  <div>
                    <p className="font-semibold text-[#1f1c29]">
                      Compare <span className="font-mono">{text}</span> in the live {datasets.length}-biobank allele-aligned forest plot
                    </p>
                    <p className="text-xs text-[#59526b]">
                      Harmonizes REF/ALT alleles across GRCh38 &amp; GRCh37, plots aligned β ± 95% CI and effect-allele frequency spectrum side by side, and exports SVG/TSV.
                    </p>
                  </div>
                </div>
                <Link
                  href={globalVariantCompareHref({ q: text })}
                  prefetch={false}
                  className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-[5px] bg-[#584199] px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#493582] hover:no-underline"
                >
                  Open global forest plot
                  <ArrowRight size={13} aria-hidden="true" />
                </Link>
              </div>
            ) : null}

            <ResultsToolbar
              totalCount={orderedDatasets.length}
              grch38Count={grch38Count}
              grch37Count={grch37Count}
              ancestryCounts={ancestryCounts}
            >
              <div className={styles.tableFrame} role="region" aria-label="Results by dataset">
                <table className={styles.table}>
                  <caption className="sr-only">{`Results for ${text}, one row per dataset`}</caption>
                  <colgroup>
                    <col className={styles.studyColumn} /><col className={styles.matchColumn} /><col className={styles.statusColumn} />
                  </colgroup>
                  <thead>
                    <tr>
                      <th scope="col">Dataset <span className="sr-only">and genome build</span></th>
                      <th scope="col">Matches</th>
                      <th scope="col">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orderedDatasets.map((dataset) => (
                      <ResultRowFor key={dataset.id} dataset={dataset} text={text} answer={answers.get(dataset.id)!} />
                    ))}
                  </tbody>
                </table>
              </div>
            </ResultsToolbar>
          </>
        )}
        <p className={styles.footerNote}>
          {text === null
            ? "Coverage figures are supplied by each study. Live catalogs and sample sizes can vary by phenotype."
            : "Studies differ in phenotype definitions, populations and sample size. A matching name does not imply comparable evidence."}
        </p>
      </section>
    </div>
  );
}
