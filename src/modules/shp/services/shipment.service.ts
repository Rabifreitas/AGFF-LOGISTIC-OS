import { reverseShipmentEntries } from "@/modules/fin/services/ledger.service";
import type { Prisma, ShipmentStatus } from "@prisma/client";
import { InvalidStateError, NotFoundError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit.service";
import { emitEvent, eventSource } from "@/modules/events/outbox";
import { assertPermission, type ActorContext } from "@/modules/iam/rbac";
import { ACTIVE_TRIP_STATUSES } from "@/modules/odf/rules";
import {
  canBeBookedAsCarrier,
  hasValidVerification,
  isCarrierType,
  partnerOperatesMode,
} from "@/modules/mkt/partner-status";
import { tenantDb } from "@/modules/tenancy/tenant-db";
import type { ItemInput, LegInput, ShipmentInput, StopInput } from "../schemas";
import {
  formatShipmentReference,
  isShipmentEditable,
  nextShipmentStatus,
  REASON_REQUIRED_TRANSITIONS,
  shipmentTransitionBlocker,
  type ShipmentTransition,
} from "../shipment-status";

type Tx = Parameters<Parameters<ReturnType<typeof tenantDb>["$transaction"]>[0]>[0];

/** Garante que parceiros e centro de custo referenciados pertencem ao tenant actual. */
async function assertRelationsInTenant(
  tx: Tx,
  input: Pick<ShipmentInput, "customerPartnerId" | "carrierPartnerId" | "costCenterId">,
) {
  if (input.customerPartnerId) {
    const p = await tx.partner.findUnique({ where: { id: input.customerPartnerId } });
    if (!p) throw new NotFoundError("shp.customerNotFound");
    if (p.type !== "CUSTOMER") throw new InvalidStateError("shp.customerType");
  }
  if (input.carrierPartnerId) {
    const p = await tx.partner.findUnique({ where: { id: input.carrierPartnerId } });
    if (!p) throw new NotFoundError("shp.carrierNotFound");
    if (!isCarrierType(p.type)) throw new InvalidStateError("shp.carrierType");
  }
  if (input.costCenterId) {
    const cc = await tx.costCenter.findUnique({ where: { id: input.costCenterId } });
    if (!cc || !cc.active) throw new NotFoundError("shp.costCenterNotFound");
  }
}

function assertDates(input: Pick<ShipmentInput, "plannedPickupAt" | "plannedDeliveryAt">) {
  if (input.plannedPickupAt && input.plannedDeliveryAt && input.plannedDeliveryAt < input.plannedPickupAt) {
    throw new InvalidStateError("shp.deliveryBeforePickup");
  }
}

export async function nextReference(tx: Tx, organizationId: string, now = new Date()) {
  const year = now.getUTCFullYear();
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`shipment-ref:${organizationId}:${year}`}))`;
  const last = await tx.shipment.findFirst({
    where: { reference: { startsWith: `SHP-${year}-` } },
    orderBy: { reference: "desc" },
    select: { reference: true },
  });
  const seq = last ? Number(last.reference.split("-")[2]) + 1 : 1;
  return formatShipmentReference(year, seq);
}

/** Serializa mutações concorrentes da mesma expedição (rota, pernas, modo, transições). */
async function lockShipment(tx: Tx, shipmentId: string) {
  const found = await tx.shipment.findUnique({ where: { id: shipmentId }, select: { id: true } });
  if (!found) throw new NotFoundError();
  await tx.$executeRaw`SELECT 1 FROM "shipments" WHERE "id" = ${shipmentId} FOR NO KEY UPDATE`;
}

async function loadEditable(tx: Tx, shipmentId: string) {
  await lockShipment(tx, shipmentId);
  const s = await tx.shipment.findUnique({ where: { id: shipmentId } });
  if (!s) throw new NotFoundError();
  if (!isShipmentEditable(s.status)) throw new InvalidStateError("shp.notEditable");
  // As propostas foram feitas sobre o snapshot publicado: editar exige cancelar o leilão.
  // Bloquear os leilões abertos espera por qualquer placeBid em curso (mesmo lock).
  await tx.$executeRaw`SELECT 1 FROM "auctions" WHERE "shipment_id" = ${shipmentId} AND "status" = 'OPEN'::"AuctionStatus" FOR NO KEY UPDATE`;
  const auctions = await tx.auction.count({
    where: {
      shipmentId,
      OR: [
        { status: "CLOSED" },
        { status: "OPEN", closesAt: { gt: new Date() } },
        // Vencido mas com propostas: fecha como CLOSED na próxima passagem.
        { status: "OPEN", bids: { some: { status: "SUBMITTED" } } },
      ],
    },
  });
  if (auctions > 0) throw new InvalidStateError("shp.lockedByAuction");
  return s;
}

export async function listShipments(ctx: ActorContext, filter: { status?: ShipmentStatus; q?: string } = {}) {
  assertPermission(ctx, "tms.shipments.read");
  const where: Prisma.ShipmentWhereInput = {};
  if (filter.status) where.status = filter.status;
  if (filter.q) where.reference = { contains: filter.q, mode: "insensitive" };
  return tenantDb(ctx.organizationId).shipment.findMany({
    where,
    include: {
      carrierPartner: { select: { id: true, name: true } },
      customerPartner: { select: { id: true, name: true } },
      stops: { orderBy: { sequence: "asc" }, select: { type: true, city: true, country: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
}

export async function getShipment(ctx: ActorContext, id: string) {
  assertPermission(ctx, "tms.shipments.read");
  const s = await tenantDb(ctx.organizationId).shipment.findUnique({
    where: { id },
    include: {
      carrierPartner: true,
      customerPartner: true,
      costCenter: true,
      stops: { orderBy: { sequence: "asc" } },
      legs: { orderBy: { sequence: "asc" }, include: { carrierPartner: { select: { id: true, name: true } } } },
      items: { orderBy: { id: "asc" } },
      trackingEvents: { orderBy: { occurredAt: "desc" } },
      incidents: { orderBy: { createdAt: "desc" } },
      proofs: {
        orderBy: { receivedAt: "desc" },
        include: { photoVersion: { select: { version: true, fileName: true, checksumSha256: true } } },
      },
      operation: { select: { id: true, reference: true, title: true } },
    },
  });
  if (!s) throw new NotFoundError();
  return s;
}

export async function createShipment(ctx: ActorContext, input: ShipmentInput) {
  assertPermission(ctx, "tms.shipments.manage");
  assertDates(input);
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    await assertRelationsInTenant(tx, input);
    const reference = await nextReference(tx, ctx.organizationId);
    const created = await tx.shipment.create({
      data: { ...input, reference, createdById: ctx.userId, organizationId: ctx.organizationId },
    });
    await recordAudit(tx, ctx, {
      action: "shipment.created",
      entityType: "Shipment",
      entityId: created.id,
      after: created,
    });
    await emitEvent(tx, {
      organizationId: ctx.organizationId,
      type: "shipment.created",
      source: eventSource(ctx),
      resource: { type: "Shipment", id: created.id },
      actorUserId: ctx.userId,
      data: { reference: created.reference, status: created.status, mode: created.mode },
    });
    return created;
  });
}

export async function updateShipment(ctx: ActorContext, id: string, input: ShipmentInput) {
  assertPermission(ctx, "tms.shipments.manage");
  assertDates(input);
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    const before = await loadEditable(tx, id);
    await assertRelationsInTenant(tx, input);
    if (input.mode !== "MULTIMODAL") {
      const mismatch = await tx.shipmentLeg.count({ where: { shipmentId: id, mode: { not: input.mode } } });
      if (mismatch > 0) throw new InvalidStateError("shp.legModeMismatch");
    }
    const after = await tx.shipment.update({ where: { id }, data: input });
    await recordAudit(tx, ctx, { action: "shipment.updated", entityType: "Shipment", entityId: id, before, after });
    return after;
  });
}

/** Uma expedição de frete imediato em curso só avança pela app do motorista (ou cancelando o frete). */
export async function assertNotOnFreightTrip(tx: Tx, shipmentId: string) {
  const active = await tx.freightRequest.count({
    where: { shipmentId, status: { in: [...ACTIVE_TRIP_STATUSES] } },
  });
  if (active > 0) throw new InvalidStateError("odf.errors.shipmentOnTrip");
}

/** Aplica uma transição dentro de uma transacção existente (usado também pelo tracking). */
export async function applyShipmentTransition(
  tx: Tx,
  ctx: ActorContext,
  id: string,
  transition: ShipmentTransition,
  reason?: string | null,
) {
  await lockShipment(tx, id);
  const before = await tx.shipment.findUnique({
    where: { id },
    include: {
      stops: { orderBy: { sequence: "asc" }, select: { type: true } },
      items: { select: { id: true } },
      carrierPartner: { include: { verifications: { where: { status: "APPROVED" } } } },
      legs: {
        orderBy: { sequence: "asc" },
        include: { carrierPartner: { include: { verifications: { where: { status: "APPROVED" } } } } },
      },
    },
  });
  if (!before) throw new NotFoundError();
  const to = nextShipmentStatus(before.status, transition, before.resumeStatus);
  if (!to) throw new InvalidStateError("shp.invalidTransition");
  const why = reason?.trim() || null;
  if (REASON_REQUIRED_TRANSITIONS.includes(transition) && !why) throw new InvalidStateError("shp.reasonRequired");
  const blocker = shipmentTransitionBlocker(transition, before);
  if (blocker) throw new InvalidStateError(blocker);
  if (
    transition === "book" &&
    before.carrierPartner &&
    (!canBeBookedAsCarrier(before.carrierPartner) || !hasValidVerification(before.carrierPartner.verifications))
  ) {
    throw new InvalidStateError("shp.carrierNotVerified");
  }
  if (transition === "book") {
    if (before.carrierPartner && !partnerOperatesMode(before.carrierPartner, before.mode)) {
      throw new InvalidStateError("shp.carrierModeMismatch");
    }
    for (const leg of before.legs) {
      if (!leg.carrierPartner) continue;
      if (!canBeBookedAsCarrier(leg.carrierPartner) || !hasValidVerification(leg.carrierPartner.verifications)) {
        throw new InvalidStateError("shp.legCarrierNotVerified");
      }
      if (!partnerOperatesMode(leg.carrierPartner, leg.mode)) throw new InvalidStateError("shp.legCarrierModeMismatch");
    }
  }
  // Guarda optimista: falha se outro pedido mudou o estado entretanto.
  const interrupting = to === "ON_HOLD" || to === "EXCEPTION";
  const { count } = await tx.shipment.updateMany({
    where: { id, status: before.status },
    data: { status: to, resumeStatus: interrupting ? before.status : null },
  });
  if (count !== 1) throw new InvalidStateError("shp.concurrentChange");
  // Uma expedição cancelada não gera receita: as comissões já lançadas são estornadas.
  if (to === "CANCELLED") await reverseShipmentEntries(tx, ctx, id, why ?? "shp.cancelled");
  await recordAudit(tx, ctx, {
    action: `shipment.${transition}`,
    entityType: "Shipment",
    entityId: id,
    before: { status: before.status },
    after: { status: to, ...(why ? { reason: why } : {}) },
  });
  await emitEvent(tx, {
    organizationId: before.organizationId,
    type: "shipment.status_changed",
    source: eventSource(ctx),
    resource: { type: "Shipment", id },
    actorUserId: ctx.userId,
    data: { reference: before.reference, transition, from: before.status, to, reason: why },
  });
  return to;
}

export async function transitionShipment(
  ctx: ActorContext,
  id: string,
  transition: ShipmentTransition,
  reason?: string | null,
) {
  assertPermission(ctx, "tms.shipments.manage");
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    await assertNotOnFreightTrip(tx, id);
    return applyShipmentTransition(tx, ctx, id, transition, reason);
  });
}

export async function addStop(ctx: ActorContext, shipmentId: string, input: StopInput) {
  assertPermission(ctx, "tms.shipments.manage");
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    await loadEditable(tx, shipmentId);
    const last = await tx.shipmentStop.findFirst({ where: { shipmentId }, orderBy: { sequence: "desc" } });
    const created = await tx.shipmentStop.create({
      data: { ...input, shipmentId, sequence: (last?.sequence ?? 0) + 1, organizationId: ctx.organizationId },
    });
    await recordAudit(tx, ctx, {
      action: "shipment.stop.added",
      entityType: "ShipmentStop",
      entityId: created.id,
      after: created,
    });
    return created;
  });
}

export async function moveStop(ctx: ActorContext, stopId: string, direction: "up" | "down") {
  assertPermission(ctx, "tms.shipments.manage");
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    const stop = await tx.shipmentStop.findUnique({ where: { id: stopId } });
    if (!stop) throw new NotFoundError();
    await loadEditable(tx, stop.shipmentId);
    const neighbour = await tx.shipmentStop.findFirst({
      where: {
        shipmentId: stop.shipmentId,
        sequence: direction === "up" ? { lt: stop.sequence } : { gt: stop.sequence },
      },
      orderBy: { sequence: direction === "up" ? "desc" : "asc" },
    });
    if (!neighbour) return stop;
    await tx.shipmentStop.update({ where: { id: stop.id }, data: { sequence: -1 } });
    await tx.shipmentStop.update({ where: { id: neighbour.id }, data: { sequence: stop.sequence } });
    const after = await tx.shipmentStop.update({ where: { id: stop.id }, data: { sequence: neighbour.sequence } });
    await recordAudit(tx, ctx, {
      action: "shipment.stop.moved",
      entityType: "ShipmentStop",
      entityId: stop.id,
      before: { sequence: stop.sequence },
      after: { sequence: after.sequence },
    });
    return after;
  });
}

export async function removeStop(ctx: ActorContext, stopId: string) {
  assertPermission(ctx, "tms.shipments.manage");
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    const stop = await tx.shipmentStop.findUnique({ where: { id: stopId } });
    if (!stop) throw new NotFoundError();
    await loadEditable(tx, stop.shipmentId);
    await tx.shipmentStop.delete({ where: { id: stopId } });
    await recordAudit(tx, ctx, {
      action: "shipment.stop.removed",
      entityType: "ShipmentStop",
      entityId: stopId,
      before: stop,
    });
  });
}

export async function addItem(ctx: ActorContext, shipmentId: string, input: ItemInput) {
  assertPermission(ctx, "tms.shipments.manage");
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    await loadEditable(tx, shipmentId);
    const created = await tx.shipmentItem.create({
      data: { ...input, shipmentId, organizationId: ctx.organizationId },
    });
    await recordAudit(tx, ctx, {
      action: "shipment.item.added",
      entityType: "ShipmentItem",
      entityId: created.id,
      after: created,
    });
    return created;
  });
}

export async function removeItem(ctx: ActorContext, itemId: string) {
  assertPermission(ctx, "tms.shipments.manage");
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    const item = await tx.shipmentItem.findUnique({ where: { id: itemId } });
    if (!item) throw new NotFoundError();
    await loadEditable(tx, item.shipmentId);
    await tx.shipmentItem.delete({ where: { id: itemId } });
    await recordAudit(tx, ctx, {
      action: "shipment.item.removed",
      entityType: "ShipmentItem",
      entityId: itemId,
      before: item,
    });
  });
}

export async function addLeg(ctx: ActorContext, shipmentId: string, input: LegInput) {
  assertPermission(ctx, "tms.shipments.manage");
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    const shipment = await loadEditable(tx, shipmentId);
    if (shipment.mode !== "MULTIMODAL" && input.mode !== shipment.mode) {
      throw new InvalidStateError("shp.legModeMismatch");
    }
    if (input.carrierPartnerId) {
      const p = await tx.partner.findUnique({ where: { id: input.carrierPartnerId } });
      if (!p) throw new NotFoundError("shp.carrierNotFound");
      if (!isCarrierType(p.type)) throw new InvalidStateError("shp.carrierType");
      if (!partnerOperatesMode(p, input.mode)) throw new InvalidStateError("shp.legCarrierModeMismatch");
    }
    const last = await tx.shipmentLeg.findFirst({ where: { shipmentId }, orderBy: { sequence: "desc" } });
    const created = await tx.shipmentLeg.create({
      data: { ...input, shipmentId, sequence: (last?.sequence ?? 0) + 1, organizationId: ctx.organizationId },
    });
    await recordAudit(tx, ctx, {
      action: "shipment.leg.added",
      entityType: "ShipmentLeg",
      entityId: created.id,
      after: created,
    });
    return created;
  });
}

export async function removeLeg(ctx: ActorContext, legId: string) {
  assertPermission(ctx, "tms.shipments.manage");
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    const leg = await tx.shipmentLeg.findUnique({ where: { id: legId } });
    if (!leg) throw new NotFoundError();
    await loadEditable(tx, leg.shipmentId);
    await tx.shipmentLeg.delete({ where: { id: legId } });
    await recordAudit(tx, ctx, {
      action: "shipment.leg.removed",
      entityType: "ShipmentLeg",
      entityId: legId,
      before: leg,
    });
  });
}
