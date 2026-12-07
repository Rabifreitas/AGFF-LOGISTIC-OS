import { NextResponse } from "next/server";
import { cronGuard } from "@/lib/cron-auth";
import { sweepDueAuctions } from "@/modules/mkt/services/auction.service";
import { sweepFreight } from "@/modules/odf/services/freight.service";
import { sweepOfflineDevices } from "@/modules/tel/services/telemetry.service";

export const dynamic = "force-dynamic";

/** Vercel Cron (GET): fecha leilões vencidos, avança o dispatch do frete imediato e detecta dispositivos sem sinal. */
export async function GET(req: Request) {
  const denied = cronGuard(req);
  if (denied) return denied;
  const [auctions, freight, telemetry] = await Promise.all([sweepDueAuctions(), sweepFreight(), sweepOfflineDevices()]);
  return NextResponse.json({ auctions, freight, telemetry });
}

export const POST = GET;
