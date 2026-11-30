import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/db";
import { AppError, InvalidStateError, NotFoundError } from "@/lib/errors";
import { hashToken } from "@/lib/crypto";
import { verifyPassword } from "@/lib/password";
import { openSecret, sealSecret } from "@/lib/secret-box";
import { generateTotpSecret, otpauthUri, verifyTotp } from "@/lib/totp";
import { recordAudit } from "@/modules/audit/audit.service";
import { recordAccess } from "./access-log.service";

export const RECOVERY_CODE_COUNT = 10;
type Meta = { ip?: string; userAgent?: string };

function newRecoveryCode(): string {
  const raw = randomBytes(5).toString("hex").toUpperCase();
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
}
const normalizeRecovery = (code: string) => code.replace(/[\s-]/g, "").toUpperCase();

/** Inicia (ou reinicia) a activação: gera um segredo pendente; o MFA activo, se houver, mantém-se até confirmar. */
export async function startMfaEnrollment(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.kind !== "HUMAN") throw new NotFoundError();
  const secret = generateTotpSecret();
  await prisma.user.update({ where: { id: userId }, data: { mfaPendingSecret: sealSecret(secret) } });
  return { secret, uri: otpauthUri(secret, user.email) };
}

/** Segredo pendente (para voltar a mostrar o QR code enquanto a activação não é confirmada). */
export async function pendingMfaEnrollment(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user?.mfaPendingSecret) return null;
  const secret = openSecret(user.mfaPendingSecret);
  return { secret, uri: otpauthUri(secret, user.email) };
}

/**
 * Confirma com um código da app; activa o MFA e devolve os códigos de recuperação (mostrados uma única vez).
 * Substituir um autenticador já activo exige um código do actual (ou de recuperação). As outras sessões do
 * utilizador, abertas só com a palavra-passe, são terminadas.
 */
export async function confirmMfaEnrollment(
  userId: string,
  code: string,
  meta: Meta = {},
  now = new Date(),
  opts: { currentCode?: string; keepSessionId?: string } = {},
) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user?.mfaPendingSecret) throw new InvalidStateError("mfa.errors.noPending");
  const step = verifyTotp(openSecret(user.mfaPendingSecret), code, now);
  if (step === null) throw new InvalidStateError("mfa.errors.invalidCode");
  if (user.mfaEnabled && !(opts.currentCode && (await verifyMfaCode(userId, opts.currentCode, now)))) {
    throw new InvalidStateError("mfa.errors.currentCodeRequired");
  }
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: {
        mfaEnabled: true,
        mfaSecret: user.mfaPendingSecret,
        mfaPendingSecret: null,
        mfaLastStep: step,
        mfaEnabledAt: now,
      },
    });
    await tx.session.updateMany({
      where: { userId, revokedAt: null, ...(opts.keepSessionId ? { id: { not: opts.keepSessionId } } : {}) },
      data: { revokedAt: now },
    });
    await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
    await tx.mfaRecoveryCode.createMany({
      data: codes.map((c) => ({ userId, codeHash: hashToken(normalizeRecovery(c)) })),
    });
    await recordAudit(
      tx,
      { userId, ...meta, organizationId: null },
      {
        action: "user.mfa.enabled",
        entityType: "User",
        entityId: userId,
      },
    );
  });
  await recordAccess({ userId, email: user.email, event: "MFA_ENABLED", success: true, ...meta });
  return codes;
}

/** Verifica um código TOTP (sem reutilização do mesmo passo) ou um código de recuperação (uso único). */
export async function verifyMfaCode(userId: string, code: string, now = new Date()): Promise<boolean> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user?.mfaEnabled || !user.mfaSecret) return false;
  const step = verifyTotp(openSecret(user.mfaSecret), code, now);
  if (step !== null) {
    const { count } = await prisma.user.updateMany({
      where: { id: userId, OR: [{ mfaLastStep: null }, { mfaLastStep: { lt: step } }] },
      data: { mfaLastStep: step },
    });
    return count === 1;
  }
  const normalized = normalizeRecovery(code);
  if (normalized.length !== 10) return false;
  const { count } = await prisma.mfaRecoveryCode.updateMany({
    where: { userId, codeHash: hashToken(normalized), usedAt: null },
    data: { usedAt: now },
  });
  return count === 1;
}

export async function remainingRecoveryCodes(userId: string) {
  return prisma.mfaRecoveryCode.count({ where: { userId, usedAt: null } });
}

/** Desactivar exige a palavra-passe e um código válido. */
export async function disableMfa(userId: string, password: string, code: string, meta: Meta = {}) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user?.mfaEnabled) throw new InvalidStateError("mfa.errors.notEnabled");
  if (!(await verifyPassword(password, user.passwordHash))) throw new AppError("VALIDATION", "account.wrongPassword");
  if (!(await verifyMfaCode(userId, code))) throw new InvalidStateError("mfa.errors.invalidCode");
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: { mfaEnabled: false, mfaSecret: null, mfaPendingSecret: null, mfaLastStep: null, mfaEnabledAt: null },
    });
    await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
    await recordAudit(
      tx,
      { userId, ...meta, organizationId: null },
      {
        action: "user.mfa.disabled",
        entityType: "User",
        entityId: userId,
      },
    );
  });
  await recordAccess({ userId, email: user.email, event: "MFA_DISABLED", success: true, ...meta });
}
