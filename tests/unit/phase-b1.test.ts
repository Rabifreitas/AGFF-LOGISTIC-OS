import { describe, expect, it } from "vitest";
import type { ShipmentStatus } from "@prisma/client";
import { canRecordProof } from "@/modules/ops/proof-rules";
import { proofSchema } from "@/modules/ops/schemas";
import { deliveryProofProblem, proofContentHash, type ProofContent } from "@/modules/ops/services/proof.service";
import { formatOperationReference } from "@/modules/ops/services/operation.service";
import {
  REASON_REQUIRED_TRANSITIONS,
  availableShipmentTransitions,
  nextShipmentStatus,
} from "@/modules/shp/shipment-status";
import { planTrackingEvent } from "@/modules/trk/tracking-codes";

describe("estados PRD da expedição", () => {
  it("segue BOOKED → CONFIRMED → PICKUP → IN_TRANSIT → ARRIVED → DELIVERED → CLOSED", () => {
    expect(nextShipmentStatus("BOOKED", "confirm")).toBe("CONFIRMED");
    expect(nextShipmentStatus("CONFIRMED", "startPickup")).toBe("PICKUP");
    expect(nextShipmentStatus("PICKUP", "dispatch")).toBe("IN_TRANSIT");
    expect(nextShipmentStatus("IN_TRANSIT", "arrive")).toBe("ARRIVED");
    expect(nextShipmentStatus("ARRIVED", "enterCustoms")).toBe("AT_CUSTOMS");
    expect(nextShipmentStatus("ARRIVED", "deliver")).toBe("DELIVERED");
    expect(nextShipmentStatus("DELIVERED", "close")).toBe("CLOSED");
  });

  it("mantém o caminho curto existente (Frete Imediato e leilões)", () => {
    expect(nextShipmentStatus("BOOKED", "dispatch")).toBe("IN_TRANSIT");
    expect(nextShipmentStatus("IN_TRANSIT", "deliver")).toBe("DELIVERED");
  });

  it("disputa só depois da entrega e volta a DELIVERED quando resolvida", () => {
    expect(nextShipmentStatus("IN_TRANSIT", "dispute")).toBeNull();
    expect(nextShipmentStatus("DELIVERED", "dispute")).toBe("DISPUTED");
    expect(availableShipmentTransitions("DISPUTED")).toEqual(["resolveDispute"]);
    expect(nextShipmentStatus("DISPUTED", "resolveDispute")).toBe("DELIVERED");
    expect(nextShipmentStatus("DISPUTED", "close")).toBeNull();
  });

  it("suspensão e excepção retomam só para o estado guardado", () => {
    for (const s of ["BOOKED", "CONFIRMED", "PICKUP", "IN_TRANSIT", "AT_CUSTOMS", "ARRIVED"] as ShipmentStatus[]) {
      expect(nextShipmentStatus(s, "hold")).toBe("ON_HOLD");
      expect(nextShipmentStatus(s, "reportException")).toBe("EXCEPTION");
      expect(nextShipmentStatus("ON_HOLD", "resume", s)).toBe(s);
      expect(nextShipmentStatus("EXCEPTION", "resume", s)).toBe(s);
    }
    expect(nextShipmentStatus("ON_HOLD", "resume", null)).toBeNull();
    expect(nextShipmentStatus("ON_HOLD", "resume", "DELIVERED")).toBeNull();
    expect(nextShipmentStatus("ON_HOLD", "resume", "CLOSED")).toBeNull();
    expect(nextShipmentStatus("DRAFT", "hold")).toBeNull();
    expect(nextShipmentStatus("DELIVERED", "hold")).toBeNull();
    expect(nextShipmentStatus("ON_HOLD", "dispatch")).toBeNull();
    expect(nextShipmentStatus("ON_HOLD", "cancel", "CONFIRMED")).toBe("CANCELLED");
    expect(nextShipmentStatus("EXCEPTION", "cancel", "BOOKED")).toBe("CANCELLED");
    // Suspender depois da recolha não reabre o cancelamento.
    expect(nextShipmentStatus("ON_HOLD", "cancel", "IN_TRANSIT")).toBeNull();
    expect(availableShipmentTransitions("EXCEPTION", "PICKUP")).toEqual(["resume"]);
  });

  it("exige motivo para suspender, excepção e disputa", () => {
    expect([...REASON_REQUIRED_TRANSITIONS].sort()).toEqual(["dispute", "hold", "reportException", "resolveDispute"]);
  });

  it("não cancela depois da recolha", () => {
    for (const s of ["PICKUP", "IN_TRANSIT", "ARRIVED", "DELIVERED"] as ShipmentStatus[]) {
      expect(nextShipmentStatus(s, "cancel")).toBeNull();
    }
  });

  it("tracking não move uma expedição suspensa", () => {
    const can = (t: Parameters<typeof nextShipmentStatus>[1]) => nextShipmentStatus("ON_HOLD", t) !== null;
    expect(planTrackingEvent("ON_HOLD", "PICKED_UP", can)).toEqual({ error: "trk.invalidForStatus" });
    expect(planTrackingEvent("ON_HOLD", "GATE_IN", can)).toEqual({ transition: null });
    const fromPickup = (t: Parameters<typeof nextShipmentStatus>[1]) => nextShipmentStatus("PICKUP", t) !== null;
    expect(planTrackingEvent("PICKUP", "PICKED_UP", fromPickup)).toEqual({ transition: "dispatch" });
    expect(planTrackingEvent("CLOSED", "DEPARTED", can)).toEqual({ error: "trk.notTrackable" });
  });
});

