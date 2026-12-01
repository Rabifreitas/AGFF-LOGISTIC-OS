import type { ProofKind, ShipmentStatus } from "@prisma/client";

/** Estados em que cada tipo de prova pode ser registado. */
export const PROOF_STATUSES: Record<ProofKind, readonly ShipmentStatus[]> = {
  PICKUP: ["BOOKED", "CONFIRMED", "PICKUP", "IN_TRANSIT"],
  DELIVERY: ["IN_TRANSIT", "ARRIVED", "DELIVERED"],
};

export function canRecordProof(kind: ProofKind, status: ShipmentStatus) {
  return PROOF_STATUSES[kind].includes(status);
}
