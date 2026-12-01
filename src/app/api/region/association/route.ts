import { handleAssociationRequest } from "@/server/handlers/region-association";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import type { NextRequest } from "next/server";

export async function GET(request: NextRequest) {
  return handleAssociationRequest(request, getLocalDataset());
}
