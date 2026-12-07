import { z } from "zod";
import { ALERT_RULE_KINDS, DEVICE_KINDS } from "./constants";
import { MAX_BATCH } from "./rules";

export const deviceSchema = z.object({
  name: z.string().trim().min(2, "validation.required").max(80),
  serial: z.string().trim().min(2, "validation.required").max(80),
  kind: z.enum(DEVICE_KINDS),
});
export type DeviceInput = z.infer<typeof deviceSchema>;

export const bindSchema = z.object({ vehicleId: z.string().min(1, "validation.required") });

const lat = z.coerce.number().min(-90).max(90);
const lng = z.coerce.number().min(-180).max(180);

export const geofenceSchema = z.object({
  name: z.string().trim().min(2, "validation.required").max(80),
  centerLat: lat,
  centerLng: lng,
  radiusM: z.coerce.number().int().min(10, "tel.errors.radius").max(100_000, "tel.errors.radius"),
});
export type GeofenceInput = z.infer<typeof geofenceSchema>;

export const alertRuleSchema = z
  .object({
    name: z.string().trim().min(2, "validation.required").max(80),
    kind: z.enum(ALERT_RULE_KINDS),
    geofenceId: z
      .string()
      .trim()
      .optional()
      .transform((v) => v || null),
    speedLimitKmh: z.coerce
      .number()
      .int()
      .min(5)
      .max(300)
      .optional()
      .or(z.literal("").transform(() => undefined)),
    offlineMinutes: z.coerce
      .number()
      .int()
      .min(5)
      .max(10_080)
      .optional()
      .or(z.literal("").transform(() => undefined)),
  })
  .superRefine((r, c) => {
    if ((r.kind === "GEOFENCE_ENTER" || r.kind === "GEOFENCE_EXIT") && !r.geofenceId)
      c.addIssue({ code: "custom", path: ["geofenceId"], message: "validation.required" });
    if (r.kind === "OVERSPEED" && !r.speedLimitKmh)
      c.addIssue({ code: "custom", path: ["speedLimitKmh"], message: "validation.required" });
    if (r.kind === "DEVICE_OFFLINE" && !r.offlineMinutes)
      c.addIssue({ code: "custom", path: ["offlineMinutes"], message: "validation.required" });
  });
export type AlertRuleInput = z.infer<typeof alertRuleSchema>;

/** Corpo de POST /api/v1/telemetry/positions (lote; o dispositivo pode reenviar o que guardou offline). */
export const positionBatchSchema = z.object({
  positions: z
    .array(
      z.object({
        messageId: z.string().trim().min(1).max(100).optional(),
        recordedAt: z.coerce.date(),
        lat,
        lng,
        speedKmh: z.number().min(0).max(1000).optional(),
        headingDeg: z.number().int().min(0).max(359).optional(),
        accuracyM: z.number().min(0).max(100_000).optional(),
      }),
    )
    .min(1)
    .max(MAX_BATCH),
});
export type PositionBatch = z.infer<typeof positionBatchSchema>;
