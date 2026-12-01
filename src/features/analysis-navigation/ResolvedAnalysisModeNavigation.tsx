import { AnalysisModeNavigation } from "@/components/AnalysisModeNavigation";
import type { Dataset } from "@/lib/datasets";
import { resolveAdditiveModeGroup, resolveInteractionModeSelection } from "./server";

/** Put this optional source lookup under Suspense, with usable bare-counterpart links as its fallback. */
export async function ResolvedAnalysisModeNavigation({ dataset, trait, active, group, interactionTerm, className }: {
  dataset: Dataset; trait: string; active: "additive" | "interaction"; group: string; interactionTerm?: string | null; className?: string;
}) {
  if (active === "additive") {
    const matching = await resolveInteractionModeSelection(dataset, trait, group);
    return <AnalysisModeNavigation dataset={dataset} trait={trait} active={active} additiveGroup={group} interactionGroup={matching?.group} interactionTerm={matching?.term} className={className} />;
  }
  const matching = await resolveAdditiveModeGroup(dataset, trait, group);
  return <AnalysisModeNavigation dataset={dataset} trait={trait} active={active} additiveGroup={matching} interactionGroup={group} interactionTerm={interactionTerm} className={className} />;
}
