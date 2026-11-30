import { randomBytes, timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/db";
import { hashToken } from "@/lib/crypto";
import { hashPassword } from "@/lib/password";
import { AppError, NotFoundError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit.service";
import { loadActorContext } from "@/modules/iam/context-loader";
import { API_SCOPES, type Permission } from "@/modules/iam/permissions";
import { assertPermission, type ActorContext } from "@/modules/iam/rbac";
import { tenantDb } from "@/modules/tenancy/tenant-db";

export type ApiScope = (typeof API_SCOPES)[number];
const KEY_PREFIX = "mlk";
const API_KEY_RE = /^mlk_([a-z0-9]{12})_([A-Za-z0-9_-]{43})$/;

export function isApiScope(s: string): s is ApiScope {
  return (API_SCOPES as readonly string[]).includes(s);
}

/** Cria a credencial e a conta de serviço. O segredo completo só é devolvido aqui. */
export async function createApiClient(
  ctx: ActorContext,
  input: { name: string; scopes: string[]; expiresInDays?: number | null },
) {
  assertPermission(ctx, "iam.api_clients.manage");
  const name = input.name.trim();
  if (name.length < 2 || name.length > 80) throw new AppError("VALIDATION", "api.errors.name");
  const scopes = [...new Set(input.scopes)];
  if (scopes.length === 0 || !scopes.every(isApiScope)) throw new AppError("VALIDATION", "api.errors.scopes");
  // Sem escalada: só se delegam âmbitos que o próprio administrador tem.
  if (!scopes.every((s) => ctx.permissions.has(s as Permission))) throw new AppError("FORBIDDEN", "errors.forbidden");
  const expiresAt =
    input.expiresInDays && input.expiresInDays > 0 ? new Date(Date.now() + input.expiresInDays * 86_400_000) : null;

  const prefix = randomBytes(6).toString("hex");
  const secret = randomBytes(32).toString("base64url");
  const token = `${KEY_PREFIX}_${prefix}_${secret}`;
  const role = await prisma.role.findFirstOrThrow({ where: { key: "SERVICE_ACCOUNT", organizationId: null } });
  const passwordHash = await hashPassword(randomBytes(32).toString("base64url"));

  const client = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: { email: `svc-${prefix}@api.mobilog.invalid`, name: `API · ${name}`, passwordHash, kind: "SERVICE" },
    });
    await tx.membership.create({ data: { userId: user.id, organizationId: ctx.organizationId, roleId: role.id } });
    const created = await tx.apiClient.create({
      data: {
        organizationId: ctx.organizationId,
        serviceUserId: user.id,
        name,
        keyPrefix: prefix,
        keyHash: hashToken(token),
        scopes,
        createdById: ctx.userId,
        expiresAt,
      },
    });
    await recordAudit(tx, ctx, {
      action: "api_client.created",
      entityType: "ApiClient",
      entityId: created.id,
      after: { name, scopes, expiresAt, keyPrefix: prefix },
    });
    return created;
  });
  return { client, token };
}

export async function listApiClients(ctx: ActorContext) {
  assertPermission(ctx, "iam.api_clients.manage");
  return tenantDb(ctx.organizationId).apiClient.findMany({
    select: {
      id: true,
      name: true,
      keyPrefix: true,
      scopes: true,
      createdAt: true,
      lastUsedAt: true,
      expiresAt: true,
      revokedAt: true,
    },
    orderBy: { createdAt: "desc" },
  });
}

export async function revokeApiClient(ctx: ActorContext, id: string) {
  assertPermission(ctx, "iam.api_clients.manage");
  await tenantDb(ctx.organizationId).$transaction(async (tx) => {
    const client = await tx.apiClient.findFirst({ where: { id } });
    if (!client) throw new NotFoundError();
    if (client.revokedAt) return;
    await tx.apiClient.update({ where: { id }, data: { revokedAt: new Date() } });
    await tx.membership.updateMany({ where: { userId: client.serviceUserId }, data: { status: "SUSPENDED" } });
    await recordAudit(tx, ctx, { action: "api_client.revoked", entityType: "ApiClient", entityId: id });
  });
}

/**
 * Autentica "Authorization: Bearer mlk_…". Permissões efectivas = perfil SERVICE_ACCOUNT ∩ âmbitos da credencial ∩
 * permissões actuais de quem a criou (vazias se a organização, a associação ou o emissor não estiverem activos).
 * Devolve null se inválida.
 */
export async function authenticateApiKey(
  authorization: string | null,
  meta: { ip?: string; userAgent?: string } = {},
  now = new Date(),
): Promise<ActorContext | null> {
  const token = authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const match = token?.match(API_KEY_RE);
  if (!token || !match) return null;
  const client = await prisma.apiClient.findUnique({ where: { keyPrefix: match[1] } });
  if (!client) return null;
  const expected = Buffer.from(client.keyHash);
  const actual = Buffer.from(hashToken(token));
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  if (client.revokedAt || (client.expiresAt && client.expiresAt <= now)) return null;
  const ctx = await loadActorContext(client.serviceUserId, client.organizationId, meta);
  if (!ctx) return null;
  const issuer = client.createdById
    ? await loadActorContext(client.createdById, client.organizationId, { enforceMfa: false })
    : null;
  const scopes = new Set(client.scopes);
  const permissions = new Set(
    [...ctx.permissions].filter((p) => scopes.has(p) && issuer?.permissions.has(p) === true),
  );
  if (!client.lastUsedAt || now.getTime() - client.lastUsedAt.getTime() > 60_000) {
    await prisma.apiClient.update({ where: { id: client.id }, data: { lastUsedAt: now } });
  }
  return { ...ctx, permissions, apiClientId: client.id };
}
