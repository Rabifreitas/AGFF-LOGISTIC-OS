import { NextResponse } from "next/server";
import { appUrl } from "@/lib/env";
import { openApiDocument } from "@/modules/api/openapi";

export function GET() {
  return NextResponse.json(openApiDocument(appUrl()));
}