describe("provas de recolha e entrega", () => {
  const base: ProofContent = {
    shipmentId: "s1",
    kind: "DELIVERY",
    source: "MANUAL",
    driverUserId: null,
    recipientName: "Ana",
    recipientCodeVerified: false,
    signatureDataUrl: null,
    photoDocumentId: "d1",
    photoVersionId: "v1",
    latitude: -8.83,
    longitude: 13.23,
    accuracyM: 10,
    notes: null,
    supersedesId: null,
    occurredAt: new Date("2026-12-01T10:00:00Z"),
  };

  it("estados permitidos por tipo", () => {
    expect(canRecordProof("PICKUP", "BOOKED")).toBe(true);
    expect(canRecordProof("PICKUP", "DELIVERED")).toBe(false);
    expect(canRecordProof("DELIVERY", "ARRIVED")).toBe(true);
    expect(canRecordProof("DELIVERY", "BOOKED")).toBe(false);
    expect(canRecordProof("DELIVERY", "CLOSED")).toBe(false);
  });

  it("entrega exige destinatário e evidência", () => {
    expect(deliveryProofProblem(base)).toBeNull();
    expect(deliveryProofProblem({ ...base, recipientName: " " })).toBe("ops.proofs.errors.recipientRequired");
    expect(deliveryProofProblem({ ...base, photoDocumentId: null })).toBe("ops.proofs.errors.evidenceRequired");
    expect(deliveryProofProblem({ ...base, photoDocumentId: null, recipientCodeVerified: true })).toBeNull();
  });

  it("hash determinístico e sensível ao conteúdo", () => {
    const h = proofContentHash(base);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(proofContentHash({ ...base })).toBe(h);
    expect(proofContentHash({ ...base, recipientName: "Ana M." })).not.toBe(h);
    expect(proofContentHash({ ...base, occurredAt: new Date("2026-12-01T10:00:01Z") })).not.toBe(h);
  });

  it("valida coordenadas e assinatura", () => {
    expect(proofSchema.safeParse({ kind: "PICKUP", latitude: "95" }).success).toBe(false);
    expect(proofSchema.safeParse({ kind: "PICKUP", signatureDataUrl: "javascript:alert(1)" }).success).toBe(false);
    const ok = proofSchema.safeParse({
      kind: "DELIVERY",
      signatureDataUrl: "data:image/png;base64,iVBORw0KGgo=",
      latitude: "-8,8",
    });
    expect(ok.success && ok.data.latitude).toBe(-8.8);
  });

  it("formata referências de operação", () => {
    expect(formatOperationReference(2026, 7)).toBe("OPS-2026-000007");
  });
});
