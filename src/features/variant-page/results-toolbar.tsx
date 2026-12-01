import { SearchIcon } from "lucide-react";
import { control, linkButton } from "@/features/variant-page/controls";
import type { FamilyView } from "@/features/variant-page/family";
import { formatCount } from "@/features/variant-page/format";
import { describeFilters, isSortKey, type SortKey, type TableFilter } from "@/features/variant-page/table-model";
import { cn, focusRing, formatCategoryLabel } from "@/lib/utils";
import { useDataset } from "@/components/DatasetProvider";

/**
 * Below this many phenotypes the whole table is one screen, so narrowing it to the significant ones or one category,
 * or sorting it, is noise. The search box is not held to this: finding a phenotype by name is worth having at any size.
 */
export const TOOLBAR_MIN_PHENOTYPES = 13;

type SortOption = Readonly<{ value: SortKey; label: string }>;

/** Strongest anywhere, then each ancestry that has results, then effect and name. */
export function sortOptions(view: FamilyView, analysisGroups = false): readonly SortOption[] {
  if (view.ancestries.length === 1) {
    return [
      { value: "p", label: "Strongest p-value" },
      { value: "effect", label: "Largest effect" },
      { value: "name", label: "Name A-Z" },
    ];
  }
  return [
    { value: "p", label: analysisGroups ? "Strongest in any analysis group" : "Strongest in any ancestry" },
    ...view.ancestries.filter((_ancestry, slot) => view.panelOf[slot] >= 0).map((ancestry): SortOption => ({
      value: `anc:${ancestry.id}`,
      label: `p-value in ${ancestry.label}`,
    })),
    { value: "effect", label: "Largest effect" },
    { value: "name", label: "Name A-Z" },
  ];
}

/*
 * Selects take their arrow and right padding from the global `select` rule in globals.css
 * (unlayered, so a `pr-*` utility cannot override it): no icon and no padding here.
 */

/** The controls above the table: search always, then "Significant only", category and sort once the table is long enough to need them. */
export function ResultsToolbar({
  view,
  filter,
  onFilterChange,
}: {
  view: FamilyView;
  filter: TableFilter;
  onFilterChange: (patch: Partial<TableFilter>) => void;
}) {
  const showFilters = view.n >= TOOLBAR_MIN_PHENOTYPES;
  const analysisGroups = useDataset().publicApi === "pheweb2";
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-[#e2e4e8] px-5 py-3">
      <div className="relative min-w-0 flex-[1_1_220px]">
        <SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <input
          type="search"
          aria-label="Search phenotypes"
          placeholder="Filter phenotypes…"
          value={filter.query}
          onChange={(event) => onFilterChange({ query: event.target.value })}
          className="min-h-11 w-full rounded-[6px] border border-[#e2e4e8] bg-white pl-9 pr-3 text-sm placeholder:text-muted-foreground focus-visible:border-[#584199] focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-[#584199]/30 sm:min-h-[38px]"
        />
      </div>
      {showFilters ? (
        <>
          <button
            type="button"
            aria-pressed={filter.significantOnly}
            onClick={() => onFilterChange({ significantOnly: !filter.significantOnly })}
            className={cn(
              control,
              "inline-flex items-center gap-2 whitespace-nowrap px-3",
              filter.significantOnly && "border-[#584199] bg-[#584199]/[.035]",
              focusRing,
            )}
          >
            <span aria-hidden="true" className={cn("relative h-4 w-7 flex-none rounded-md", filter.significantOnly ? "bg-[#584199]" : "bg-[#c3c8d2]")}>
              <span className={cn("absolute top-0.5 size-3 rounded-sm bg-white transition-[left] duration-150 motion-reduce:transition-none", filter.significantOnly ? "left-3.5" : "left-0.5")} />
            </span>
            Significant only
            <span className="font-mono text-xs font-medium text-muted-foreground">{formatCount(view.sigByX.length)}</span>
          </button>
          {view.categories.length > 1 ? (
            <span className="relative inline-block">
              <select
                aria-label="Category"
                value={filter.category}
                onChange={(event) => onFilterChange({ category: event.target.value })}
                className={cn(control, "max-w-[220px] pl-3 text-foreground", focusRing)}
              >
                <option value="">All categories</option>
                {view.categories.map((category) => (
                  <option key={category.name} value={category.name}>{`${formatCategoryLabel(category.name)} (${formatCount(view.inCategory[category.index])})`}</option>
                ))}
              </select>
            </span>
          ) : null}
          <label className="inline-flex items-center gap-2 text-[13px] text-[#4b5563]">
            Sort
            <span className="relative inline-block">
              <select
                aria-label="Sort results"
                value={filter.sort}
                onChange={(event) => { if (isSortKey(event.target.value, view)) onFilterChange({ sort: event.target.value }); }}
                className={cn(control, "pl-3 text-foreground", focusRing)}
              >
                {sortOptions(view, analysisGroups).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </span>
          </label>
        </>
      ) : null}
    </div>
  );
}

/** "Filtered by …" with the way out. Renders nothing while no filter is active. */
export function FilterLine({ filter, onClear }: { filter: TableFilter; onClear: () => void }) {
  const line = describeFilters(filter);
  if (line === null) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-5 pb-3 text-xs leading-normal text-[#4b5563]">
      <span>{line}</span>
      <button type="button" onClick={onClear} className={cn("min-h-11 px-1 sm:min-h-[30px]", linkButton, focusRing)}>
        Clear all filters
      </button>
    </div>
  );
}
