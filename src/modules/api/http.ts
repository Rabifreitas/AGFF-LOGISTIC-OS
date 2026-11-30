import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { Prisma } from "@prisma/client";
import { ZodError } from "zod";
import { prisma } from "@/lib/db";
import { isAppError } from "@/lib/errors";
import type { ActorContext } from "@/modules/iam/rbac";
import { authenticateApiKey } from "./api-client.service";

const STATUS: Record<string, number> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  VALIDATION: 422,
  CONFLICT: 409,
  INVALID_STATE: 409,
};

export function apiError(status: number, code: string, message: string, details?: unknown) {
  return NextResponse.json({ error: { code, message, ...(details ? { details } : {}) } }, { status });
}

function metaOf(req: NextRequest) {
  return {
    ip: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || undefined,
    userAgent: req.headers.get("user-agent") ?? undefined,
  };
}

/** Converte BigInt (sequence) e Decimal em JSON seguro. */
export function json(data: unknown, status = 200) {
  return NextResponse.json(serializable(data), { status });
}

/** Autentica a credencial, corre o handler e traduz erros de domínio em respostas JSON. */
export function withApiClient(
  handler: (req: NextRequest, ctx: ActorContext, params: Record<string, string>) => Promise<NextResponse>,
) {
  return async (req: NextRequest, route: { params: Promise<Record<string, string>> }) => {
    const ctx = await authenticateApiKey(req.headers.get("authorization"), metaOf(req));
    if (!ctx) return apiError(401, "unauthenticated", "Missing, invalid, expired or revoked API key.");
    try {
      return await handler(req, ctx, await route.params);
    } catch (e) {
      if (e instanceof ZodError) return apiError(422, "validation", "Invalid request.", e.issues);
      if (isAppError(e)) return apiError(STATUS[e.code] ?? 400, e.code.toLowerCase(), e.message);
      throw e;
    }
  };
}

function serializable(data: unknown) {
  return JSON.parse(
    JSON.stringify(data, (_k, v) =>
      typeof v === "bigint" ? v.toString() : v instanceof Prisma.Decimal ? v.toString() : v,
    ),
  );
}

/**
 * Idempotency-Key: a chave é reservada antes de executar (índice único); a resposta 2xx fica guardada e as
 * repetições com o mesmo pedido devolvem-na. Pedido diferente com a mesma chave → 422; ainda em curso → 409.
 */
export async function withIdempotency(
  ctx: ActorContext,
  req: NextRequest,
  rawBody: string,
  run: () => Promise<{ status: number; body: unknown }>,
): Promise<NextResponse> {
  const key = req.headers.get("idempotency-key")?.trim();
  if (!key) {
    const r = await run();
    return json(r.body, r.status);
  }
  if (key.length > 200) return apiError(422, "validation", "Idempotency-Key is too long.");
  const apiClientId = ctx.apiClientId!;
  const requestHash = createHash("sha256").update(`${req.method} ${req.nextUrl.pathname}\n${rawBody}`).digest("hex");
  let reservationId: string;
  try {
    reservationId = (await prisma.apiIdempotencyKey.create({ data: { apiClientId, key, requestHash } })).id;
  } catch (e) {
    if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e;
    const existing = await prisma.apiIdempotencyKey.findUnique({ where: { apiClientId_key: { apiClientId, key } } });
    if (!existing) return apiError(409, "idempotency_in_progress", "Retry the request.");
    if (existing.requestHash !== requestHash) {
      return apiError(422, "idempotency_mismatch", "Idempotency-Key was already used with a different request.");
    }
    if (existing.responseStatus === null) {
      return apiError(409, "idempotency_in_progress", "A request with this Idempotency-Key is still being processed.");
    }
    const res = NextResponse.json(existing.responseBody, { status: existing.responseStatus });
    res.headers.set("Idempotent-Replayed", "true");
    return res;
  }
  let r: { status: number; body: unknown };
  try {
    r = await run();
  } catch (e) {
    // Falhou antes de alterar dados: liberta a chave para o cliente poder repetir.
    await prisma.apiIdempotencyKey.delete({ where: { id: reservationId } }).catch(() => undefined);
    throw e;
  }
  const body = serializable(r.body);
  if (r.status < 300) {
    // A alteração já está confirmada: se gravar a resposta falhar, a chave fica reservada (409) e nunca é
    // libertada, para que uma repetição não duplique o efeito.
    await prisma.apiIdempotencyKey.update({
      where: { id: reservationId },
      data: { responseStatus: r.status, responseBody: body },
    });
  } else {
    await prisma.apiIdempotencyKey.delete({ where: { id: reservationId } });
  }
  return NextResponse.json(body, { status: r.status });
}
