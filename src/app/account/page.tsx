import { getLocale, getTranslations } from "next-intl/server";
import { Badge, Button, Card, EmptyState, PageHeader, Table, Td } from "@/components/ui";
import { formatDateTime } from "@/lib/utils";
import { revokeOtherSessionsAction, revokeSessionAction } from "@/modules/iam/actions";
import { requireActor } from "@/modules/iam/session-context";
import { listUserAccessLog } from "@/modules/iam/services/access-log.service";
import { listActiveSessions } from "@/modules/iam/services/session.service";
import QRCode from "qrcode";
import { roleRequiresMfa } from "@/modules/iam/mfa-policy";
import { pendingMfaEnrollment, remainingRecoveryCodes } from "@/modules/iam/services/mfa.service";
import { prisma } from "@/lib/db";
import { startMfaAction } from "@/modules/iam/actions";
import { ConfirmMfaForm, DisableMfaForm } from "./mfa-section";
import { PasswordForm } from "./password-form";

export async function generateMetadata() {
  const t = await getTranslations("nav");
  return { title: t("account") };
}

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ mfa?: string }> }) {
  const ctx = await requireActor();
  const t = await getTranslations();
  const locale = await getLocale();
  const { mfa: mfaParam } = await searchParams;
  const [sessions, accessLog, user, pending, recoveryLeft] = await Promise.all([
    listActiveSessions(ctx.userId),
    listUserAccessLog(ctx.userId, 30),
    prisma.user.findUniqueOrThrow({ where: { id: ctx.userId }, select: { mfaEnabled: true, mfaEnabledAt: true } }),
    pendingMfaEnrollment(ctx.userId),
    remainingRecoveryCodes(ctx.userId),
  ]);
  const qr = pending && !user.mfaEnabled ? await QRCode.toDataURL(pending.uri, { margin: 1, width: 192 }) : null;
  const mfaMandatory = roleRequiresMfa(ctx.roleKey);
  return (
    <>
      <PageHeader title={t("account.title")} description={`${ctx.name} · ${ctx.email}`} />
      <Card className="mb-6">
        <h2 className="text-navy-900 mb-4 font-semibold">{t("account.password")}</h2>
        <PasswordForm />
      </Card>
      <Card className="mb-6">
        <div id="mfa" className="mb-3 flex items-center justify-between">
          <h2 className="text-navy-900 font-semibold">{t("mfa.title")}</h2>
          <Badge tone={user.mfaEnabled ? "green" : "yellow"}>
            {user.mfaEnabled ? t("mfa.enabled") : t("mfa.disabled")}
          </Badge>
        </div>
        {(ctx.mfaSetupRequired || mfaParam === "required") && !user.mfaEnabled && (
          <p role="alert" className="mb-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
            {t("mfa.required")}
          </p>
        )}
        {user.mfaEnabled ? (
          <div className="space-y-3 text-sm">
            {user.mfaEnabledAt && <p>{t("mfa.enabledOn", { date: formatDateTime(user.mfaEnabledAt, locale) })}</p>}
            <p>{t("mfa.recoveryLeft", { count: recoveryLeft })}</p>
            {!mfaMandatory && <DisableMfaForm />}
          </div>
        ) : (
          <div className="space-y-3 text-sm">
            <p className="text-gray-600">{t("mfa.intro")}</p>
            {pending && qr ? (
              <>
                <p>{t("mfa.scan")}</p>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={qr} alt="QR code" width={192} height={192} className="rounded border" />
                <code className="block font-mono text-xs break-all" data-testid="mfa-secret">
                  {pending.secret}
                </code>
                <ConfirmMfaForm />
              </>
            ) : (
              <form action={startMfaAction}>
                <Button variant="gold">{t("mfa.start")}</Button>
              </form>
            )}
          </div>
        )}
      </Card>
      <Card className="mb-6">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-navy-900 font-semibold">{t("account.sessions")}</h2>
          {sessions.length > 1 && (
            <form action={revokeOtherSessionsAction}>
              <Button variant="secondary">{t("account.revokeOthers")}</Button>
            </form>
          )}
        </div>
        <Table head={[t("account.device"), t("account.ip"), t("account.started"), t("account.lastSeen"), ""]}>
          {sessions.map((s) => (
            <tr key={s.id}>
              <Td className="max-w-xs truncate text-xs">{s.userAgent ?? "—"}</Td>
              <Td className="text-xs">{s.ipAddress ?? "—"}</Td>
              <Td className="text-xs">{formatDateTime(s.createdAt, locale)}</Td>
              <Td className="text-xs">{formatDateTime(s.lastSeenAt, locale)}</Td>
              <Td>
                {s.id === ctx.sessionId ? (
                  <Badge tone="green">{t("account.current")}</Badge>
                ) : (
                  <form action={revokeSessionAction}>
                    <input type="hidden" name="sessionId" value={s.id} />
                    <button className="text-xs text-red-700 hover:underline">{t("account.revoke")}</button>
                  </form>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      </Card>
      <Card>
        <h2 className="text-navy-900 mb-4 font-semibold">{t("account.accessLog")}</h2>
        {accessLog.length === 0 ? (
          <EmptyState title={t("account.noAccess")} />
        ) : (
          <Table head={[t("common.date"), t("account.event"), t("account.result"), t("account.ip")]}>
            {accessLog.map((a) => (
              <tr key={a.id}>
                <Td className="text-xs">{formatDateTime(a.createdAt, locale)}</Td>
                <Td>
                  <code className="text-xs">{a.event}</code>
                </Td>
                <Td>
                  <Badge tone={a.success ? "green" : "red"}>
                    {a.success ? t("account.success") : t("account.failure")}
                  </Badge>
                  {a.reason && <span className="ml-1 text-xs text-gray-500">{a.reason}</span>}
                </Td>
                <Td className="text-xs">{a.ipAddress ?? "—"}</Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}
