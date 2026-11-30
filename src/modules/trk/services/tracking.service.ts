import { InvalidStateError, NotFoundError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit.service";
import { emitEvent, eventSource } from "@/modules/events/outbox";
import { assertPermission, type ActorContext } from "@/modules/iam/rbac";
import { applyShipmentTransition, assertNotOnFreightTrip } from "@/modules/shp/services/shipment.service";
import { canTransitionShipment } from "@/modules/shp/shipment-status";
import { tenantDb } from "@/modules/tenancy/tenant-db";
import type { TrackingEventInput } from "../schemas";
import { planTrackingEvent } from "../tracking-codes";

export async function listTrackingEvents(ctx: ActorContext, shipmentId?: string) {
  assertPermission(ctx, "trk.events.read");
  return tenantDb(ctx.organizationId).trackingEvent.findMany({
    where: shipmentId ? { shipmentId } : {},
    include: { shipment: { select: { id: true, reference: true, status: true } } },
    orderBy: { occurredAt: "desc" },
    take: 200,
  });
}

/** Histórico de uma expedição (só exige `trk.events.read`); 404 se não existir nesta organização. */
export async function listShipmentTrackingEvents(ctx: ActorContext, shipmentId: string) {
  assertPermission(ctx, "trk.events.read");
  const shipment = await tenantDb(ctx.organizationId).shipment.findUnique({
    where: { id: shipmentId },
    select: { id: true },
  });
  if (!shipment) throw new NotFoundError();
  return listTrackingEvents(ctx, shipmentId);
}

/**
 * Regista um evento (imutável) e, quando o código o implica, avança o estado da expedição
 * pela máquina de estados — nunca permite saltos inválidos.
 */
export async function recordTrackingEvent(ctx: ActorContext, shipmentId: string, input: TrackingEventInput) {
  assertPermission(ctx, "trk.events.create");
  if (input.occurredAt.getTime() > Date.now() + 5 * 60_000) throw new InvalidStateError("trk.futureEvent");
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    const shipment = await tx.shipment.findUnique({ where: { id: shipmentId } });
    if (!shipment) throw new NotFoundError();
    const plan = planTrackingEvent(shipment.status, input.code, (t) => canTransitionShipment(shipment.status, t));
    if ("error" in plan) throw new InvalidStateError(plan.error);
    const event = await tx.trackingEvent.create({
      data: {
        ...input,
        shipmentId,
        source: ctx.apiClientId ? "API" : "MANUAL",
        reportedById: ctx.userId,
        organizationId: ctx.organizationId,
      },
    });
    await recordAudit(tx, ctx, {
      action: "tracking.event.recorded",
      entityType: "TrackingEvent",
      entityId: event.id,
      after: event,
    });
    if (plan.transition) await assertNotOnFreightTrip(tx, shipmentId);
    const status = plan.transition
      ? await applyShipmentTransition(tx, ctx, shipmentId, plan.transition)
      : shipment.status;
    // Eventos no fim da transacção (depois dos bloqueios de linha), para uma ordem de bloqueios consistente.
    await emitEvent(tx, {
      organizationId: ctx.organizationId,
      type: "tracking.event_recorded",
      occurredAt: event.occurredAt,
      source: eventSource(ctx),
      resource: { type: "Shipment", id: shipmentId },
      actorUserId: ctx.userId,
      data: {
        trackingEventId: event.id,
        code: event.code,
        description: event.description,
        latitude: event.latitude?.toString() ?? null,
        longitude: event.longitude?.toString() ?? null,
        source: event.source,
      },
    });
    return { event, status };
  });
}
