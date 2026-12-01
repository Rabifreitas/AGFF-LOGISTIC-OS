import { z } from "zod";

export const MANUAL_BUSINESS_LINES = ["SAAS", "MANAGED_LOGISTICS", "TRUST", "MARKETPLACE"] as const;

/** Só códigos ISO 4217 que o Intl sabe formatar; um código inválido partiria a apresentação do razão. */
const SUPPORTED_CURRENCIES = new Set(Intl.supportedValuesOf("currency"));

const amount = z
  .string()
  .trim()
  .regex(/^-?\d{1,15}(\.\d{1,2})?$/, "validation.amount");

export const manualEntrySchema = z.object({
  organizationNif: z.string().trim().min(3, "validation.required").max(30),
  businessLine: z.enum(MANUAL_BUSINESS_LINES),
  kind: z.enum(["CHARGE", "ADJUSTMENT"]),
  description: z.string().trim().min(3, "validation.required").max(300),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .default("AOA")
    .refine((c) => SUPPORTED_CURRENCIES.has(c), "validation.currency"),
  amount,
  reason: z.string().trim().max(500).optional(),
});
export type ManualEntryInput = z.infer<typeof manualEntrySchema>;

export const reversalSchema = z.object({
  reason: z.string().trim().min(3, "validation.required").max(500),
});

export const referralSchema = z.object({
  clientNif: z.string().trim().min(3, "validation.required").max(30),
  partnerNif: z.string().trim().min(3, "validation.required").max(30),
  notes: z.string().trim().max(300).optional(),
});
export type ReferralInput = z.infer<typeof referralSchema>;
