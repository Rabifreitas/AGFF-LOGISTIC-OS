import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import type { ActorContext } from "@/modules/iam/rbac";
import { partnerSchema, verificationSchema } from "@/modules/mkt/schemas";
import {
  addVerification,
  createPartner,
  reviewVerification,
  transitionPartner,
} from "@/modules/mkt/services/partner.service";
import { operationSchema, partyInviteSchema, proofSchema } from "@/modules/ops/schemas";
import {
  attachShipment,
  createOperation,
  getOperation,
  inviteParty,
  listOperations,
  respondToInvitation,
  revokeParty,
  transitionOperation,
} from "@/modules/ops/services/operation.service";
import { proofContentHash, recordShipmentProof } from "@/modules/ops/services/proof.service";
import { itemSchema, shipmentSchema, stopSchema } from "@/modules/shp/schemas";
import {
  addItem,
  addStop,
  createShipment,
  getShipment,
  transitionShipment,
} from "@/modules/shp/services/shipment.service";
import { createActiveCompany, resetDatabase } from "./helpers";

type Company = Awaited<ReturnType<typeof createActiveCompany>>;
let A: Company;
let B: Company;
let C: Company;

const pickup = stopSchema.parse({ type: "PICKUP", address: "Porto de Luanda", city: "Luanda", country: "AO" });
const delivery = stopSchema.parse({ type: "DELIVERY", address: "Zona Industrial", city: "Lobito", country: "AO" });
const item = itemSchema.parse({ description: "Tubagem", quantity: "12", weightKg: "3400" });

async function bookedShipment(ctx: ActorContext) {
  const p = await createPartner(ctx, partnerSchema.parse({ type: "TRANSPORTER", name: "Trans", country: "AO" }));
  const v = await addVerification(ctx, p.id, verificationSchema.parse({ kind: "TRANSPORT_LICENSE" }));
  await reviewVerification(ctx, v.id, "APPROVED");
  await transitionPartner(ctx, p.id, "submit");
  await transitionPartner(ctx, p.id, "verify");
  const s = await createShipment(ctx, shipmentSchema.parse({ mode: "ROAD", currency: "AOA", carrierPartnerId: p.id }));
  await addStop(ctx, s.id, pickup);
  await addStop(ctx, s.id, delivery);
  await addItem(ctx, s.id, item);
  await transitionShipment(ctx, s.id, "request");
  await transitionShipment(ctx, s.id, "book");
  return s;
}

beforeEach(async () => {
  await resetDatabase();
  A = await createActiveCompany();
  B = await createActiveCompany();
  C = await createActiveCompany();
});

