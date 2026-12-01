import type { OperationPartyStatus, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { ConflictError, ForbiddenError, InvalidStateError, NotFoundError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit.service";
import { emitEvent, eventSource } from "@/modules/events/outbox";
import { assertPermission, type ActorContext } from "@/modules/iam/rbac";
import { FINAL_SHIPMENT_STATUSES } from "@/modules/shp/shipment-status";
import { tenantDb } from "@/modules/tenancy/tenant-db";
import type { OperationInput, PartyInviteInput } from "../schemas";

type Tx = Parameters<Parameters<ReturnType<typeof tenantDb>["$transaction"]>[0]>[0];

export function formatOperationReference(year: number, seq: number) {
  return `OPS-${year}-${String(seq).padStart(6, "0")}`;
}

async function nextOperationReference(tx: Tx, organizationId: string, now = new Date()) {
  const year = now.getUTCFullYear();
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`operation-ref:${organizationId}:${year}`}))`;
  const last = await tx.logisticsOperation.findFirst({
    where: { reference: { startsWith: `OPS-${year}-` } },
    orderBy: { reference: "desc" },
    select: { reference: true },
  });
  const seq = last ? Number(last.reference.slice(-6)) + 1 : 1;
  return formatOperationReference(year, seq);
}

/** Bloqueia e só depois lê, para que o estado devolvido seja o actual (o filtro de organização é explícito). */
async function lockOwnOperation(tx: Tx, id: string, organizationId: string) {
  await tx.$executeRaw`SELECT 1 FROM "logistics_operations" WHERE id = ${id} AND organization_id = ${organizationId} FOR UPDATE`;
  const op = await tx.logisticsOperation.findFirst({ where: { id, organizationId } });
  if (!op) throw new NotFoundError();
  return op;
}

function assertOpen(op: { status: string }) {
  if (op.status !== "OPEN") throw new InvalidStateError("ops.errors.notOpen");
}

async function emitOperationEvent(
  tx: Tx,
  ctx: ActorContext,
  organizationId: string,
  type: string,
  operationId: string,
  data: Record<string, unknown>,
) {
  await emitEvent(tx, {
    organizationId,
    type,
    source: eventSource(ctx),
    resource: { type: "LogisticsOperation", id: operationId },
    actorUserId: ctx.userId,
    data,
  });
}

/** Operações próprias, operações partilhadas (aceites) e convites pendentes para a organização actual. */
export async function listOperations(ctx: ActorContext) {
  assertPermission(ctx, "tms.operations.read");
  const [own, memberships] = await Promise.all([
    tenantDb(ctx.organizationId).logisticsOperation.findMany({
      include: { _count: { select: { shipments: true, parties: { where: { status: "ACCEPTED" } } } } },
      orderBy: { createdAt: "desc" },
      take: 200,
    }),
    // Leitura entre empresas: só registos em que a organização actual é a parte convidada, com select explícito.
    prisma.operationParty.findMany({
      where: { partyOrganizationId: ctx.organizationId, status: { in: ["INVITED", "ACCEPTED"] } },
      select: {
        id: true,
        role: true,
        status: true,
        createdAt: true,
        operation: {
          select: {
            id: true,
            reference: true,
            title: true,
            status: true,
            organization: { select: { name: true } },
          },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 200,
    }),
  ]);
  return {
    own,
    shared: memberships.filter((m) => m.status === "ACCEPTED"),
    invitations: memberships.filter((m) => m.status === "INVITED"),
  };
}

export async function createOperation(ctx: ActorContext, input: OperationInput) {
  assertPermission(ctx, "tms.operations.manage");
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    const reference = await nextOperationReference(tx, ctx.organizationId);
    const created = await tx.logisticsOperation.create({
      data: { ...input, reference, createdById: ctx.userId, organizationId: ctx.organizationId },
    });
    await recordAudit(tx, ctx, {
      action: "operation.created",
      entityType: "LogisticsOperation",
      entityId: created.id,
      after: created,
    });
    await emitOperationEvent(tx, ctx, ctx.organizationId, "operation.created", created.id, {
      reference,
      title: created.title,
    });
    return created;
  });
}

const sharedShipmentSelect = {
  id: true,
  reference: true,
  status: true,
  mode: true,
  plannedPickupAt: true,
  plannedDeliveryAt: true,
} satisfies Prisma.ShipmentSelect;

/**
 * Detalhe de uma operação. O dono vê tudo; uma parte que aceitou o convite vê só um resumo
 * (expedições sem moradas, carga ou valores, e as outras partes aceites).
 */
export async function getOperation(ctx: ActorContext, id: string) {
  assertPermission(ctx, "tms.operations.read");
  const own = await tenantDb(ctx.organizationId).logisticsOperation.findUnique({
    where: { id },
    include: {
      shipments: { select: sharedShipmentSelect, orderBy: { createdAt: "asc" } },
      parties: {
        include: { partyOrganization: { select: { id: true, name: true, nif: true } } },
        orderBy: { createdAt: "asc" },
      },
    },
  });
  if (own) return { access: "OWNER" as const, operation: own, ownerName: null };
  const membership = await prisma.operationParty.findFirst({
    where: { operationId: id, partyOrganizationId: ctx.organizationId, status: "ACCEPTED" },
    select: { id: true },
  });
  if (!membership) throw new NotFoundError();
  const op = await prisma.logisticsOperation.findUniqueOrThrow({
    where: { id },
    select: {
      id: true,
      reference: true,
      title: true,
      description: true,
      status: true,
      createdAt: true,
      organization: { select: { name: true } },
      shipments: { select: sharedShipmentSelect, orderBy: { createdAt: "asc" } },
      parties: {
        where: { status: "ACCEPTED" },
        select: {
          id: true,
          role: true,
          status: true,
          partyOrganizationId: true,
          partyOrganization: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: "asc" },
      },
    },
  });
  return { access: "PARTY" as const, operation: op, ownerName: op.organization.name };
}

export async function attachShipment(ctx: ActorContext, operationId: string, shipmentId: string) {
  assertPermission(ctx, "tms.operations.manage");
  assertPermission(ctx, "tms.shipments.manage");
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    const op = await lockOwnOperation(tx, operationId, ctx.organizationId);
    assertOpen(op);
    const s = await tx.shipment.findUnique({
      where: { id: shipmentId },
      select: { id: true, reference: true, status: true, operationId: true },
    });
    if (!s) throw new NotFoundError();
    if (FINAL_SHIPMENT_STATUSES.includes(s.status)) throw new InvalidStateError("ops.errors.shipmentFinal");
    if (s.operationId === operationId) return;
    if (s.operationId) throw new ConflictError("ops.errors.shipmentInOtherOperation");
    const { count } = await tx.shipment.updateMany({
      where: { id: shipmentId, operationId: null },
      data: { operationId },
    });
    if (count !== 1) throw new InvalidStateError("shp.concurrentChange");
    await recordAudit(tx, ctx, {
      action: "operation.shipment_attached",
      entityType: "LogisticsOperation",
      entityId: operationId,
      after: { shipmentId, reference: s.reference },
    });
    await emitOperationEvent(tx, ctx, ctx.organizationId, "operation.shipment_attached", operationId, {
      shipmentId,
      reference: s.reference,
    });
  });
}

export async function detachShipment(ctx: ActorContext, operationId: string, shipmentId: string) {
  assertPermission(ctx, "tms.operations.manage");
  assertPermission(ctx, "tms.shipments.manage");
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    const op = await lockOwnOperation(tx, operationId, ctx.organizationId);
    assertOpen(op);
    const { count } = await tx.shipment.updateMany({
      where: { id: shipmentId, operationId },
      data: { operationId: null },
    });
    if (count !== 1) throw new NotFoundError();
    await recordAudit(tx, ctx, {
      action: "operation.shipment_detached",
      entityType: "LogisticsOperation",
      entityId: operationId,
      before: { shipmentId },
    });
    await emitOperationEvent(tx, ctx, ctx.organizationId, "operation.shipment_detached", operationId, { shipmentId });
  });
}

/** Convida outra organização (pelo NIF). A partilha só tem efeito quando a convidada aceitar. */
export async function inviteParty(ctx: ActorContext, operationId: string, input: PartyInviteInput) {
  assertPermission(ctx, "tms.operations.manage");
  const target = await prisma.organization.findUnique({
    where: { nif: input.nif },
    select: { id: true, status: true },
  });
  // Mesmo erro para NIF inexistente ou empresa inactiva: não revela que organizações existem.
  if (!target || target.status !== "ACTIVE") throw new NotFoundError("ops.errors.organizationNotFound");
  if (target.id === ctx.organizationId) throw new InvalidStateError("ops.errors.selfInvite");
  // Cliente base (audit log da convidada); todas as leituras/escritas filtram pela organização dona.
  return prisma.$transaction(async (raw) => {
    const tx = raw as unknown as Tx;
    const op = await lockOwnOperation(tx, operationId, ctx.organizationId);
    assertOpen(op);
    const existing = await tx.operationParty.findFirst({
      where: { operationId, partyOrganizationId: target.id, organizationId: ctx.organizationId },
    });
    if (existing && (existing.status === "INVITED" || existing.status === "ACCEPTED")) {
      throw new ConflictError("ops.errors.alreadyInvited");
    }
    const data = {
      role: input.role,
      status: "INVITED" as const,
      invitedById: ctx.userId,
      respondedById: null,
      respondedAt: null,
      revokedAt: null,
    };
    const party = existing
      ? await tx.operationParty.update({ where: { id: existing.id }, data })
      : await tx.operationParty.create({
          data: { ...data, operationId, partyOrganizationId: target.id, organizationId: ctx.organizationId },
        });
    await recordAudit(tx, ctx, {
      action: "operation.party_invited",
      entityType: "OperationParty",
      entityId: party.id,
      before: existing ? { status: existing.status, role: existing.role } : undefined,
      after: { operationId, partyOrganizationId: target.id, role: input.role, status: "INVITED" },
    });
    // A organização convidada também fica com o registo no seu audit log.
    await recordAudit(tx, ctx, {
      organizationId: target.id,
      action: "operation.invitation_received",
      entityType: "OperationParty",
      entityId: party.id,
      after: { operationId, reference: op.reference, ownerOrganizationId: ctx.organizationId, role: input.role },
    });
    await emitOperationEvent(tx, ctx, ctx.organizationId, "operation.party_invited", operationId, {
      partyId: party.id,
      partyOrganizationId: target.id,
      role: input.role,
    });
    return party;
  });
}

/** A organização convidada aceita ou recusa. Só a própria convidada o pode fazer. */
export async function respondToInvitation(ctx: ActorContext, partyId: string, accept: boolean) {
  assertPermission(ctx, "tms.operations.manage");
  const ref = await prisma.operationParty.findUnique({
    where: { id: partyId },
    select: { organizationId: true, partyOrganizationId: true },
  });
  if (!ref || ref.partyOrganizationId !== ctx.organizationId) throw new NotFoundError();
  // Cliente base: a transacção escreve no audit log das duas organizações; os filtros são explícitos.
  return prisma.$transaction(async (tx) => {
    const party = await tx.operationParty.findFirstOrThrow({
      where: { id: partyId, organizationId: ref.organizationId, partyOrganizationId: ctx.organizationId },
      include: { operation: true },
    });
    if (party.partyOrganizationId !== ctx.organizationId) throw new ForbiddenError();
    assertOpen(party.operation);
    const to: OperationPartyStatus = accept ? "ACCEPTED" : "DECLINED";
    const { count } = await tx.operationParty.updateMany({
      where: { id: partyId, status: "INVITED" },
      data: { status: to, respondedById: ctx.userId, respondedAt: new Date() },
    });
    if (count !== 1) throw new InvalidStateError("ops.errors.invitationNotPending");
    const entry = {
      action: accept ? "operation.invitation_accepted" : "operation.invitation_declined",
      entityType: "OperationParty",
      entityId: partyId,
      before: { status: "INVITED" },
      after: { status: to, operationId: party.operationId },
    };
    await recordAudit(tx, ctx, { ...entry, organizationId: ctx.organizationId });
    await recordAudit(tx, ctx, { ...entry, organizationId: ref.organizationId });
    await emitOperationEvent(
      tx as unknown as Tx,
      ctx,
      ref.organizationId,
      "operation.party_responded",
      party.operationId,
      {
        partyId,
        partyOrganizationId: ctx.organizationId,
        status: to,
      },
    );
  });
}

/** O dono retira o acesso de uma parte (convidada ou aceite). */
export async function revokeParty(ctx: ActorContext, partyId: string) {
  assertPermission(ctx, "tms.operations.manage");
  return prisma.$transaction(async (raw) => {
    const tx = raw as unknown as Tx;
    const party = await tx.operationParty.findFirst({ where: { id: partyId, organizationId: ctx.organizationId } });
    if (!party) throw new NotFoundError();
    await lockOwnOperation(tx, party.operationId, ctx.organizationId);
    const { count } = await tx.operationParty.updateMany({
      where: { id: partyId, organizationId: ctx.organizationId, status: { in: ["INVITED", "ACCEPTED"] } },
      data: { status: "REVOKED", revokedAt: new Date() },
    });
    if (count !== 1) throw new InvalidStateError("ops.errors.partyNotActive");
    const entry = {
      action: "operation.party_revoked",
      entityType: "OperationParty",
      entityId: partyId,
      before: { status: party.status },
      after: { status: "REVOKED", operationId: party.operationId },
    };
    await recordAudit(tx, ctx, entry);
    await recordAudit(tx, ctx, { ...entry, organizationId: party.partyOrganizationId });
    await emitOperationEvent(tx, ctx, ctx.organizationId, "operation.party_revoked", party.operationId, {
      partyId,
      partyOrganizationId: party.partyOrganizationId,
    });
  });
}

export const OPERATION_TRANSITIONS = ["complete", "cancel"] as const;
export type OperationTransition = (typeof OPERATION_TRANSITIONS)[number];

export function isOperationTransition(v: string): v is OperationTransition {
  return (OPERATION_TRANSITIONS as readonly string[]).includes(v);
}

export async function transitionOperation(ctx: ActorContext, id: string, transition: OperationTransition) {
  assertPermission(ctx, "tms.operations.manage");
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    const op = await lockOwnOperation(tx, id, ctx.organizationId);
    assertOpen(op);
    if (transition === "complete") {
      const open = await tx.shipment.count({
        where: { operationId: id, status: { notIn: ["DELIVERED", "CLOSED", "CANCELLED"] } },
      });
      if (open > 0) throw new InvalidStateError("ops.errors.openShipments");
    }
    const to = transition === "complete" ? "COMPLETED" : "CANCELLED";
    let detached: string[] = [];
    if (transition === "cancel") {
      // Expedições ainda activas saem da operação cancelada para poderem ser agrupadas noutra.
      const active = await tx.shipment.findMany({
        where: { operationId: id, status: { notIn: ["DELIVERED", "CLOSED", "CANCELLED"] } },
        select: { id: true },
      });
      detached = active.map((s) => s.id);
      if (detached.length) {
        // Retirar expedições exige a mesma permissão que desassociá-las directamente.
        assertPermission(ctx, "tms.shipments.manage");
        await tx.shipment.updateMany({ where: { id: { in: detached }, operationId: id }, data: { operationId: null } });
      }
    }
    await tx.logisticsOperation.update({ where: { id }, data: { status: to } });
    await recordAudit(tx, ctx, {
      action: `operation.${transition}`,
      entityType: "LogisticsOperation",
      entityId: id,
      before: { status: op.status },
      after: { status: to, ...(detached.length ? { detachedShipmentIds: detached } : {}) },
    });
    await emitOperationEvent(tx, ctx, ctx.organizationId, "operation.status_changed", id, {
      from: op.status,
      to,
      ...(detached.length ? { detachedShipmentIds: detached } : {}),
    });
  });
}
