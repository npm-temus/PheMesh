import { handleRegionLdRequest } from "@/server/handlers/region-ld";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import type { NextRequest } from "next/server";

export async function GET(request: NextRequest) {
  return handleRegionLdRequest(request, getLocalDataset());
}
