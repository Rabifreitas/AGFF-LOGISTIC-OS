import type { NextRequest } from "next/server";
import { ZodError } from "zod";
import { isAppError } from "@/lib/errors";
import { apiError, json } from "@/modules/api/http";
import { positionBatchSchema } from "@/modules/tel/schemas";
import { authenticateDevice, ingestPositions } from "@/modules/tel/services/telemetry.service";

export const dynamic = "force-dynamic";

/** Ingestão de posições autenticada pela chave do dispositivo (`Bearer mld_…`), não por chave de API. */
export async function POST(req: NextRequest) {
  const device = await authenticateDevice(req.headers.get("authorization"));
  if (!device) return apiError(401, "unauthenticated", "Missing, invalid or revoked device key.");
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError(400, "invalid_json", "Body must be JSON.");
  }
  try {
    const result = await ingestPositions(device, positionBatchSchema.parse(body));
    return json({ data: result }, 202);
  } catch (e) {
    if (e instanceof ZodError) return apiError(422, "validation", "Invalid request.", e.issues);
    if (isAppError(e) && (e.message === "tel.errors.keyRevoked" || e.message === "tel.errors.deviceRevoked"))
      return apiError(401, "unauthenticated", "Missing, invalid or revoked device key.");
    if (isAppError(e)) return apiError(e.code === "INVALID_STATE" ? 409 : 400, e.code.toLowerCase(), e.message);
    throw e;
  }
}
