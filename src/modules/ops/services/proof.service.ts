import { createHash } from "node:crypto";
import type { ProofKind } from "@prisma/client";
import { InvalidStateError, NotFoundError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit.service";
import { emitEvent, eventSource } from "@/modules/events/outbox";
import { assertPermission, type ActorContext } from "@/modules/iam/rbac";
import { tenantDb } from "@/modules/tenancy/tenant-db";
import { canRecordProof } from "../proof-rules";
import type { ProofInput } from "../schemas";

type Tx = Parameters<Parameters<ReturnType<typeof tenantDb>["$transaction"]>[0]>[0];

export type ProofContent = {
  shipmentId: string;
  kind: ProofKind;
  source: string;
  driverUserId: string | null;
  recipientName: string | null;
  recipientCodeVerified: boolean;
  signatureDataUrl: string | null;
  photoDocumentId: string | null;
  latitude: number | null;
  longitude: number | null;
  accuracyM: number | null;
  notes: string | null;
  supersedesId: string | null;
  occurredAt: Date;
};

/** SHA-256 da serialização canónica (chaves ordenadas, datas em ISO) do conteúdo da prova. */
export function proofContentHash(c: ProofContent) {
  const canonical = Object.keys(c)
    .sort()
    .map((k) => {
      const v = c[k as keyof ProofContent];
      return [k, v instanceof Date ? v.toISOString() : v];
    });
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/** Uma prova de entrega precisa do nome de quem recebe e de assinatura, foto ou código de entrega verificado. */
export function deliveryProofProblem(
  c: Pick<ProofContent, "recipientName" | "signatureDataUrl" | "photoDocumentId" | "recipientCodeVerified">,
) {
  if (!c.recipientName?.trim()) return "ops.proofs.errors.recipientRequired";
  if (!c.signatureDataUrl && !c.photoDocumentId && !c.recipientCodeVerified)
    return "ops.proofs.errors.evidenceRequired";
  return null;
}

/** Acrescenta uma prova (append-only) dentro da transacção do chamador e emite o evento de domínio. */
export async function appendShipmentProof(
  tx: Tx,
  actor: ActorContext,
  organizationId: string,
  content: ProofContent,
  receivedAt = new Date(),
) {
  const contentHash = proofContentHash(content);
  const proof = await tx.shipmentProof.create({
    data: { ...content, organizationId, recordedById: actor.userId, receivedAt, contentHash },
  });
  await recordAudit(tx, actor, {
    organizationId,
    action: "shipment.proof_recorded",
    entityType: "ShipmentProof",
    entityId: proof.id,
    after: { ...content, signatureDataUrl: content.signatureDataUrl ? "[signature]" : null, contentHash },
  });
  await emitEvent(tx, {
    organizationId,
    type: "shipment.proof_recorded",
    occurredAt: content.occurredAt,
    source: eventSource(actor),
    resource: { type: "Shipment", id: content.shipmentId },
    actorUserId: actor.userId,
    data: {
      proofId: proof.id,
      kind: content.kind,
      source: content.source,
      recipientName: content.recipientName,
      recipientCodeVerified: content.recipientCodeVerified,
      hasSignature: Boolean(content.signatureDataUrl),
      photoDocumentId: content.photoDocumentId,
      latitude: content.latitude,
      longitude: content.longitude,
      supersedesId: content.supersedesId,
      contentHash,
    },
  });
  return proof;
}

/** Registo manual (web/API) de uma prova de recolha ou entrega. */
export async function recordShipmentProof(ctx: ActorContext, shipmentId: string, input: ProofInput, now = new Date()) {
  assertPermission(ctx, "tms.proofs.create");
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    const shipment = await tx.shipment.findUnique({ where: { id: shipmentId }, select: { id: true, status: true } });
    if (!shipment) throw new NotFoundError();
    await tx.$executeRaw`SELECT 1 FROM "shipments" WHERE id = ${shipmentId} FOR UPDATE`;
    if (!canRecordProof(input.kind, shipment.status)) throw new InvalidStateError("ops.proofs.errors.invalidStatus");
    if (input.photoDocumentId) {
      const doc = await tx.document.findUnique({ where: { id: input.photoDocumentId }, select: { shipmentId: true } });
      if (!doc || doc.shipmentId !== shipmentId) throw new NotFoundError("ops.proofs.errors.photoNotFound");
    }
    if (input.supersedesId) {
      const prev = await tx.shipmentProof.findUnique({
        where: { id: input.supersedesId },
        select: { shipmentId: true, kind: true },
      });
      if (!prev || prev.shipmentId !== shipmentId || prev.kind !== input.kind)
        throw new NotFoundError("ops.proofs.errors.supersedesNotFound");
    }
    const content: ProofContent = {
      shipmentId,
      kind: input.kind,
      source: ctx.apiClientId ? "API" : "MANUAL",
      driverUserId: null,
      recipientName: input.recipientName,
      recipientCodeVerified: false,
      signatureDataUrl: input.signatureDataUrl,
      photoDocumentId: input.photoDocumentId,
      latitude: input.latitude,
      longitude: input.longitude,
      accuracyM: input.accuracyM,
      notes: input.notes,
      supersedesId: input.supersedesId,
      occurredAt: now,
    };
    if (input.kind === "DELIVERY") {
      const problem = deliveryProofProblem(content);
      if (problem) throw new InvalidStateError(problem);
    }
    return appendShipmentProof(tx, ctx, ctx.organizationId, content, now);
  });
}
