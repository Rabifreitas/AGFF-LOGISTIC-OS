import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { Badge, Card, EmptyState, PageHeader, Table, Td } from "@/components/ui";
import { formatDateTime } from "@/lib/utils";
import { formatMoney } from "@/modules/fin/format";
import { listOrganizationLedger } from "@/modules/fin/services/ledger.service";
import { hasPermission } from "@/modules/iam/rbac";
import { requirePagePermission } from "@/modules/iam/session-context";

export async function generateMetadata() {
  const t = await getTranslations("nav");
  return { title: t("finance") };
}

export default async function FinancePage() {
  const ctx = await requirePagePermission("fin.ledger.read");
  const t = await getTranslations();
  const locale = await getLocale();
  const canSeeShipments = hasPermission(ctx, "tms.shipments.read");
  const { entries, totals } = await listOrganizationLedger(ctx);

  return (
    <>
      <PageHeader title={t("fin.title")} description={t("fin.desc")} />
      <p className="mb-6 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        {t("fin.noMoneyMoves")}
      </p>
      {totals.length > 0 && (
        <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {totals.map((s) => (
            <Card key={`${s.perspective}-${s.businessLine}-${s.currency}`}>
              <p className="text-xs text-gray-500">
                {t(`fin.perspectives.${s.perspective}`)} · {t(`fin.lines.${s.businessLine}`)}
              </p>
              <p className="text-navy-900 mt-1 text-xl font-semibold">{formatMoney(s.amount, s.currency, locale)}</p>
            </Card>
          ))}
        </div>
      )}
      {entries.length === 0 ? (
        <EmptyState title={t("fin.empty")} description={t("fin.emptyDesc")} />
      ) : (
        <Table
          head={[
            t("fin.reference"),
            t("fin.date"),
            t("fin.perspective"),
            t("fin.line"),
            t("fin.descriptionField"),
            t("fin.counterparty"),
            t("fin.amount"),
            t("fin.commission"),
          ]}
        >
          {entries.map((e) => (
            <tr key={e.key}>
              <Td>
                <span className="font-mono">{e.reference}</span>
                {e.kind !== "CHARGE" && (
                  <span className="ml-2">
                    <Badge tone={e.kind === "REVERSAL" ? "red" : "yellow"}>{t(`fin.kinds.${e.kind}`)}</Badge>
                  </span>
                )}
                {e.reverses && <p className="text-xs text-gray-500">{t("fin.reverses", { ref: e.reverses })}</p>}
              </Td>
              <Td className="text-xs text-gray-600">{formatDateTime(e.occurredAt, locale)}</Td>
              <Td>{t(`fin.perspectives.${e.perspective}`)}</Td>
              <Td>{t(`fin.lines.${e.businessLine}`)}</Td>
              <Td>
                {e.description ?? "—"}
                {e.shipmentId && canSeeShipments && e.perspective === "CLIENT" && (
                  <Link href={`/app/shipments/${e.shipmentId}`} className="ml-2 text-xs hover:underline">
                    {t("fin.viewShipment")}
                  </Link>
                )}
                {e.reason && <p className="text-xs text-gray-500">{e.reason}</p>}
              </Td>
              <Td>{e.counterparty ?? "—"}</Td>
              <Td className="font-medium whitespace-nowrap">{formatMoney(e.amount, e.currency, locale)}</Td>
              <Td className="whitespace-nowrap">
                {e.commission ? formatMoney(e.commission, e.currency, locale) : "—"}
              </Td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}
