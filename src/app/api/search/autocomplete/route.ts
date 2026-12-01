import { handleAutocompleteRequest } from "@/server/handlers/search-autocomplete";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import type { NextRequest } from "next/server";

export async function GET(request: NextRequest) {
  return handleAutocompleteRequest(request, getLocalDataset());
}
