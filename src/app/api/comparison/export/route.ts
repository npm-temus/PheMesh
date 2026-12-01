import type { NextRequest } from "next/server";
import { handleComparisonExport } from "@/features/comparison/api";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
export const runtime = "nodejs";
export function GET(request: NextRequest) { return handleComparisonExport(request, getLocalDataset()); }
