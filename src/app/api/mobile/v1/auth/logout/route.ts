import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { mobileLogout } from "@/modules/mobile/mobile-auth.service";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  await mobileLogout(req.headers.get("authorization"));
  return new NextResponse(null, { status: 204 });
}
