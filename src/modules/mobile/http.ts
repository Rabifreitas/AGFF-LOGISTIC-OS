import type { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";
import { isAppError } from "@/lib/errors";
import { apiError } from "@/modules/api/http";
import { hasPermission, type ActorContext } from "@/modules/iam/rbac";
import { authenticateMobile } from "./mobile-auth.service";

const STATUS: Record<string, number> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  VALIDATION: 422,
  CONFLICT: 409,
  INVALID_STATE: 409,
};

export function requestMeta(req: NextRequest) {
  return {
    ip: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || undefined,
    userAgent: req.headers.get("user-agent") ?? undefined,
  };
}

export async function readJson(req: NextRequest): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return {};
  }
}

/** Rotas da app do motorista: token `mlm_…` válido e permissão `odf.driver`; erros de domínio com a chave i18n. */
export function withDriver(
  handler: (req: NextRequest, ctx: ActorContext, params: Record<string, string>) => Promise<NextResponse>,
) {
  return async (req: NextRequest, route: { params: Promise<Record<string, string>> }) => {
    const ctx = await authenticateMobile(req.headers.get("authorization"), requestMeta(req));
    if (!ctx) return apiError(401, "unauthenticated", "Missing, invalid, expired or revoked session.");
    if (!hasPermission(ctx, "odf.driver")) return apiError(403, "forbidden", "errors.forbidden");
    try {
      return await handler(req, ctx, await route.params);
    } catch (e) {
      if (e instanceof ZodError) return apiError(422, "validation", "Invalid request.", e.issues);
      if (isAppError(e)) return apiError(STATUS[e.code] ?? 400, e.code.toLowerCase(), e.message);
      throw e;
    }
  };
}
