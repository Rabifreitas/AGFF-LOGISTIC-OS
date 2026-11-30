import { shipmentSummary } from "@/modules/api/dto";
import { json, withApiClient } from "@/modules/api/http";
import { getShipment } from "@/modules/shp/services/shipment.service";

export const dynamic = "force-dynamic";

export const GET = withApiClient(async (_req, ctx, params) => {
  const s = await getShipment(ctx, params.id);
  return json({
    data: {
      ...shipmentSummary(s),
      stops: s.stops.map((st) => ({
        sequence: st.sequence,
        type: st.type,
        name: st.name,
        address: st.address,
        city: st.city,
        country: st.country,
        plannedAt: st.plannedAt?.toISOString() ?? null,
        arrivedAt: st.arrivedAt?.toISOString() ?? null,
        departedAt: st.departedAt?.toISOString() ?? null,
      })),
    },
  });
});
