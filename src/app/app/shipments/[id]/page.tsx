import { getLocale, getTranslations } from "next-intl/server";
import { directUploadPrefix } from "@/lib/storage";
import Link from "next/link";
import { notFound } from "next/navigation";
import { TransitionButtons } from "@/components/transition-buttons";
import { Badge, Card, PageHeader, Table, Td, statusTone } from "@/components/ui";
import { isAppError } from "@/lib/errors";
import { listDocuments } from "@/modules/dms/services/document.service";
import { formatDateTime, toLocalDateTimeInput } from "@/lib/utils";
import { hasPermission } from "@/modules/iam/rbac";
import { requirePagePermission } from "@/modules/iam/session-context";
import { itemRowAction, legRowAction, stopRowAction, transitionShipmentAction } from "@/modules/shp/actions";
import { getShipment } from "@/modules/shp/services/shipment.service";
import {
  REASON_REQUIRED_TRANSITIONS,
  TRACKABLE_SHIPMENT_STATUSES,
  availableShipmentTransitions,
  isShipmentEditable,
} from "@/modules/shp/shipment-status";
import { availableIncidentTransitions } from "@/modules/trk/incident-status";
import { transitionIncidentAction } from "@/modules/trk/actions";
import { DocumentForm } from "../../documents/forms";
import { PublishAuctionForm } from "../../auctions/forms";
import { ProofForm } from "../../operations/forms";
import { IncidentForm, ItemForm, LegForm, ShipmentForm, StopForm, TrackingEventForm } from "../forms";
import { canRecordProof } from "@/modules/ops/proof-rules";
import { shipmentFormOptions } from "../options";

