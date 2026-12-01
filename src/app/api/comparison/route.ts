import type { NextRequest } from "next/server";
import { handleComparisonRequest } from "@/features/comparison/api";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
export const runtime = "nodejs";
export function GET(request: NextRequest) { return handleComparisonRequest(request, getLocalDataset()); }