describe("operações logísticas partilhadas", () => {
  it("só partilha depois de a convidada aceitar, e só um resumo", async () => {
    const op = await createOperation(A.ctx, operationSchema.parse({ title: "Importação tubagem" }));
    expect(op.reference).toMatch(/^OPS-\d{4}-000001$/);
    const s = await bookedShipment(A.ctx);
    await attachShipment(A.ctx, op.id, s.id);

    await expect(getOperation(B.ctx, op.id)).rejects.toThrow();
    const party = await inviteParty(
      A.ctx,
      op.id,
      partyInviteSchema.parse({ nif: B.organization.nif, role: "CARRIER" }),
    );
    await expect(getOperation(B.ctx, op.id)).rejects.toThrow();
    expect((await listOperations(B.ctx)).invitations).toHaveLength(1);

    // Só a convidada responde.
    await expect(respondToInvitation(C.ctx, party.id, true)).rejects.toThrow();
    await expect(respondToInvitation(A.ctx, party.id, true)).rejects.toThrow();
    await respondToInvitation(B.ctx, party.id, true);
    await expect(respondToInvitation(B.ctx, party.id, false)).rejects.toThrow("ops.errors.invitationNotPending");

    const seen = await getOperation(B.ctx, op.id);
    expect(seen.access).toBe("PARTY");
    expect(seen.operation.shipments.map((x) => x.reference)).toEqual([s.reference]);
    expect(Object.keys(seen.operation.shipments[0]).sort()).toEqual(
      ["id", "mode", "plannedDeliveryAt", "plannedPickupAt", "reference", "status"].sort(),
    );
    // A parte não acede à expedição em si (continua no tenant da dona).
    await expect(getShipment(B.ctx, s.id)).rejects.toThrow();
    await expect(getOperation(C.ctx, op.id)).rejects.toThrow();

    const auditB = await prisma.auditLog.findMany({
      where: { organizationId: B.organization.id, entityType: "OperationParty" },
    });
    expect(auditB.map((a) => a.action).sort()).toEqual([
      "operation.invitation_accepted",
      "operation.invitation_received",
    ]);

    await revokeParty(A.ctx, party.id);
    await expect(getOperation(B.ctx, op.id)).rejects.toThrow();
    expect((await listOperations(B.ctx)).shared).toHaveLength(0);
    const events = await prisma.outboxEvent.findMany({ where: { resourceId: op.id }, orderBy: { sequence: "asc" } });
    expect(events.map((e) => e.type)).toEqual([
      "operation.created",
      "operation.shipment_attached",
      "operation.party_invited",
      "operation.party_responded",
      "operation.party_revoked",
    ]);
  });

  it("recusa, convite a si própria, NIF desconhecido e expedições de outra empresa", async () => {
    const op = await createOperation(A.ctx, operationSchema.parse({ title: "Operação Lobito" }));
    await expect(
      inviteParty(A.ctx, op.id, partyInviteSchema.parse({ nif: A.organization.nif, role: "AGENT" })),
    ).rejects.toThrow("ops.errors.selfInvite");
    await expect(
      inviteParty(A.ctx, op.id, partyInviteSchema.parse({ nif: "999999999", role: "AGENT" })),
    ).rejects.toThrow("ops.errors.organizationNotFound");
    const party = await inviteParty(A.ctx, op.id, partyInviteSchema.parse({ nif: B.organization.nif, role: "AGENT" }));
    await expect(
      inviteParty(A.ctx, op.id, partyInviteSchema.parse({ nif: B.organization.nif, role: "AGENT" })),
    ).rejects.toThrow("ops.errors.alreadyInvited");
    await respondToInvitation(B.ctx, party.id, false);
    await expect(getOperation(B.ctx, op.id)).rejects.toThrow();
    // Pode voltar a convidar depois da recusa.
    await inviteParty(A.ctx, op.id, partyInviteSchema.parse({ nif: B.organization.nif, role: "CARRIER" }));

    const foreign = await bookedShipment(B.ctx);
    await expect(attachShipment(A.ctx, op.id, foreign.id)).rejects.toThrow();
    await expect(attachShipment(B.ctx, op.id, foreign.id)).rejects.toThrow();

    const s = await bookedShipment(A.ctx);
    await attachShipment(A.ctx, op.id, s.id);
    await expect(transitionOperation(A.ctx, op.id, "complete")).rejects.toThrow("ops.errors.openShipments");
    await transitionOperation(A.ctx, op.id, "cancel");
    await expect(attachShipment(A.ctx, op.id, s.id)).rejects.toThrow("ops.errors.notOpen");
    // A expedição activa sai da operação cancelada e pode ser agrupada noutra.
    expect((await getShipment(A.ctx, s.id)).operationId).toBeNull();
    const other = await createOperation(A.ctx, operationSchema.parse({ title: "Operação Benguela" }));
    await attachShipment(A.ctx, other.id, s.id);
    // A revogação continua possível numa operação terminada.
    const accepted = await inviteParty(
      A.ctx,
      other.id,
      partyInviteSchema.parse({ nif: C.organization.nif, role: "AGENT" }),
    );
    await respondToInvitation(C.ctx, accepted.id, true);
    await transitionOperation(A.ctx, other.id, "cancel");
    await revokeParty(A.ctx, accepted.id);
    await expect(getOperation(C.ctx, other.id)).rejects.toThrow();
  });
});

