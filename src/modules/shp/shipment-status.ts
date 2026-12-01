import type { ShipmentStatus } from "@prisma/client";

export type ShipmentTransition =
  | "request"
  | "markQuoted"
  | "book"
  | "confirm"
  | "startPickup"
  | "dispatch"
  | "enterCustoms"
  | "clearCustoms"
  | "arrive"
  | "deliver"
  | "close"
  | "dispute"
  | "resolveDispute"
  | "hold"
  | "reportException"
  | "resume"
  | "cancel";

/** Estados operacionais que podem ser suspensos (ON_HOLD) ou passar a excepção, e retomados depois. */
const INTERRUPTIBLE: readonly ShipmentStatus[] = [
  "BOOKED",
  "CONFIRMED",
  "PICKUP",
  "IN_TRANSIT",
  "AT_CUSTOMS",
  "ARRIVED",
];

/** `to: "RESUME"` volta ao estado guardado em `resumeStatus` antes da suspensão/excepção. */
const TRANSITIONS: Record<ShipmentTransition, { from: readonly ShipmentStatus[]; to: ShipmentStatus | "RESUME" }> = {
  request: { from: ["DRAFT"], to: "REQUESTED" },
  markQuoted: { from: ["REQUESTED"], to: "QUOTED" },
  book: { from: ["REQUESTED", "QUOTED"], to: "BOOKED" },
  confirm: { from: ["BOOKED"], to: "CONFIRMED" },
  startPickup: { from: ["BOOKED", "CONFIRMED"], to: "PICKUP" },
  dispatch: { from: ["BOOKED", "CONFIRMED", "PICKUP"], to: "IN_TRANSIT" },
  enterCustoms: { from: ["IN_TRANSIT", "ARRIVED"], to: "AT_CUSTOMS" },
  clearCustoms: { from: ["AT_CUSTOMS"], to: "IN_TRANSIT" },
  arrive: { from: ["IN_TRANSIT"], to: "ARRIVED" },
  deliver: { from: ["IN_TRANSIT", "ARRIVED"], to: "DELIVERED" },
  close: { from: ["DELIVERED"], to: "CLOSED" },
  dispute: { from: ["DELIVERED"], to: "DISPUTED" },
  resolveDispute: { from: ["DISPUTED"], to: "DELIVERED" },
  hold: { from: INTERRUPTIBLE, to: "ON_HOLD" },
  reportException: { from: INTERRUPTIBLE, to: "EXCEPTION" },
  resume: { from: ["ON_HOLD", "EXCEPTION"], to: "RESUME" },
  cancel: { from: ["DRAFT", "REQUESTED", "QUOTED", "BOOKED", "CONFIRMED", "ON_HOLD", "EXCEPTION"], to: "CANCELLED" },
};

/** Transições que exigem um motivo (fica no audit log e no evento). */
export const REASON_REQUIRED_TRANSITIONS: readonly ShipmentTransition[] = [
  "hold",
  "reportException",
  "dispute",
  "resolveDispute",
];

export const SHIPMENT_TRANSITIONS = Object.keys(TRANSITIONS) as ShipmentTransition[];
export const FINAL_SHIPMENT_STATUSES: readonly ShipmentStatus[] = ["CLOSED", "CANCELLED"];
/** Estados em que rota, carga e dados comerciais ainda podem ser editados. */
export const EDITABLE_SHIPMENT_STATUSES: readonly ShipmentStatus[] = ["DRAFT", "REQUESTED", "QUOTED"];
export const ACTIVE_SHIPMENT_STATUSES: readonly ShipmentStatus[] = [
  "REQUESTED",
  "QUOTED",
  "BOOKED",
  "CONFIRMED",
  "PICKUP",
  "IN_TRANSIT",
  "AT_CUSTOMS",
  "ARRIVED",
  "ON_HOLD",
  "EXCEPTION",
];
/** Estados em que se podem registar eventos de tracking e provas. */
export const TRACKABLE_SHIPMENT_STATUSES: readonly ShipmentStatus[] = [...INTERRUPTIBLE, "ON_HOLD", "EXCEPTION"];

export function isShipmentTransition(v: string): v is ShipmentTransition {
  return v in TRANSITIONS;
}

export function canTransitionShipment(from: ShipmentStatus, t: ShipmentTransition) {
  return TRANSITIONS[t].from.includes(from);
}

/** Estado de destino fixo de uma transição (null para "resume", que depende do estado guardado). */
export function transitionTarget(t: ShipmentTransition): ShipmentStatus | null {
  const to = TRANSITIONS[t].to;
  return to === "RESUME" ? null : to;
}

/** Estado seguinte, ou null se a transição não for permitida a partir de `from`. */
export function nextShipmentStatus(
  from: ShipmentStatus,
  t: ShipmentTransition,
  resumeStatus: ShipmentStatus | null = null,
): ShipmentStatus | null {
  if (!canTransitionShipment(from, t)) return null;
  if (t === "cancel" && (from === "ON_HOLD" || from === "EXCEPTION")) {
    // Depois da recolha a carga já saiu: suspensa ou em excepção, não se cancela.
    return resumeStatus === "BOOKED" || resumeStatus === "CONFIRMED" ? "CANCELLED" : null;
  }
  const to = TRANSITIONS[t].to;
  if (to !== "RESUME") return to;
  return resumeStatus && INTERRUPTIBLE.includes(resumeStatus) ? resumeStatus : null;
}

export function availableShipmentTransitions(
  from: ShipmentStatus,
  resumeStatus: ShipmentStatus | null = null,
): ShipmentTransition[] {
  return SHIPMENT_TRANSITIONS.filter((t) => nextShipmentStatus(from, t, resumeStatus) !== null);
}

export function isShipmentEditable(status: ShipmentStatus) {
  return EDITABLE_SHIPMENT_STATUSES.includes(status);
}

/** Pré-requisitos de negócio para uma transição (além do estado de origem). */
export function shipmentTransitionBlocker(
  t: ShipmentTransition,
  s: {
    stops: { type: string }[];
    items: unknown[];
    carrierPartnerId: string | null;
    mode?: string;
    legs?: { mode: string }[];
  },
): string | null {
  // `stops` em ordem de sequência; a rota é revalidada em cada passo porque pode ser editada até QUOTED.
  if (t === "request" || t === "markQuoted" || t === "book") {
    if (s.stops[0]?.type !== "PICKUP" || s.stops.at(-1)?.type !== "DELIVERY") return "shp.needsStops";
    if (s.items.length === 0) return "shp.needsItems";
  }
  if (t === "book" && !s.carrierPartnerId) return "shp.needsCarrier";
  if (t === "book" && s.mode === "MULTIMODAL" && new Set(s.legs?.map((l) => l.mode)).size < 2) {
    return "shp.multimodalNeedsLegs";
  }
  if (t === "book" && s.mode && s.mode !== "MULTIMODAL" && s.legs?.some((l) => l.mode !== s.mode)) {
    return "shp.legModeMismatch";
  }
  return null;
}

/** Referência legível e sequencial por organização: SHP-2026-000001. */
export function formatShipmentReference(year: number, seq: number) {
  return `SHP-${year}-${String(seq).padStart(6, "0")}`;
}
