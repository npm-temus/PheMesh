import type { NextRequest } from "next/server";
import { handlePheweb2ApiRequest } from "@/server/handlers/pheweb2-api";

export const runtime = "nodejs";

export async function GET(request: NextRequest) { return handlePheweb2ApiRequest(request); }
export async function HEAD(request: NextRequest) { return handlePheweb2ApiRequest(request); }
export async function POST(request: NextRequest) { return handlePheweb2ApiRequest(request); }
export async function OPTIONS(request: NextRequest) { return handlePheweb2ApiRequest(request); }
export async function PUT(request: NextRequest) { return handlePheweb2ApiRequest(request); }
export async function PATCH(request: NextRequest) { return handlePheweb2ApiRequest(request); }
export async function DELETE(request: NextRequest) { return handlePheweb2ApiRequest(request); }
