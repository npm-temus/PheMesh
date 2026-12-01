import Link from "@/components/DatasetLink";
import { datasetHref, type Dataset } from "@/lib/datasets";
import { datasetCapabilities } from "@/lib/dataset-capabilities";
import { isAncestrySlug } from "@/lib/ancestry";
import { cn, focusRing } from "@/lib/utils";

export type AnalysisModeNavigationProps = {
  dataset: Dataset;
  active: "additive" | "interaction";
  /** Omit for the two phenotype catalogs. Group hints must be source-validated by the caller. */
  trait?: string;
  additiveGroup?: string | null;
  interactionGroup?: string | null;
  interactionTerm?: string | null;
  className?: string;
};

/** One analysis-mode switch shared by the trait pages and their catalogs. */
export function AnalysisModeNavigation({ dataset, active, trait, additiveGroup, interactionGroup, interactionTerm, className }: AnalysisModeNavigationProps) {
  if (!datasetCapabilities(dataset).interactions.phenotypeSummary) return null;
  const additiveParams = new URLSearchParams(), interactionParams = new URLSearchParams();
  if (trait && additiveGroup && isAncestrySlug(additiveGroup)) additiveParams.set("ancestry", additiveGroup);
  if (trait && interactionGroup && isAncestrySlug(interactionGroup)) interactionParams.set("group", interactionGroup);
  if (trait && interactionTerm && /^[a-z0-9_-]{1,64}$/i.test(interactionTerm)) interactionParams.set("term", interactionTerm);
  const href = (mode: "additive" | "interaction") => {
    const path = trait
      ? datasetHref(dataset, mode === "additive" ? "pheno" : "interactions", trait)
      : datasetHref(dataset, mode === "additive" ? "phenotypes" : "interactions");
    const params = mode === "additive" ? additiveParams : interactionParams;
    return params.size ? `${path}?${params}` : path;
  };
  return (
    <nav aria-label={trait ? "Phenotype analysis mode" : "Phenotype catalog mode"} className={cn("flex flex-wrap items-center gap-x-3 gap-y-2", className)}>
      <span className="text-xs font-semibold text-muted-foreground">Analysis</span>
      <div className="inline-flex flex-wrap gap-1 rounded-[6px] border border-[#e2e4e8] bg-white p-0.5">
        {(["additive", "interaction"] as const).map((mode) => (
          <Link
            key={mode}
            href={href(mode)}
            prefetch={false}
            aria-current={active === mode ? "page" : undefined}
            className={cn(
              "inline-flex min-h-11 items-center rounded-[4px] px-3.5 text-[13px] font-semibold focus-visible:relative focus-visible:z-10 sm:min-h-[36px]",
              active === mode ? "bg-[#584199]/[.08] text-[#584199]" : "text-foreground/70 hover:bg-muted hover:text-[#584199] hover:no-underline",
              focusRing,
            )}
          >
            {mode === "additive" ? "Additive associations" : "Interactions"}
          </Link>
        ))}
      </div>
    </nav>
  );
}
