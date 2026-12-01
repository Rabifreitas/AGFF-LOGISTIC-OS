import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { TransitionButtons } from "@/components/transition-buttons";
import { Badge, Card, EmptyState, PageHeader, Table, Td, statusTone } from "@/components/ui";
import { formatDateTime } from "@/lib/utils";
import { hasPermission } from "@/modules/iam/rbac";
import { requirePagePermission } from "@/modules/iam/session-context";
import { partyAction } from "@/modules/ops/actions";
import { listOperations } from "@/modules/ops/services/operation.service";
import { OperationForm } from "./forms";

export async function generateMetadata() {
  const t = await getTranslations("nav");
  return { title: t("operations") };
}

export default async function OperationsPage() {
  const ctx = await requirePagePermission("tms.operations.read");
  const t = await getTranslations();
  const locale = await getLocale();
  const canManage = hasPermission(ctx, "tms.operations.manage");
  const { own, shared, invitations } = await listOperations(ctx);

  return (
    <>
      <PageHeader title={t("ops.title")} description={t("ops.desc")} />
      {invitations.length > 0 && (
        <Card className="mb-6 border-amber-300">
          <h2 className="text-navy-900 mb-4 font-semibold">{t("ops.invitations")}</h2>
          <ul className="space-y-3">
            {invitations.map((inv) => (
              <li key={inv.id} className="flex flex-wrap items-center justify-between gap-3 text-sm">
                <span>
                  <span className="font-mono">{inv.operation.reference}</span> · {inv.operation.title} ·{" "}
                  {inv.operation.organization.name} · {t(`ops.roles.${inv.role}`)}
                </span>
                {canManage && (
                  <TransitionButtons
                    action={partyAction}
                    fields={{ id: inv.id, back: "/app/operations" }}
                    transitions={["accept", "decline"]}
                    labelPrefix="ops.partyTransition"
                    danger={["decline"]}
                    size="sm"
                  />
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {canManage && (
        <Card className="mb-6">
          <h2 className="text-navy-900 mb-4 font-semibold">{t("ops.new")}</h2>
          <OperationForm />
        </Card>
      )}
      <h2 className="text-navy-900 mb-3 font-semibold">{t("ops.own")}</h2>
      {own.length === 0 ? (
        <EmptyState title={t("ops.empty")} description={t("ops.emptyDesc")} />
      ) : (
        <Table
          head={[
            t("shp.reference"),
            t("ops.titleField"),
            t("ops.shipments"),
            t("ops.parties"),
            t("shp.createdAt"),
            t("common.status"),
          ]}
        >
          {own.map((op) => (
            <tr key={op.id}>
              <Td>
                <Link href={`/app/operations/${op.id}`} className="font-mono hover:underline">
                  {op.reference}
                </Link>
              </Td>
              <Td>{op.title}</Td>
              <Td>{op._count.shipments}</Td>
              <Td>{op._count.parties}</Td>
              <Td className="text-xs text-gray-600">{formatDateTime(op.createdAt, locale)}</Td>
              <Td>
                <Badge tone={statusTone(op.status)}>{t(`ops.statuses.${op.status}`)}</Badge>
              </Td>
            </tr>
          ))}
        </Table>
      )}
      {shared.length > 0 && (
        <>
          <h2 className="text-navy-900 mt-8 mb-3 font-semibold">{t("ops.shared")}</h2>
          <Table
            head={[t("shp.reference"), t("ops.titleField"), t("ops.owner"), t("ops.partyRole"), t("common.status")]}
          >
            {shared.map((m) => (
              <tr key={m.id}>
                <Td>
                  <Link href={`/app/operations/${m.operation.id}`} className="font-mono hover:underline">
                    {m.operation.reference}
                  </Link>
                </Td>
                <Td>{m.operation.title}</Td>
                <Td>{m.operation.organization.name}</Td>
                <Td>{t(`ops.roles.${m.role}`)}</Td>
                <Td>
                  <Badge tone={statusTone(m.operation.status)}>{t(`ops.statuses.${m.operation.status}`)}</Badge>
                </Td>
              </tr>
            ))}
          </Table>
        </>
      )}
    </>
  );
}
