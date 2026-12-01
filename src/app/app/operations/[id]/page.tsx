import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { TransitionButtons } from "@/components/transition-buttons";
import { Badge, Card, PageHeader, Table, Td, statusTone } from "@/components/ui";
import { isAppError } from "@/lib/errors";
import { formatDateTime } from "@/lib/utils";
import { hasPermission } from "@/modules/iam/rbac";
import { requirePagePermission } from "@/modules/iam/session-context";
import { detachShipmentAction, partyAction, transitionOperationAction } from "@/modules/ops/actions";
import { getOperation } from "@/modules/ops/services/operation.service";
import { FINAL_SHIPMENT_STATUSES } from "@/modules/shp/shipment-status";
import { tenantDb } from "@/modules/tenancy/tenant-db";
import { AttachShipmentForm, InvitePartyForm } from "../forms";

export default async function OperationPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requirePagePermission("tms.operations.read");
  const { id } = await params;
  const t = await getTranslations();
  const locale = await getLocale();
  const {
    access,
    operation: op,
    ownerName,
  } = await getOperation(ctx, id).catch((e) => {
    if (isAppError(e) && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const isOwner = access === "OWNER";
  const canManage = isOwner && op.status === "OPEN" && hasPermission(ctx, "tms.operations.manage");
  // Retirar acesso continua possível depois de a operação terminar.
  const canRevoke = isOwner && hasPermission(ctx, "tms.operations.manage");
  const canManageShipments = canManage && hasPermission(ctx, "tms.shipments.manage");
  const back = `/app/operations/${op.id}`;
  const hasActiveShipments = op.shipments.some((s) => !["DELIVERED", "CLOSED", "CANCELLED"].includes(s.status));
  // Com expedições activas não se conclui; cancelar retira-as da operação, o que exige gerir expedições.
  const operationTransitions = !hasActiveShipments
    ? ["complete", "cancel"]
    : hasPermission(ctx, "tms.shipments.manage")
      ? ["cancel"]
      : [];
  const candidates = canManageShipments
    ? await tenantDb(ctx.organizationId).shipment.findMany({
        where: { operationId: null, status: { notIn: [...FINAL_SHIPMENT_STATUSES] } },
        select: { id: true, reference: true },
        orderBy: { createdAt: "desc" },
        take: 200,
      })
    : [];

  return (
    <>
      <Link href="/app/operations" className="text-sm text-gray-600 hover:underline">
        ← {t("common.back")}
      </Link>
      <PageHeader
        title={`${op.reference} · ${op.title}`}
        description={isOwner ? (op.description ?? undefined) : t("ops.sharedBy", { org: ownerName ?? "" })}
        actions={<Badge tone={statusTone(op.status)}>{t(`ops.statuses.${op.status}`)}</Badge>}
      />
      {canManage && operationTransitions.length > 0 && (
        <div className="mb-6">
          <TransitionButtons
            action={transitionOperationAction}
            fields={{ id: op.id }}
            transitions={operationTransitions}
            labelPrefix="ops.transition"
            danger={["cancel"]}
          />
        </div>
      )}
      {!isOwner && <p className="mb-6 text-sm text-gray-600">{t("ops.readOnly")}</p>}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <h2 className="text-navy-900 mb-4 font-semibold">{t("ops.shipments")}</h2>
          {op.shipments.length === 0 ? (
            <p className="mb-4 text-sm text-gray-500">{t("ops.noShipments")}</p>
          ) : (
            <Table
              head={[
                t("shp.reference"),
                t("shp.mode"),
                t("shp.plannedDeliveryAt"),
                t("common.status"),
                canManageShipments ? t("common.actions") : null,
              ].filter((h) => h !== null)}
            >
              {op.shipments.map((s) => (
                <tr key={s.id}>
                  <Td>
                    {isOwner ? (
                      <Link href={`/app/shipments/${s.id}`} className="font-mono hover:underline">
                        {s.reference}
                      </Link>
                    ) : (
                      <span className="font-mono">{s.reference}</span>
                    )}
                  </Td>
                  <Td>{t(`shp.modes.${s.mode}`)}</Td>
                  <Td className="text-xs text-gray-600">{formatDateTime(s.plannedDeliveryAt, locale)}</Td>
                  <Td>
                    <Badge tone={statusTone(s.status)}>{t(`status.${s.status}`)}</Badge>
                  </Td>
                  {canManageShipments && (
                    <Td>
                      <TransitionButtons
                        action={detachShipmentAction}
                        fields={{ id: op.id, shipmentId: s.id }}
                        transitions={["detach"]}
                        labelPrefix="ops.transition"
                        danger={["detach"]}
                        size="sm"
                      />
                    </Td>
                  )}
                </tr>
              ))}
            </Table>
          )}
          {canManageShipments && candidates.length > 0 && (
            <div className="mt-4">
              <AttachShipmentForm
                operationId={op.id}
                shipments={candidates.map((s) => ({ value: s.id, label: s.reference }))}
              />
            </div>
          )}
        </Card>

        <Card>
          <h2 className="text-navy-900 mb-4 font-semibold">{t("ops.parties")}</h2>
          {op.parties.length === 0 ? (
            <p className="mb-4 text-sm text-gray-500">{t("ops.noParties")}</p>
          ) : (
            <ul className="mb-4 space-y-3 text-sm">
              {op.parties.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <span className="font-medium">{p.partyOrganization.name}</span> · {t(`ops.roles.${p.role}`)}
                  </span>
                  <span className="flex items-center gap-2">
                    <Badge tone={statusTone(p.status)}>{t(`ops.partyStatuses.${p.status}`)}</Badge>
                    {canRevoke && (p.status === "INVITED" || p.status === "ACCEPTED") && (
                      <TransitionButtons
                        action={partyAction}
                        fields={{ id: p.id, back }}
                        transitions={["revoke"]}
                        labelPrefix="ops.partyTransition"
                        danger={["revoke"]}
                        size="sm"
                      />
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {canManage && <InvitePartyForm operationId={op.id} />}
          {canManage && <p className="mt-3 text-xs text-gray-500">{t("ops.inviteHint")}</p>}
        </Card>
      </div>
    </>
  );
}
