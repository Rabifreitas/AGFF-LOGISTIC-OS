import { z } from "zod";

const optionalText = (max = 2000) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : null));

export const OPERATION_PARTY_ROLES = [
  "SHIPPER",
  "CONSIGNEE",
  "CARRIER",
  "FORWARDER",
  "CUSTOMS_BROKER",
  "AGENT",
  "INSURER",
  "OTHER",
] as const;

export const operationSchema = z.object({
  title: z.string().trim().min(3, "validation.required").max(160),
  description: optionalText(),
});
export type OperationInput = z.infer<typeof operationSchema>;

export const partyInviteSchema = z.object({
  nif: z.string().trim().min(5, "validation.required").max(40),
  role: z.enum(OPERATION_PARTY_ROLES),
});
export type PartyInviteInput = z.infer<typeof partyInviteSchema>;

export const attachShipmentSchema = z.object({ shipmentId: z.string().trim().min(1, "validation.required").max(40) });

const coord = (min: number, max: number) =>
  z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (!v) return null;
      const n = Number(v.replace(",", "."));
      if (!Number.isFinite(n) || n < min || n > max) {
        ctx.addIssue({ code: "custom", message: "validation.invalid" });
        return z.NEVER;
      }
      return n;
    });

/** Assinatura desenhada: PNG/JPEG em data URL, até ~150 KB. */
const SIGNATURE_RE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/;

export const proofSchema = z.object({
  kind: z.enum(["PICKUP", "DELIVERY"]),
  recipientName: optionalText(160),
  signatureDataUrl: z
    .string()
    .optional()
    .transform((v) => (v ? v : null))
    .refine((v) => v === null || (v.length <= 200_000 && SIGNATURE_RE.test(v)), "validation.invalid"),
  photoDocumentId: optionalText(40),
  latitude: coord(-90, 90),
  longitude: coord(-180, 180),
  accuracyM: z
    .string()
    .optional()
    .transform((v) => (v ? Math.max(0, Math.round(Number(v))) || null : null)),
  notes: optionalText(),
  supersedesId: optionalText(40),
});
export type ProofInput = z.infer<typeof proofSchema>;
