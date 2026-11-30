import { z } from "zod";
import { TRACKING_CODES } from "@/modules/trk/tracking-codes";

type Dec = { toString(): string } | null;
const num = (d: Dec) => (d === null ? null : Number(d.toString()));
const iso = (d: Date | null) => (d ? d.toISOString() : null);

export function shipmentSummary(s: {
  id: string;
  reference: string;
  status: string;
  mode: string;
  plannedPickupAt: Date | null;
  plannedDeliveryAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  carrierPartner?: { id: string; name: string } | null;
  customerPartner?: { id: string; name: string } | null;
}) {
  return {
    id: s.id,
    reference: s.reference,
    status: s.status,
    mode: s.mode,
    plannedPickupAt: iso(s.plannedPickupAt),
    plannedDeliveryAt: iso(s.plannedDeliveryAt),
    carrier: s.carrierPartner ? { id: s.carrierPartner.id, name: s.carrierPartner.name } : null,
    customer: s.customerPartner ? { id: s.customerPartner.id, name: s.customerPartner.name } : null,
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
  };
}

export function trackingEventDto(e: {
  id: string;
  code: string;
  description: string | null;
  latitude: Dec;
  longitude: Dec;
  occurredAt: Date;
  createdAt: Date;
  source: string;
}) {
  return {
    id: e.id,
    code: e.code,
    description: e.description,
    latitude: num(e.latitude),
    longitude: num(e.longitude),
    occurredAt: e.occurredAt.toISOString(),
    receivedAt: e.createdAt.toISOString(),
    source: e.source,
  };
}

/** Corpo de POST /api/v1/shipments/{id}/tracking-events. occurredAt em ISO 8601 com fuso horário. */
export const apiTrackingEventSchema = z
  .object({
    code: z.enum(TRACKING_CODES),
    description: z.string().trim().max(1000).optional(),
    occurredAt: z.string().datetime({ offset: true }).optional(),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
  })
  .strict()
  .refine((v) => (v.latitude === undefined) === (v.longitude === undefined), {
    message: "latitude and longitude must be sent together",
    path: ["latitude"],
  })
  .transform((v) => ({
    code: v.code,
    description: v.description || null,
    occurredAt: v.occurredAt ? new Date(v.occurredAt) : new Date(),
    latitude: v.latitude ?? null,
    longitude: v.longitude ?? null,
  }));
