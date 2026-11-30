import type { Prisma } from "@prisma/client";
import { sanitizeForAudit } from "@/modules/audit/audit.service";

type OutboxWriter = {
  $executeRaw: (query: TemplateStringsArray, ...values: unknown[]) => Promise<number>;
  outboxEvent: { create: (args: { data: Prisma.OutboxEventUncheckedCreateInput }) => Promise<unknown> };
};

export type DomainEvent = {
  organizationId: string | null;
  /** Ex.: "shipment.status_changed" */
  type: string;
  schemaVersion?: number;
  occurredAt?: Date;
  /** Origem: "web", "api:<clientId>", "system" … */
  source: string;
  resource: { type: string; id: string };
  actorUserId?: string | null;
  idempotencyKey?: string | null;
  data: Record<string, unknown>;
};

/** Transactional Outbox: chamar com o mesmo `tx` da alteração de domínio, para o evento existir sse a alteração existir. */
export async function emitEvent(tx: OutboxWriter, event: DomainEvent) {
  // Serializa por organização até ao commit: as transacções confirmam pela ordem de `sequence`, por isso um
  // consumidor que avança o cursor nunca salta um evento que ainda estava por confirmar.
  if (event.organizationId) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`outbox:${event.organizationId}`}))`;
  }
  await tx.outboxEvent.create({
    data: {
      organizationId: event.organizationId,
      type: event.type,
      schemaVersion: event.schemaVersion ?? 1,
      occurredAt: event.occurredAt ?? new Date(),
      source: event.source,
      resourceType: event.resource.type,
      resourceId: event.resource.id,
      actorUserId: event.actorUserId ?? null,
      idempotencyKey: event.idempotencyKey ?? null,
      payload: (sanitizeForAudit(event.data) ?? {}) as Prisma.InputJsonValue,
    },
  });
}

/** Origem de um evento a partir do contexto do actor (conta de serviço → "api"). */
export function eventSource(ctx: { apiClientId?: string }): string {
  return ctx.apiClientId ? `api:${ctx.apiClientId}` : "web";
}

export type EventEnvelope = {
  id: string;
  sequence: string;
  type: string;
  schemaVersion: number;
  occurredAt: string;
  receivedAt: string;
  source: string;
  organizationId: string | null;
  resource: { type: string; id: string };
  actorUserId: string | null;
  idempotencyKey: string | null;
  data: unknown;
};

export function toEnvelope(e: {
  id: string;
  sequence: bigint;
  type: string;
  schemaVersion: number;
  occurredAt: Date;
  receivedAt: Date;
  source: string;
  organizationId: string | null;
  resourceType: string;
  resourceId: string;
  actorUserId: string | null;
  idempotencyKey: string | null;
  payload: unknown;
}): EventEnvelope {
  return {
    id: e.id,
    sequence: e.sequence.toString(),
    type: e.type,
    schemaVersion: e.schemaVersion,
    occurredAt: e.occurredAt.toISOString(),
    receivedAt: e.receivedAt.toISOString(),
    source: e.source,
    organizationId: e.organizationId,
    resource: { type: e.resourceType, id: e.resourceId },
    actorUserId: e.actorUserId,
    idempotencyKey: e.idempotencyKey,
    data: e.payload,
  };
}
