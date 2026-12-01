import Link from "next/link";
import { Suspense } from "react";
import { ArrowRight, BookOpen, Info } from "lucide-react";
import Breadcrumb from "@/components/Breadcrumb";
import ListControls from "@/components/ListControls";
import Pagination from "@/components/Pagination";
import PValue from "@/components/PValue";
import { AnalysisModeNavigation } from "@/components/AnalysisModeNavigation";
import { ResolvedAnalysisModeNavigation } from "@/features/analysis-navigation/ResolvedAnalysisModeNavigation";
import { PhenotypeHero } from "@/features/phenotype-page/phenotype-hero";
import { TilePending } from "@/features/phenotype-page/tile-pending";
import { datasetApiLabel, datasetHref, type Dataset } from "@/lib/datasets";
import { datasetCapabilities } from "@/lib/dataset-capabilities";
import { interactionAnalyses, type InteractionDefinition } from "@/lib/pheweb/pheweb2-source";
import { wordMatcher } from "@/lib/search-text";
import { cn, focusRing, formatCategoryLabel } from "@/lib/utils";
import type { SearchParamRecord } from "@/features/visualizations-next/contracts";
import { loadInteractionPage, scalarInteractionParam } from "./server";
import { InteractionExplorer } from "./explorer";

const PAGE_SIZE = 25;
const SORT_OPTIONS = [
  { key: "best_pval", label: "Best interaction p", defaultOrder: "asc" },
  { key: "trait", label: "Name", defaultOrder: "asc" },
  { key: "num_groups", label: "Most analyses", defaultOrder: "desc" },
] as const;

