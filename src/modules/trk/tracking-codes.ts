import type { ShipmentStatus } from "@prisma/client";
import { TRACKABLE_SHIPMENT_STATUSES, transitionTarget, type ShipmentTransition } from "@/modules/shp/shipment-status";

export const TRACKING_CODES = [
  "PICKED_UP",
  "DEPARTED",
  "ARRIVED",
  "GATE_IN",
  "GATE_OUT",
  "LOADED_ON_VESSEL",
  "VESSEL_DEPARTED",
  "VESSEL_ARRIVED",
  "DISCHARGED",
  "FLIGHT_DEPARTED",
  "FLIGHT_ARRIVED",
  "RAIL_DEPARTED",
  "RAIL_ARRIVED",
  "TRANSSHIPMENT",
  "WAREHOUSE_IN",
  "WAREHOUSE_OUT",
  "CUSTOMS_IN",
  "CUSTOMS_CLEARED",
  "DELAYED",
  "DELIVERED",
  "NOTE",
] as const;
export type TrackingCode = (typeof TRACKING_CODES)[number];

/** Eventos que fazem avançar o estado da expedição; os restantes são informativos. */
const EVENT_TRANSITION: Partial<Record<TrackingCode, ShipmentTransition>> = {
  PICKED_UP: "dispatch",
  DEPARTED: "dispatch",
  LOADED_ON_VESSEL: "dispatch",
  VESSEL_DEPARTED: "dispatch",
  FLIGHT_DEPARTED: "dispatch",
  RAIL_DEPARTED: "dispatch",
  CUSTOMS_IN: "enterCustoms",
  CUSTOMS_CLEARED: "clearCustoms",
  DELIVERED: "deliver",
};

export function transitionForEvent(code: TrackingCode): ShipmentTransition | null {
  return EVENT_TRANSITION[code] ?? null;
}

/**
 * Decide o efeito de um evento numa expedição com o estado `status`:
 * erro (código i18n), sem efeito no estado, ou uma transição a aplicar.
 */
export function planTrackingEvent(
  status: string,
  code: TrackingCode,
  canTransition: (t: ShipmentTransition) => boolean,
): { error: string } | { transition: ShipmentTransition | null } {
  if (!TRACKABLE_SHIPMENT_STATUSES.includes(status as ShipmentStatus)) return { error: "trk.notTrackable" };
  const t = transitionForEvent(code);
  if (!t) return { transition: null };
  if (canTransition(t)) return { transition: t };
  if (transitionTarget(t) === status) return { transition: null };
  return { error: "trk.invalidForStatus" };
}
