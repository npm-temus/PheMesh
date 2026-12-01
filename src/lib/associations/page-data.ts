import "server-only";
import { unstable_rethrow } from "next/navigation";
import { PublicSourceError } from "@/lib/pheweb/public-http";
import { InvalidPublicData } from "@/lib/pheweb/public-model";

export type AssociationPageSurface = "variant" | "phenotype" | "top-hits" | "gene";

export type AssociationPageData<T> =
  | { state: "ready"; data: T }
  | {
      state: "unavailable";
      code: "association_data_unavailable";
      surface: AssociationPageSurface;
    };

/**
 * Route-level capability boundary. Reader, immutable-release, object, and
 * query failures deliberately collapse to one stable public code; successful
 * empty data remains a normal ready value for the page to interpret.
 *
 * The collapse is deliberate but the silence was not: one public code for every
 * cause means the server log is the only place the actual fault survives, so it
 * is written here — tagged with `surface`, since that is what tells an operator
 * which route produced it once the page has said nothing but "unavailable".
 */
export async function loadAssociationPageData<T>(
  surface: AssociationPageSurface,
  load: () => Promise<T>,
): Promise<AssociationPageData<T>> {
  try {
    return { state: "ready", data: await load() };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof PublicSourceError || error instanceof InvalidPublicData) {
      throw error;
    }
    console.error(`[page-data:${surface}]`, error);
    return { state: "unavailable", code: "association_data_unavailable", surface };
  }
}
