import type { CapabilityCode } from "@/features/visualizations-next/contracts";

export type CapabilityCopy = Readonly<{ title: string; description: string; nextAction: string }>;

function unreachable(code: never): never {
  throw new TypeError(`Unknown capability code: ${String(code)}`);
}

/** Stable, user-facing explanations for every typed capability outcome. */
export function getCapabilityCopy(code: CapabilityCode): CapabilityCopy {
  switch (code) {
    case "no_valid_release":
      return {
        title: "No valid release",
        description: "No validated data release is active, so this visualization is unavailable.",
        nextAction: "Choose a validated release or contact the data steward.",
      };
    case "source_not_supplied":
      return {
        title: "Source not supplied",
        description: "The source required for this visualization was not supplied.",
        nextAction: "Ask the data steward to supply and validate the required source.",
      };
    case "suppressed_by_policy":
      return {
        title: "Result suppressed",
        description: "This result is unavailable under the active disclosure policy.",
        nextAction: "Choose an unsuppressed result or review the disclosure policy with the data steward.",
      };
    case "trait_not_in_source":
      return {
        title: "Trait unavailable",
        description: "The requested trait is not present in the validated source.",
        nextAction: "Choose a trait available in the active release.",
      };
    case "series_missing":
      return {
        title: "Series unavailable",
        description: "The requested analysis series is not present in this release.",
        nextAction: "Choose an ancestry and analysis series present in the active release.",
      };
    case "variant_not_found":
      return {
        title: "Variant not found",
        description: "The requested variant is not present in the validated source.",
        nextAction: "Check the exact variant identity or choose a variant present in the active release.",
      };
    case "release_object_missing":
      return {
        title: "Release object missing",
        description:
          "A required object is missing from the active release. Try again or contact the data steward.",
        nextAction: "Retry once; if the object is still missing, contact the data steward.",
      };
    case "no_result_supplied":
      return {
        title: "No result supplied",
        description: "The source did not supply a result for this selection.",
        nextAction: "Choose a selection for which the source supplied a result.",
      };
    case "no_matching_variants":
      return {
        title: "No matching variants",
        description: "No variants match the committed filters.",
        nextAction: "Broaden or reset the committed filters.",
      };
    case "query_busy":
      return { title: "Plot computation is busy", description: "The server is computing other plots.", nextAction: "Try again shortly." };
    case "query_timeout":
      return {
        title: "Query timed out",
        description: "The bounded visualization query did not finish in time. Try again.",
        nextAction: "Retry the query or narrow the requested range.",
      };
    case "reference_panel_unmatched":
      return {
        title: "Reference panel mismatch",
        description: "The supplied reference panel does not match this result's provenance.",
        nextAction: "Choose a panel that matches the release, genome build, and ancestry.",
      };
    case "result_limit_exceeded":
      return {
        title: "Result limit exceeded",
        description: "This result exceeds the validated bounded-result limit.",
        nextAction: "Contact the data steward to provide a validated bounded projection.",
      };
    case "source_invalid":
      return {
        title: "Source data invalid",
        description: "The validated source contains an invalid value, so no result is shown.",
        nextAction: "Contact the data steward to validate and repair the source values.",
      };
    case "unknown_failure":
      return {
        title: "Unexpected source failure",
        description: "The source query failed unexpectedly. No scientific absence is inferred.",
        nextAction: "Retry once; if the failure continues, contact the data steward.",
      };
    default:
      return unreachable(code);
  }
}
