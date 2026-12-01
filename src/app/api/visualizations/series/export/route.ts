import type { NextRequest } from "next/server";
import { handleFullSeriesExport } from "@/server/handlers/full-series-export";

export const runtime = "nodejs";
export const GET = (request: NextRequest) => handleFullSeriesExport(request);