describe("estados PRD no servidor", () => {
  it("suspende com motivo e retoma para o estado guardado", async () => {
    const s = await bookedShipment(A.ctx);
    await transitionShipment(A.ctx, s.id, "confirm");
    await transitionShipment(A.ctx, s.id, "startPickup");
    await expect(transitionShipment(A.ctx, s.id, "hold")).rejects.toThrow("shp.reasonRequired");
    await transitionShipment(A.ctx, s.id, "hold", "Aguarda documentos");
    expect((await getShipment(A.ctx, s.id)).resumeStatus).toBe("PICKUP");
    await expect(transitionShipment(A.ctx, s.id, "dispatch")).rejects.toThrow("shp.invalidTransition");
    await transitionShipment(A.ctx, s.id, "resume");
    const back = await getShipment(A.ctx, s.id);
    expect(back.status).toBe("PICKUP");
    expect(back.resumeStatus).toBeNull();
    await transitionShipment(A.ctx, s.id, "dispatch");
    await transitionShipment(A.ctx, s.id, "arrive");
    await transitionShipment(A.ctx, s.id, "deliver");
    await transitionShipment(A.ctx, s.id, "dispute", "Carga danificada");
    await transitionShipment(A.ctx, s.id, "resolveDispute", "Acordo com o cliente");
    await transitionShipment(A.ctx, s.id, "close");
    await expect(transitionShipment(A.ctx, s.id, "dispute", "x")).rejects.toThrow("shp.invalidTransition");
    const audit = await prisma.auditLog.findFirst({ where: { entityId: s.id, action: "shipment.hold" } });
    expect(audit?.after).toMatchObject({ status: "ON_HOLD", reason: "Aguarda documentos" });
  });
});

describe("provas de recolha e entrega", () => {
  it("são append-only, exigem evidência na entrega e corrigem-se com nova prova", async () => {
    const s = await bookedShipment(A.ctx);
    await expect(
      recordShipmentProof(A.ctx, s.id, proofSchema.parse({ kind: "DELIVERY", recipientName: "Ana" })),
    ).rejects.toThrow("ops.proofs.errors.invalidStatus");
    const pick = await recordShipmentProof(
      A.ctx,
      s.id,
      proofSchema.parse({ kind: "PICKUP", latitude: "-8.812345678", longitude: "13.23456789" }),
    );
    // O hash confere com os valores guardados (Decimal(9,6)).
    const stored = await prisma.shipmentProof.findUniqueOrThrow({ where: { id: pick.id } });
    const { id: _id, organizationId: _o, recordedById: _r, receivedAt: _rc, contentHash, ...rest } = stored;
    expect(proofContentHash({ ...rest, latitude: Number(rest.latitude), longitude: Number(rest.longitude) })).toBe(
      contentHash,
    );
    await transitionShipment(A.ctx, s.id, "dispatch");
    await expect(
      recordShipmentProof(A.ctx, s.id, proofSchema.parse({ kind: "DELIVERY", recipientName: "Ana" })),
    ).rejects.toThrow("ops.proofs.errors.evidenceRequired");
    const sig = "data:image/png;base64,iVBORw0KGgo=";
    const first = await recordShipmentProof(
      A.ctx,
      s.id,
      proofSchema.parse({ kind: "DELIVERY", recipientName: "Ana", signatureDataUrl: sig }),
    );
    const fix = await recordShipmentProof(
      A.ctx,
      s.id,
      proofSchema.parse({
        kind: "DELIVERY",
        recipientName: "Ana Maria",
        signatureDataUrl: sig,
        supersedesId: first.id,
      }),
    );
    expect(fix.supersedesId).toBe(first.id);
    await expect(
      prisma.shipmentProof.update({ where: { id: first.id }, data: { recipientName: "X" } }),
    ).rejects.toThrow(/append-only/);
    await expect(prisma.shipmentProof.delete({ where: { id: first.id } })).rejects.toThrow(/append-only/);
    // Outra empresa não regista provas nesta expedição.
    await expect(recordShipmentProof(B.ctx, s.id, proofSchema.parse({ kind: "PICKUP" }))).rejects.toThrow();
    const events = await prisma.outboxEvent.count({ where: { type: "shipment.proof_recorded", resourceId: s.id } });
    expect(events).toBe(3);
  });
});
