import { ShipmentStatus } from "@prisma/client";
import { shipmentSummary } from "@/modules/api/dto";
import { apiError, json, withApiClient } from "@/modules/api/http";
import { listShipments } from "@/modules/shp/services/shipment.service";

export const dynamic = "force-dynamic";
const STATUSES = Object.values(ShipmentStatus) as string[];

export const GET = withApiClient(async (req, ctx) => {
  const status = req.nextUrl.searchParams.get("status") ?? undefined;
  if (status && !STATUSES.includes(status)) return apiError(422, "validation", "Unknown status.");
  const q = req.nextUrl.searchParams.get("q")?.slice(0, 100) || undefined;
  const rows = await listShipments(ctx, { status: status as ShipmentStatus | undefined, q });
  return json({ data: rows.map(shipmentSummary) });
});
