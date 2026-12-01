import { getLocale, getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { TransitionButtons } from "@/components/transition-buttons";
import { Badge, Card, EmptyState, PageHeader, Table, Td } from "@/components/ui";
import { formatDateTime } from "@/lib/utils";
import { PARTNER_SHARE_OF_PLATFORM_BPS, PLATFORM_COMMISSION_BPS } from "@/modules/fin/commission";
import { endReferralAction } from "@/modules/fin/actions";
import { formatMoney } from "@/modules/fin/format";
import { listPlatformLedger, listReferrals } from "@/modules/fin/services/ledger.service";
import { hasPermission } from "@/modules/iam/rbac";
import { requireActor } from "@/modules/iam/session-context";
import { ManualEntryForm, ReferralForm, ReverseEntryForm } from "./forms";

export async function generateMetadata() {
  const t = await getTranslations("nav");
  return { title: t("finance") };
}

export default async function AdminFinancePage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const ctx = await requireActor();
  if (!hasPermission(ctx, "platform.finance.manage")) redirect("/app/forbidden");
  const t = await getTranslations();
  const locale = await getLocale();
  const q = (await searchParams).q?.trim().slice(0, 200) || undefined;
  const [{ entries, totals }, referrals] = await Promise.all([listPlatformLedger(ctx, { q }), listReferrals(ctx)]);
  const now = new Date();

  return (
    <>
      <PageHeader
        title={t("fin.adminTitle")}
        description={t("fin.adminDesc", {
          platform: PLATFORM_COMMISSION_BPS / 100,
          partner: PARTNER_SHARE_OF_PLATFORM_BPS / 100,
        })}
      />
      <p className="mb-6 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        {t("fin.noMoneyMoves")}
      </p>
      {totals.length > 0 && (
        <Table
          head={[
            t("fin.line"),
            t("fin.gross"),
            t("fin.carrierShare"),
            t("fin.commission"),
            t("fin.partnerShare"),
            t("fin.platformNet"),
          ]}
        >
          {totals.map((s) => (
            <tr key={`${s.businessLine}-${s.currency}`}>
              <Td>{t(`fin.lines.${s.businessLine}`)}</Td>
              <Td>{formatMoney(s.gross, s.currency, locale)}</Td>
              <Td>{formatMoney(s.carrier, s.currency, locale)}</Td>
              <Td>{formatMoney(s.platform, s.currency, locale)}</Td>
              <Td>{formatMoney(s.partner, s.currency, locale)}</Td>
              <Td className="font-semibold">{formatMoney(s.platformNet, s.currency, locale)}</Td>
            </tr>
          ))}
        </Table>
      )}
      <Card className="my-6">
        <h2 className="text-navy-900 mb-4 font-semibold">{t("fin.newEntry")}</h2>
        <ManualEntryForm />
      </Card>
      <h2 className="text-navy-900 mb-3 font-semibold">{t("fin.entries")}</h2>
      <form className="mb-4 flex flex-wrap items-center gap-2 text-sm" role="search">
        <input
          name="q"
          defaultValue={q}
          placeholder={t("fin.search")}
          aria-label={t("common.search")}
          className="rounded-md border border-gray-300 px-3 py-1.5"
        />
        <button type="submit" className="rounded-md border border-gray-300 px-3 py-1.5">
          {t("common.search")}
        </button>
      </form>
      {entries.length === 0 ? (
        <EmptyState title={t("fin.empty")} description={t("fin.emptyDesc")} />
      ) : (
        <Table
          head={[
            t("fin.reference"),
            t("fin.date"),
            t("fin.client"),
            t("fin.line"),
            t("fin.descriptionField"),
            t("fin.gross"),
            t("fin.commission"),
            t("fin.partnerShare"),
            "",
          ]}
        >
          {entries.map((e) => (
            <tr key={e.id}>
              <Td>
                <span className="font-mono">{e.reference}</span>
                {e.kind !== "CHARGE" && (
                  <span className="ml-2">
                    <Badge tone={e.kind === "REVERSAL" ? "red" : "yellow"}>{t(`fin.kinds.${e.kind}`)}</Badge>
                  </span>
                )}
                {e.reverses && (
                  <p className="text-xs text-gray-500">{t("fin.reverses", { ref: e.reverses.reference })}</p>
                )}
                {e.reversedBy && (
                  <p className="text-xs text-gray-500">{t("fin.reversedBy", { ref: e.reversedBy.reference })}</p>
                )}
              </Td>
              <Td className="text-xs text-gray-600">{formatDateTime(e.occurredAt, locale)}</Td>
              <Td>{e.organization.name}</Td>
              <Td>{t(`fin.lines.${e.businessLine}`)}</Td>
              <Td>
                {e.description}
                {e.carrierOrganization && (
                  <p className="text-xs text-gray-500">
                    {t("fin.carrier")}: {e.carrierOrganization.name} ·{" "}
                    {formatMoney(e.carrierAmount.toString(), e.currency, locale)}
                  </p>
                )}
                {e.partnerOrganization && (
                  <p className="text-xs text-gray-500">
                    {t("fin.partner")}: {e.partnerOrganization.name}
                  </p>
                )}
                {e.reason && <p className="text-xs text-gray-500">{e.reason}</p>}
              </Td>
              <Td className="whitespace-nowrap">{formatMoney(e.grossAmount.toString(), e.currency, locale)}</Td>
              <Td className="whitespace-nowrap">{formatMoney(e.platformAmount.toString(), e.currency, locale)}</Td>
              <Td className="whitespace-nowrap">{formatMoney(e.partnerAmount.toString(), e.currency, locale)}</Td>
              <Td>{e.kind !== "REVERSAL" && !e.reversedBy && <ReverseEntryForm entryId={e.id} />}</Td>
            </tr>
          ))}
        </Table>
      )}
      <Card className="mt-8">
        <h2 className="text-navy-900 mb-1 font-semibold">{t("fin.referrals.title")}</h2>
        <p className="mb-4 text-sm text-gray-600">{t("fin.referrals.desc")}</p>
        <ReferralForm />
        {referrals.length > 0 && (
          <ul className="mt-6 space-y-2 text-sm">
            {referrals.map((r) => {
              const active = r.startsAt <= now && (!r.endsAt || r.endsAt > now);
              return (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-3">
                  <span>
                    {r.client.name} → {r.partner.name} · {formatDateTime(r.startsAt, locale)}
                    {r.endsAt && ` – ${formatDateTime(r.endsAt, locale)}`}{" "}
                    <Badge tone={active ? "green" : "gray"}>
                      {t(active ? "fin.referrals.active" : "fin.referrals.ended")}
                    </Badge>
                  </span>
                  {active && (
                    <TransitionButtons
                      action={endReferralAction}
                      fields={{ id: r.id }}
                      transitions={["end"]}
                      labelPrefix="fin.referrals.transition"
                      danger={["end"]}
                      size="sm"
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </>
  );
}
