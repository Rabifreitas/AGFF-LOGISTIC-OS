import type { NextRequest } from "next/server";
import { z } from "zod";
import { apiError, json } from "@/modules/api/http";
import { readJson, requestMeta } from "@/modules/mobile/http";
import { mobileLogin } from "@/modules/mobile/mobile-auth.service";

export const dynamic = "force-dynamic";

const schema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(200),
  mfaCode: z.string().trim().max(20).optional(),
});

/** Login da app do motorista; devolve um token Bearer (`mlm_…`) válido 30 dias. */
export async function POST(req: NextRequest) {
  const parsed = schema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(422, "validation", "Invalid request.", parsed.error.issues);
  const res = await mobileLogin(parsed.data, requestMeta(req));
  if (!res.ok) {
    const status = res.code === "not_driver" ? 403 : 401;
    return apiError(status, res.code, res.code);
  }
  return json({ data: { token: res.token, expiresAt: res.expiresAt, user: res.user } });
}
