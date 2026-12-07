import { prisma } from "@/lib/db";
import { generateToken, hashToken } from "@/lib/crypto";
import { loadActorContext } from "@/modules/iam/context-loader";
import { hasPermission, type ActorContext } from "@/modules/iam/rbac";
import { authenticate, type LoginFailureCode } from "@/modules/iam/services/auth.service";
import { validateSession } from "@/modules/iam/services/session.service";
import { setDriverOnline } from "@/modules/odf/services/freight.service";

export const MOBILE_SESSION_DAYS = 30;
const TOKEN_RE = /^mlm_[A-Za-z0-9_-]{43}$/;

type Meta = { ip?: string; userAgent?: string };

export type MobileLoginResult =
  | { ok: true; token: string; expiresAt: Date; user: { id: string; name: string; email: string } }
  | { ok: false; code: LoginFailureCode | "not_driver" };

/**
 * Login da app do motorista: as mesmas regras do login web (bloqueio, MFA, conta activa), mas a sessão
 * dura 30 dias e é identificada por um token Bearer guardado só como hash. Revogar sessões (logout,
 * troca de password, activação de MFA, suspensão) invalida também o token.
 */
export async function mobileLogin(
  input: { email: string; password: string; mfaCode?: string },
  meta: Meta = {},
): Promise<MobileLoginResult> {
  const res = await authenticate(input.email, input.password, meta, input.mfaCode);
  if (!res.ok) return res;
  const ctx = await driverContext(res.user.id, res.organizationId, { sessionId: res.sessionId, ...meta });
  if (!ctx) {
    await prisma.session.update({ where: { id: res.sessionId }, data: { revokedAt: new Date() } });
    return { ok: false, code: "not_driver" };
  }
  const token = `mlm_${generateToken(32)}`;
  const expiresAt = new Date(Date.now() + MOBILE_SESSION_DAYS * 86_400_000);
  await prisma.session.update({
    where: { id: res.sessionId },
    data: { tokenHash: hashToken(token), expiresAt, activeOrganizationId: ctx.organizationId },
  });
  return { ok: true, token, expiresAt, user: res.user };
}

/** A empresa predefinida primeiro; se aí não for motorista, a primeira outra associação activa onde é. */
async function driverContext(userId: string, preferredOrgId: string, meta: Meta & { sessionId: string }) {
  const memberships = await prisma.membership.findMany({
    where: { userId, status: "ACTIVE", organizationId: { not: preferredOrgId } },
    select: { organizationId: true },
    orderBy: { createdAt: "asc" },
  });
  for (const orgId of [preferredOrgId, ...memberships.map((m) => m.organizationId)]) {
    const ctx = await loadActorContext(userId, orgId, meta);
    if (ctx && hasPermission(ctx, "odf.driver")) return ctx;
  }
  return null;
}

function bearer(authorization: string | null) {
  const token = authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];
  return token && TOKEN_RE.test(token) ? token : null;
}

/** Contexto do motorista a partir do token; null se o token, a sessão, o utilizador ou a associação não forem válidos. */
export async function authenticateMobile(authorization: string | null, meta: Meta = {}): Promise<ActorContext | null> {
  const token = bearer(authorization);
  if (!token) return null;
  const row = await prisma.session.findUnique({ where: { tokenHash: hashToken(token) }, select: { id: true } });
  if (!row) return null;
  const session = await validateSession(row.id);
  if (!session?.activeOrganizationId) return null;
  return loadActorContext(session.userId, session.activeOrganizationId, { sessionId: session.id, ...meta });
}

/** Termina a sessão do telemóvel; um motorista online passa a offline para não continuar a receber ofertas. */
export async function mobileLogout(authorization: string | null) {
  const token = bearer(authorization);
  if (!token) return;
  const ctx = await authenticateMobile(authorization);
  await prisma.session.updateMany({
    where: { tokenHash: hashToken(token), revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (!ctx || !hasPermission(ctx, "odf.driver")) return;
  const presence = await prisma.driverPresence.findUnique({ where: { userId: ctx.userId } });
  if (presence?.online && presence.organizationId === ctx.organizationId) {
    await setDriverOnline(ctx, false).catch((e) => console.error("mobile logout: going offline failed", e));
  }
}