function InteractionsUnsupportedNotice({ dataset }: { dataset: Dataset }) {
  const apiLabel = datasetApiLabel(dataset);
  return (
    <div className="app-container py-8">
      <Breadcrumb items={[{ label: "Home", href: datasetHref(dataset) }, { label: "Interactions" }]} />
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h1 className="font-heading text-2xl font-bold uppercase tracking-tight">
          Interaction analyses
        </h1>
        <p className="text-xs font-medium text-muted-foreground">
          {[apiLabel, dataset.genomeBuild].filter(Boolean).join(" · ")}
        </p>
      </div>
      <section
        aria-labelledby="interactions-unsupported-heading"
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
              id="interactions-unsupported-heading"
              className="mt-1 font-heading text-[18px] font-semibold leading-snug tracking-[-0.015em] text-foreground"
            >
              Interaction analyses are not published by {dataset.name}
            </h2>
            <p className="mt-2.5 text-[14px] leading-[1.65] text-foreground/75">
              This study does not supply a verified interaction-analysis API. Browse its additive
              GWAS phenotype catalog or review study methods and analysis groups on the About page.
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <Link
                href={datasetHref(dataset, "phenotypes")}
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
                href={datasetHref(dataset, "about")}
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

/** One catalog entry per phenotype; analysis groups are chosen on its detail page. */
export async function renderInteractionDirectory(dataset: Dataset, params: SearchParamRecord) {
  if (!datasetCapabilities(dataset).interactions.phenotypeSummary) {
    return <InteractionsUnsupportedNotice dataset={dataset} />;
  }
  const definitions = await interactionAnalyses(dataset);
  const query = (scalarInteractionParam(params, "q") ?? "").trim();
  const rawPage = scalarInteractionParam(params, "page", 8);
  const requestedPage = rawPage && /^\d+$/.test(rawPage) ? Math.max(1, Math.min(10_000, Number(rawPage))) : 1;
  const requestedSort = scalarInteractionParam(params, "sortBy", 32);
  const sort = SORT_OPTIONS.find((option) => option.key === requestedSort) ?? SORT_OPTIONS[0];
  const byTrait = new Map<string, InteractionDefinition[]>();
  for (const row of definitions) {
    const rows = byTrait.get(row.phenocode) ?? [];
    rows.push(row);
    byTrait.set(row.phenocode, rows);
  }
  const matches = wordMatcher<InteractionDefinition>(
    query,
    (row) => `${row.label ?? ""} ${row.phenocode} ${row.category ?? ""} ${row.interaction} ${row.groupLabel}`,
  );
  const rows = [...byTrait.values()].map((analyses) => {
    const representative = [...analyses].sort((a, b) => (a.pval ?? Infinity) - (b.pval ?? Infinity) || a.stratification.localeCompare(b.stratification))[0];
    return { analyses, representative, terms: [...new Set(analyses.map((row) => row.interaction))].sort() };
  }).filter(({ analyses }) => analyses.some(matches))
    .sort((a, b) => {
      const name = () => (a.representative.label ?? a.representative.phenocode).localeCompare(b.representative.label ?? b.representative.phenocode);
      if (sort.key === "trait") return name();
      if (sort.key === "num_groups") return b.analyses.length - a.analyses.length || name();
      return (a.representative.pval ?? Infinity) - (b.representative.pval ?? Infinity) || name();
    });
  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const page = Math.min(requestedPage, totalPages);
  return <div className="app-container py-8">
    <Breadcrumb items={[{ label: "Home", href: datasetHref(dataset) }, { label: "Interactions" }]} />
    <h1 className="mb-4 font-heading text-2xl font-bold tracking-tight text-foreground">Interaction phenotypes</h1>
    <AnalysisModeNavigation dataset={dataset} active="interaction" className="mb-6" />
    <p className="mb-6 max-w-3xl text-sm leading-6 text-muted-foreground">Browse {dataset.name} phenotypes with source-declared genotype × covariate analyses. Open a phenotype to choose its interaction term and analysis group. Best p is across the supplied analyses for that phenotype.</p>
    <Suspense><ListControls q={query} sortBy={sort.key} page={page} total={rows.length} limit={PAGE_SIZE} sortOptions={SORT_OPTIONS} entityNoun="interaction phenotypes" searchEntityType="trait" searchSuggestions={false} /></Suspense>
    <div role="region" aria-label="Interaction phenotypes scroll region" tabIndex={0} className="relative overflow-x-auto rounded-md border border-border bg-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#584199]">
      <table className="w-full text-sm"><caption className="sr-only">Source-declared interaction phenotypes</caption>
        <thead className="border-b border-border bg-muted text-left text-xs uppercase tracking-wide text-[#4b5563]"><tr>{["Phenotype", "Category", "Interaction term", "Supplied analyses", "Best interaction p"].map((label) => <th key={label} scope="col" className="px-4 py-3 font-heading">{label}</th>)}</tr></thead>
        <tbody>{rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(({ representative: row, analyses, terms }) => <tr key={row.phenocode} className="border-b border-border last:border-b-0 hover:bg-muted/40">
          <td className="px-4 py-3"><Link className="font-medium text-accent-secondary hover:underline first-letter:uppercase" prefetch={false} href={`${datasetHref(dataset, "interactions", row.phenocode)}?${new URLSearchParams({ term: row.interaction, group: row.stratum })}`}>{row.label ?? row.phenocode}</Link><span className="mt-1 block font-mono text-xs text-muted-foreground">{row.phenocode}</span></td>
          <td className="px-4 py-3 text-foreground/70">{row.category ? formatCategoryLabel(row.category) : "—"}</td><td className="px-4 py-3">{terms.map((term) => `Genotype × ${term}`).join(", ")}</td><td className="px-4 py-3 tabular-nums">{analyses.length.toLocaleString("en-US")}</td><td className="px-4 py-3"><PValue pval={row.pval} /></td>
        </tr>)}</tbody>
      </table>
      {rows.length === 0 ? <p className="p-6 text-sm text-muted-foreground">No matching source-declared interaction phenotypes.</p> : null}
    </div>
    <div className="mt-6"><Suspense><Pagination page={page} totalPages={totalPages} /></Suspense></div>
  </div>;
}

export async function renderInteractionPage(dataset: Dataset, trait: string, params: SearchParamRecord) {
  if (!datasetCapabilities(dataset).interactions.phenotypeSummary) {
    return <InteractionsUnsupportedNotice dataset={dataset} />;
  }
  const directory = datasetHref(dataset, "interactions");
  const result = await loadInteractionPage(dataset, trait, params);
  if (result.status === "unsupported") {
    return <InteractionsUnsupportedNotice dataset={dataset} />;
  }
  if (result.status !== "ready") return <>
    <PhenotypeHero label={trait} eyebrow="Interaction phenotype" catalogLabel="Interactions" catalogHref={directory} linkToLoci={false} />
    <AnalysisModeNavigation dataset={dataset} trait={trait} active="interaction" className="app-container pt-6" />
    <div className="app-container space-y-5 py-8"><p role="status">{result.message}</p><Link href={directory} className="text-sm font-semibold text-[#584199] hover:underline">Browse interaction phenotypes</Link></div>
  </>;
  const data = result.data;
  const pathname = datasetHref(dataset, "interactions", trait);
  const terms = [...new Set(data.definitions.map((row) => row.term))];
  const groups = data.definitions.filter((row) => row.term === data.interaction);
  const columns = groups.length === 1 ? "grid-cols-1" : groups.length === 2 ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1 sm:grid-cols-2 min-[1100px]:grid-cols-3";
  return <>
    <PhenotypeHero label={data.label} eyebrow="Interaction phenotype" subtitle={`Genotype × ${data.interaction} · ${data.groupLabel}`} catalogLabel="Interactions" catalogHref={directory} jumpAction={{ href: "#reported-variants", label: "Reported variants" }} />
    <Suspense fallback={<AnalysisModeNavigation dataset={dataset} trait={trait} active="interaction" interactionGroup={data.group} interactionTerm={data.interaction} className="app-container pt-6" />}>
      <ResolvedAnalysisModeNavigation dataset={dataset} trait={trait} active="interaction" group={data.group} interactionTerm={data.interaction} className="app-container pt-6" />
    </Suspense>
    <div className="app-container pt-6 pb-10">
      {data.expectedSourceChanged ? <p role="status" className="mb-5 rounded-[6px] border border-amber-300 bg-amber-50 px-4 py-3 text-sm">The source evidence has changed since this view was shared. Current interaction results are shown.</p> : null}
      {terms.length > 1 ? <nav aria-label="Interaction term" className="mb-4 flex flex-wrap items-center gap-2 text-[13px]"><span className="mr-1 text-xs font-semibold text-muted-foreground">Interaction term</span>{terms.map((term) => {
        // A term switch only keeps a group declared for the destination term.
        const sameGroup = data.definitions.some((row) => row.term === term && row.group === data.group);
        const search = new URLSearchParams({ term, ...(sameGroup ? { group: data.group } : {}) });
        return <Link key={term} href={`${pathname}?${search}`} prefetch={false} aria-current={term === data.interaction ? "page" : undefined} className={cn("inline-flex min-h-11 items-center rounded-[6px] border px-3 py-2 font-semibold sm:min-h-[38px]", term === data.interaction ? "border-[#584199] bg-[#584199]/[.08] text-[#584199]" : "border-[#e2e4e8] bg-white hover:bg-muted", focusRing)}>Genotype × {term}</Link>;
      })}</nav> : null}
      <nav aria-label="Interaction analysis group" className={cn("grid gap-px overflow-hidden rounded-[6px] border border-[#e2e4e8] bg-[#e2e4e8]", columns)}>
        {groups.map((group) => <Link key={group.group} href={`${pathname}?${new URLSearchParams({ term: data.interaction, group: group.group })}`} prefetch={false} scroll={false} aria-current={group.group === data.group ? "page" : undefined} className={cn("min-w-0 px-3.5 py-3 text-foreground hover:no-underline", group.group === data.group ? "bg-[#f9f8fc] shadow-[inset_0_3px_0_#584199]" : "bg-white hover:bg-[#f9f8fc]", focusRing)}>
          <span className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold"><span className="flex items-center gap-2"><span className="size-2.5 rounded-full bg-[#584199]" aria-hidden="true" />{group.groupLabel}</span>{group.group === data.group ? <span className="text-[10px] uppercase tracking-wide text-[#584199]">Viewing</span> : <TilePending />}</span>
          <span className="mt-2 block text-[11px] text-muted-foreground">{group.samples == null ? "Analysis N not supplied" : `Analysis N ${group.samples.toLocaleString("en-US")}`}<span className="mx-2" aria-hidden="true">·</span>Best interaction p {group.bestP == null ? "not supplied" : <PValue pval={group.bestP} className="text-[11px]" />}</span>
        </Link>)}
      </nav>
      <p className="mt-3 mb-6 text-xs leading-5 text-muted-foreground"><span className="font-semibold text-foreground/80">Source test: </span><span className="font-mono">{data.sourceTest ?? "Not supplied"}</span> · Analysis groups can overlap. β describes the interaction coefficient.</p>
      <InteractionExplorer key={data.snapshotId} data={data} />
    </div>
  </>;
}
