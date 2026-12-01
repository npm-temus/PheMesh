import type { ManhattanModel, ManhattanVariantEvidence, ManhattanWorkspaceData } from "@/features/visualizations-next/phenotype/manhattan/contracts";
import type { FilteredSelection } from "@/lib/plots/source-contracts";
export type { FilteredSelection, FilteredManhattanSourceDto } from "@/lib/plots/source-contracts";

export type FilteredWorkspaceData = {
  model: ManhattanModel;
  filter: FilteredSelection;
  selectedEvidence: ManhattanVariantEvidence | null;
  focusStatus:
    | ManhattanWorkspaceData["focusStatus"]
    | { status: "ineligible"; requestedVariantId: string };
};
