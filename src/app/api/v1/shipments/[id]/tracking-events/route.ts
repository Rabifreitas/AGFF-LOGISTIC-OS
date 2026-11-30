import { apiTrackingEventSchema, trackingEventDto } from "@/modules/api/dto";
import { apiError, json, withApiClient, withIdempotency } from "@/modules/api/http";
import { assertPermission } from "@/modules/iam/rbac";
import { listShipmentTrackingEvents, recordTrackingEvent } from "@/modules/trk/services/tracking.service";

export const dynamic = "force-dynamic";

export const GET = withApiClient(async (_req, ctx, params) => {
  const events = await listShipmentTrackingEvents(ctx, params.id);
  return json({ data: events.map(trackingEventDto) });
});

export const POST = withApiClient(async (req, ctx, params) => {
  // Antes da idempotência: uma resposta guardada não é devolvida a uma chave que perdeu o âmbito.
  assertPermission(ctx, "trk.events.create");
  const raw = await req.text();
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return apiError(400, "invalid_json", "Body must be JSON.");
  }
  const input = apiTrackingEventSchema.parse(body);
  return withIdempotency(ctx, req, raw, async () => {
    const { event, status } = await recordTrackingEvent(ctx, params.id, input);
    return { status: 201, body: { data: { ...trackingEventDto(event), shipmentStatus: status } } };
  });
});
