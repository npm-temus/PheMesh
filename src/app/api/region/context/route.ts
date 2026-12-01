import { handleRegionContextRequest } from "@/server/handlers/region-context";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import type { NextRequest } from "next/server";

export async function GET(request: NextRequest) {
  return handleRegionContextRequest(request, getLocalDataset());
}