export default async function ShipmentPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requirePagePermission("tms.shipments.read");
  const { id } = await params;
  const t = await getTranslations();
  const locale = await getLocale();
  const s = await getShipment(ctx, id).catch((e) => {
    if (isAppError(e) && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const canManage = hasPermission(ctx, "tms.shipments.manage");
  const editable = canManage && isShipmentEditable(s.status);
  const canTrack = hasPermission(ctx, "trk.events.create") && TRACKABLE_SHIPMENT_STATUSES.includes(s.status);
  const canSeeEvents = hasPermission(ctx, "trk.events.read");
  const canSeeIncidents = hasPermission(ctx, "incidents.read");
  const canManageIncidents = hasPermission(ctx, "incidents.manage");
  const canSeeDocuments = hasPermission(ctx, "dms.documents.read");
  const canManageDocuments = hasPermission(ctx, "dms.documents.manage");
  const documents = canSeeDocuments ? await listDocuments(ctx, { shipmentId: s.id }) : [];
  const options = editable ? await shipmentFormOptions(ctx, [s.customerPartnerId, s.carrierPartnerId]) : null;
  const totalWeight = s.items.reduce((a, i) => a + Number(i.weightKg ?? 0), 0);
  const totalVolume = s.items.reduce((a, i) => a + Number(i.volumeM3 ?? 0), 0);
  const back = `/app/shipments/${s.id}`;
  const proofKinds = hasPermission(ctx, "tms.proofs.create")
    ? (["PICKUP", "DELIVERY"] as const).filter((k) => canRecordProof(k, s.status))
    : [];

  const summary: [string, string][] = [
    [t("shp.mode"), t(`shp.modes.${s.mode}`)],
    [t("shp.incoterm"), s.incoterm ?? t("common.none")],
    [t("shp.customer"), s.customerPartner?.name ?? t("common.none")],
    [t("shp.carrier"), s.carrierPartner?.name ?? t("common.none")],
    [t("shp.costCenter"), s.costCenter ? `${s.costCenter.code} — ${s.costCenter.name}` : t("common.none")],
    [t("shp.plannedPickupAt"), formatDateTime(s.plannedPickupAt, locale)],
    [t("shp.plannedDeliveryAt"), formatDateTime(s.plannedDeliveryAt, locale)],
    [
      t("shp.declaredValue"),
      s.declaredValue ? `${Number(s.declaredValue).toLocaleString(locale)} ${s.currency}` : t("common.none"),
    ],
  ];

  return (
    <>
      <Link href="/app/shipments" className="text-sm text-gray-600 hover:underline">
        ← {t("common.back")}
      </Link>
      <PageHeader
        title={s.reference}
        description={`${t("shp.createdAt")} ${formatDateTime(s.createdAt, locale)}`}
        actions={<Badge tone={statusTone(s.status)}>{t(`status.${s.status}`)}</Badge>}
      />
      {s.operation && hasPermission(ctx, "tms.operations.read") && (
        <p className="-mt-4 mb-6 text-sm text-gray-600">
          {t("ops.operation")}:{" "}
          <Link href={`/app/operations/${s.operation.id}`} className="font-mono hover:underline">
            {s.operation.reference}
          </Link>{" "}
          · {s.operation.title}
        </p>
      )}
      {s.status === "REQUESTED" && hasPermission(ctx, "mkt.auctions.manage") && (
        <Card className="mb-6 border-amber-300">
          <h2 className="text-navy-900 font-semibold">{t("mkt.publishTitle")}</h2>
          <p className="mb-4 text-sm text-gray-600">{t("mkt.publishDesc")}</p>
          <PublishAuctionForm
            shipmentId={s.id}
            mode={s.mode}
            services={s.services}
            defaultClosesAt={toLocalDateTimeInput(new Date(Date.now() + 48 * 3_600_000)) ?? ""}
          />
        </Card>
      )}
      {canManage && (
        <div className="mb-6">
          <TransitionButtons
            action={transitionShipmentAction}
            fields={{ id: s.id }}
            transitions={availableShipmentTransitions(s.status, s.resumeStatus)}
            labelPrefix="shp.transition"
            danger={["cancel", "reportException", "dispute"]}
            reasonFor={[...REASON_REQUIRED_TRANSITIONS]}
          />
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <h2 className="text-navy-900 mb-4 font-semibold">{t("common.details")}</h2>
            {options ? (
              <ShipmentForm
                {...options}
                shipment={{
                  id: s.id,
                  mode: s.mode,
                  incoterm: s.incoterm,
                  customerPartnerId: s.customerPartnerId,
                  carrierPartnerId: s.carrierPartnerId,
                  costCenterId: s.costCenterId,
                  plannedPickupAt: toLocalDateTimeInput(s.plannedPickupAt),
                  plannedDeliveryAt: toLocalDateTimeInput(s.plannedDeliveryAt),
                  currency: s.currency,
                  declaredValue: s.declaredValue?.toString() ?? null,
                  notes: s.notes,
                  services: s.services,
                }}
              />
            ) : (
              <>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                  {summary.map(([k, v]) => (
                    <div key={k} className="contents">
                      <dt className="text-gray-500">{k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
                {s.services.length > 0 && (
                  <div className="mt-4 flex flex-wrap gap-1">
                    {s.services.map((v) => (
                      <Badge key={v} tone="gray">
                        {t(`shp.services.${v}`)}
                      </Badge>
                    ))}
                  </div>
                )}
                {s.notes && <p className="mt-4 text-sm whitespace-pre-line text-gray-700">{s.notes}</p>}
                {canManage && <p className="mt-4 text-xs text-gray-500">{t("shp.lockedHint")}</p>}
              </>
            )}
          </Card>

          <Card>
            <h2 className="text-navy-900 mb-4 font-semibold">{t("shp.stops")}</h2>
            {s.stops.length === 0 ? (
              <p className="mb-4 text-sm text-gray-500">{t("shp.noStops")}</p>
            ) : (
              <div className="mb-4">
                <Table
                  head={[
                    t("shp.sequence"),
                    t("common.type"),
                    t("shp.address"),
                    t("shp.plannedAt"),
                    editable ? "" : null,
                  ].filter((h) => h !== null)}
                >
                  {s.stops.map((st, i) => (
                    <tr key={st.id}>
                      <Td>{i + 1}</Td>
                      <Td>{t(`shp.stopType.${st.type}`)}</Td>
                      <Td>
                        {st.name && <span className="font-medium">{st.name} · </span>}
                        {st.address}
                        {st.city && `, ${st.city}`} ({st.country})
                      </Td>
                      <Td className="text-xs text-gray-600">{formatDateTime(st.plannedAt, locale)}</Td>
                      {editable && (
                        <Td>
                          <TransitionButtons
                            action={stopRowAction}
                            fields={{ id: st.id, shipmentId: s.id }}
                            transitions={[
                              ...(i > 0 ? ["up"] : []),
                              ...(i < s.stops.length - 1 ? ["down"] : []),
                              "remove",
                            ]}
                            labelPrefix="common"
                            danger={["remove"]}
                            size="sm"
                          />
                        </Td>
                      )}
                    </tr>
                  ))}
                </Table>
              </div>
            )}
            {editable && <StopForm shipmentId={s.id} />}
          </Card>

          <Card>
            <h2 className="text-navy-900 mb-1 font-semibold">{t("shp.legs")}</h2>
            <p className="mb-4 text-xs text-gray-500">{t("shp.legsHint")}</p>
            {s.legs.length === 0 ? (
              <p className="mb-4 text-sm text-gray-500">{t("shp.noLegs")}</p>
            ) : (
              <div className="mb-4">
                <Table
                  head={[
                    t("shp.sequence"),
                    t("shp.mode"),
                    t("shp.route"),
                    t("shp.carrier"),
                    t("shp.legReferences"),
                    editable ? "" : null,
                  ].filter((h) => h !== null)}
                >
                  {s.legs.map((leg, i) => (
                    <tr key={leg.id}>
                      <Td>{i + 1}</Td>
                      <Td>
                        {t(`shp.modes.${leg.mode}`)}
                        {leg.equipmentType && <div className="text-xs text-gray-500">{leg.equipmentType}</div>}
                      </Td>
                      <Td>
                        {leg.origin} → {leg.destination}
                        <div className="text-xs text-gray-500">
                          {formatDateTime(leg.plannedDepartureAt, locale)} →{" "}
                          {formatDateTime(leg.plannedArrivalAt, locale)}
                        </div>
                      </Td>
                      <Td>{leg.carrierPartner?.name ?? t("common.none")}</Td>
                      <Td className="text-xs text-gray-600">
                        {[
                          leg.vehiclePlate,
                          leg.vesselName && `${leg.vesselName}${leg.voyageNumber ? ` / ${leg.voyageNumber}` : ""}`,
                          leg.flightNumber,
                          leg.transportDocNumber && `${t("shp.transportDocNumber")}: ${leg.transportDocNumber}`,
                        ]
                          .filter(Boolean)
                          .join(" · ") || t("common.none")}
                      </Td>
                      {editable && (
                        <Td>
                          <TransitionButtons
                            action={legRowAction}
                            fields={{ id: leg.id, shipmentId: s.id }}
                            transitions={["remove"]}
                            labelPrefix="common"
                            danger={["remove"]}
                            size="sm"
                          />
                        </Td>
                      )}
                    </tr>
                  ))}
                </Table>
              </div>
            )}
            {editable && options && <LegForm shipmentId={s.id} shipmentMode={s.mode} carriers={options.carriers} />}
          </Card>

          <Card>
            <div className="mb-4 flex items-baseline justify-between">
              <h2 className="text-navy-900 font-semibold">{t("shp.items")}</h2>
              {s.items.length > 0 && (
                <span className="text-xs text-gray-600">
                  {t("shp.totals", {
                    weight: totalWeight.toLocaleString(locale),
                    volume: totalVolume.toLocaleString(locale),
                  })}
                </span>
              )}
            </div>
            {s.items.length === 0 ? (
              <p className="mb-4 text-sm text-gray-500">{t("shp.noItems")}</p>
            ) : (
              <div className="mb-4">
                <Table
                  head={[
                    t("shp.description"),
                    t("shp.quantity"),
                    t("shp.weightKg"),
                    t("shp.volumeM3"),
                    t("shp.hsCode"),
                    t("shp.cargoType"),
                    editable ? "" : null,
                  ].filter((h) => h !== null)}
                >
                  {s.items.map((it) => (
                    <tr key={it.id}>
                      <Td>
                        {it.description}
                        {it.dangerousGoods && (
                          <span className="ml-2">
                            <Badge tone="red">{t("shp.dangerousGoods")}</Badge>
                          </span>
                        )}
                      </Td>
                      <Td>
                        {Number(it.quantity).toLocaleString(locale)} {it.unit}
                      </Td>
                      <Td>{it.weightKg ? Number(it.weightKg).toLocaleString(locale) : t("common.none")}</Td>
                      <Td>{it.volumeM3 ? Number(it.volumeM3).toLocaleString(locale) : t("common.none")}</Td>
                      <Td>{it.hsCode ?? t("common.none")}</Td>
                      <Td className="text-xs">
                        {t(`shp.cargoTypes.${it.cargoType}`)}
                        <div className="text-gray-500">
                          {[
                            it.containerNumber &&
                              `${it.containerNumber}${it.containerType ? ` (${it.containerType})` : ""}`,
                            it.sealNumber && `${t("shp.sealNumber")}: ${it.sealNumber}`,
                            it.unNumber &&
                              `${it.unNumber}${it.imoClass ? ` · ${t("shp.imoClass")} ${it.imoClass}` : ""}`,
                            (it.tempMinC !== null || it.tempMaxC !== null) &&
                              `${it.tempMinC?.toString() ?? "…"} / ${it.tempMaxC?.toString() ?? "…"} °C`,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </div>
                      </Td>
                      {editable && (
                        <Td>
                          <TransitionButtons
                            action={itemRowAction}
                            fields={{ id: it.id, shipmentId: s.id }}
                            transitions={["remove"]}
                            labelPrefix="common"
                            danger={["remove"]}
                            size="sm"
                          />
                        </Td>
                      )}
                    </tr>
                  ))}
                </Table>
              </div>
            )}
            {editable && <ItemForm shipmentId={s.id} />}
          </Card>
        </div>

        <div className="space-y-6">
          {canSeeEvents && (
            <Card>
              <h2 className="text-navy-900 mb-4 font-semibold">{t("trk.timeline")}</h2>
              {canTrack && (
                <div className="mb-6">
                  <TrackingEventForm shipmentId={s.id} />
                </div>
              )}
              {s.trackingEvents.length === 0 ? (
                <p className="text-sm text-gray-500">{t("trk.empty")}</p>
              ) : (
                <ol className="border-gold-500 space-y-4 border-l-2 pl-4">
                  {s.trackingEvents.map((e) => (
                    <li key={e.id}>
                      <p className="text-navy-900 text-sm font-medium">
                        {t.has(`trk.codes.${e.code}`) ? t(`trk.codes.${e.code}`) : e.code}
                      </p>
                      <p className="text-xs text-gray-500">{formatDateTime(e.occurredAt, locale)}</p>
                      {e.description && <p className="mt-1 text-sm text-gray-700">{e.description}</p>}
                    </li>
                  ))}
                </ol>
              )}
            </Card>
          )}

          <Card>
            <h2 className="text-navy-900 mb-1 font-semibold">{t("ops.proofs.title")}</h2>
            <p className="mb-4 text-xs text-gray-500">{t("ops.proofs.immutable")}</p>
            {s.proofs.length === 0 ? (
              <p className="mb-4 text-sm text-gray-500">{t("ops.proofs.empty")}</p>
            ) : (
              <ul className="mb-4 space-y-3">
                {s.proofs.map((p) => (
                  <li key={p.id} className="rounded-md border border-gray-200 p-3 text-sm">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{t(`ops.proofs.kinds.${p.kind}`)}</span>
                      <Badge tone="gray">
                        {t.has(`ops.proofs.sources.${p.source}`) ? t(`ops.proofs.sources.${p.source}`) : p.source}
                      </Badge>
                    </div>
                    <p className="text-xs text-gray-500">{formatDateTime(p.occurredAt, locale)}</p>
                    {p.recipientName && <p>{p.recipientName}</p>}
                    {p.recipientCodeVerified && (
                      <p className="text-xs text-green-800">{t("ops.proofs.codeVerified")}</p>
                    )}
                    {p.signatureDataUrl && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={p.signatureDataUrl} alt={t("ops.proofs.signature")} className="mt-1 h-16 bg-white" />
                    )}
                    {!canSeeDocuments ? (
                      p.photoDocumentId && <p className="text-xs text-gray-500">{t("ops.proofs.photoAttached")}</p>
                    ) : p.photoDocumentId && p.photoVersion ? (
                      <a
                        href={`/api/documents/${p.photoDocumentId}/versions/${p.photoVersion.version}`}
                        className="text-navy-900 block text-xs hover:underline"
                        title={p.photoVersion.checksumSha256}
                      >
                        {t("ops.proofs.photoVersion", {
                          version: p.photoVersion.version,
                          file: p.photoVersion.fileName,
                        })}
                      </a>
                    ) : (
                      p.photoDocumentId && (
                        <Link
                          href={`/app/documents/${p.photoDocumentId}`}
                          className="text-navy-900 text-xs hover:underline"
                        >
                          {t("ops.proofs.photo")}
                        </Link>
                      )
                    )}
                    {p.latitude && p.longitude && (
                      <p className="text-xs text-gray-500">
                        {p.latitude.toString()}, {p.longitude.toString()}
                      </p>
                    )}
                    {p.notes && <p className="text-xs text-gray-700">{t.has(p.notes) ? t(p.notes) : p.notes}</p>}
                    {p.supersedesId && <p className="text-xs text-amber-700">{t("ops.proofs.correction")}</p>}
                    <p className="mt-1 truncate font-mono text-[10px] text-gray-400" title={p.contentHash}>
                      {t("ops.proofs.hash")} {p.contentHash}
                    </p>
                  </li>
                ))}
              </ul>
            )}
            {proofKinds.length > 0 && (
              <ProofForm
                shipmentId={s.id}
                kinds={[...proofKinds]}
                photos={documents.map((d) => ({ value: d.id, label: d.title }))}
                proofs={s.proofs.map((p) => ({
                  value: p.id,
                  label: `${t(`ops.proofs.kinds.${p.kind}`)} · ${formatDateTime(p.occurredAt, locale)}`,
                }))}
              />
            )}
          </Card>

          {canSeeDocuments && (
            <Card>
              <h2 className="text-navy-900 mb-4 font-semibold">{t("dms.title")}</h2>
              {documents.length === 0 ? (
                <p className="mb-4 text-sm text-gray-500">{t("dms.empty")}</p>
              ) : (
                <ul className="mb-4 space-y-2">
                  {documents.map((d) => (
                    <li key={d.id} className="flex items-center justify-between gap-2 text-sm">
                      <Link href={`/app/documents/${d.id}`} className="text-navy-900 hover:underline">
                        {d.title}
                      </Link>
                      <Badge tone={statusTone(d.status)}>{t(`status.${d.status}`)}</Badge>
                    </li>
                  ))}
                </ul>
              )}
              {canManageDocuments && (
                <DocumentForm shipmentId={s.id} back={back} uploadPrefix={directUploadPrefix(ctx.organizationId)} />
              )}
            </Card>
          )}

          {canSeeIncidents && (
            <Card>
              <h2 className="text-navy-900 mb-4 font-semibold">{t("incidents.title")}</h2>
              {s.incidents.length === 0 ? (
                <p className="mb-4 text-sm text-gray-500">{t("incidents.empty")}</p>
              ) : (
                <ul className="mb-4 space-y-3">
                  {s.incidents.map((inc) => (
                    <li key={inc.id} className="rounded-md border border-gray-200 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-medium">{inc.title}</span>
                        <Badge tone={statusTone(inc.status)}>{t(`status.${inc.status}`)}</Badge>
                      </div>
                      <p className="mb-2 text-xs text-gray-500">
                        {t(`incidents.severities.${inc.severity}`)} · {formatDateTime(inc.createdAt, locale)}
                      </p>
                      {inc.resolution && <p className="mb-2 text-sm text-gray-700">{inc.resolution}</p>}
                      {canManageIncidents && (
                        <TransitionButtons
                          action={transitionIncidentAction}
                          fields={{ id: inc.id, back }}
                          transitions={availableIncidentTransitions(inc.status)}
                          labelPrefix="incidents.transition"
                          reasonFor={["resolve"]}
                          size="sm"
                        />
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {canManageIncidents && <IncidentForm shipmentId={s.id} />}
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
