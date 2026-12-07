import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { FleetMap } from "@/components/map/fleet-map";
import { TransitionButtons } from "@/components/transition-buttons";
import { Badge, Card, EmptyState, PageHeader, Table, Td, statusTone } from "@/components/ui";
import { formatDateTime } from "@/lib/utils";
import { hasPermission } from "@/modules/iam/rbac";
import { requirePagePermission } from "@/modules/iam/session-context";
import { alertAction, alertRuleAction, geofenceAction } from "@/modules/tel/actions";
import { listAlertRules, listAlerts, listDevices, listGeofences } from "@/modules/tel/services/telemetry.service";
import { AlertRuleForm, GeofenceForm, RegisterDeviceForm } from "./forms";

export async function generateMetadata() {
  const t = await getTranslations("nav");
  return { title: t("telemetry") };
}

const ONLINE_MS = 10 * 60_000;

export default async function TelemetryPage() {
  const ctx = await requirePagePermission("tel.devices.read");
  const t = await getTranslations();
  const locale = await getLocale();
  const canManageDevices = hasPermission(ctx, "tel.devices.manage");
  const canManageFences = hasPermission(ctx, "tel.geofences.manage");
  const canReadAlerts = hasPermission(ctx, "tel.alerts.read");
  const canManageAlerts = hasPermission(ctx, "tel.alerts.manage");
  const [devices, fences, rules, alerts] = await Promise.all([
    listDevices(ctx),
    listGeofences(ctx),
    listAlertRules(ctx),
    canReadAlerts ? listAlerts(ctx) : Promise.resolve([]),
  ]);
  const now = Date.now();
  const online = (d: (typeof devices)[number]) =>
    d.status === "ACTIVE" && !!d.lastSeenAt && now - d.lastSeenAt.getTime() < ONLINE_MS;
  const mapDevices = devices
    .filter((d) => d.status === "ACTIVE" && d.lastLatitude && d.lastLongitude)
    .map((d) => ({
      id: d.id,
      lat: Number(d.lastLatitude),
      lng: Number(d.lastLongitude),
      online: online(d),
      label: `${d.name}${d.bindings[0] ? ` · ${d.bindings[0].vehicle.plate}` : ""}`,
    }));
  const mapFences = fences
    .filter((f) => f.active)
    .map((f) => ({
      id: f.id,
      lat: Number(f.centerLat),
      lng: Number(f.centerLng),
      radiusM: f.radiusM,
      name: f.name,
      active: f.active,
    }));

  return (
    <>
      <PageHeader title={t("tel.title")} description={t("tel.desc")} />
      <Card className="mb-6 p-0">
        <FleetMap devices={mapDevices} fences={mapFences} className="h-96 w-full rounded-lg" />
      </Card>

      {canReadAlerts && (
        <section className="mb-8">
          <h2 className="text-navy-900 mb-3 text-lg font-semibold">{t("tel.alerts.title")}</h2>
          {alerts.length === 0 ? (
            <p className="text-sm text-gray-500">{t("tel.alerts.empty")}</p>
          ) : (
            <Table
              head={[
                t("tel.alerts.when"),
                t("tel.alerts.kind"),
                t("tel.devices.device"),
                t("tel.alerts.rule"),
                t("tel.alerts.status"),
                "",
              ]}
            >
              {alerts.map((a) => (
                <tr key={a.id}>
                  <Td className="text-xs text-gray-600">{formatDateTime(a.occurredAt, locale)}</Td>
                  <Td>{t(`tel.ruleKinds.${a.kind}`)}</Td>
                  <Td>
                    <Link href={`/app/telemetry/devices/${a.device.id}`} className="hover:underline">
                      {a.device.name}
                    </Link>
                    {a.vehicle && <span className="ml-1 text-xs text-gray-500">· {a.vehicle.plate}</span>}
                  </Td>
                  <Td>{a.rule?.name ?? "—"}</Td>
                  <Td>
                    <Badge tone={a.status === "OPEN" ? "red" : a.status === "RESOLVED" ? "green" : "yellow"}>
                      {t(`tel.alertStatus.${a.status}`)}
                    </Badge>
                  </Td>
                  <Td>
                    {canManageAlerts && a.status !== "RESOLVED" && (
                      <TransitionButtons
                        action={alertAction}
                        fields={{ id: a.id }}
                        transitions={a.status === "OPEN" ? ["acknowledge", "resolve"] : ["resolve"]}
                        labelPrefix="tel.alerts.transition"
                        size="sm"
                      />
                    )}
                  </Td>
                </tr>
              ))}
            </Table>
          )}
        </section>
      )}

      <section className="mb-8">
        <h2 className="text-navy-900 mb-3 text-lg font-semibold">{t("tel.devices.title")}</h2>
        {devices.length === 0 ? (
          <EmptyState title={t("tel.devices.empty")} description={t("tel.devices.emptyDesc")} />
        ) : (
          <Table
            head={[
              t("tel.devices.name"),
              t("tel.devices.kind"),
              t("tel.devices.vehicle"),
              t("tel.devices.lastSeen"),
              t("tel.devices.speed"),
              t("tel.devices.status"),
            ]}
          >
            {devices.map((d) => (
              <tr key={d.id}>
                <Td>
                  <Link href={`/app/telemetry/devices/${d.id}`} className="font-medium hover:underline">
                    {d.name}
                  </Link>
                  <p className="font-mono text-xs text-gray-500">{d.serial}</p>
                </Td>
                <Td>{t(`tel.kinds.${d.kind}`)}</Td>
                <Td>{d.bindings[0]?.vehicle.plate ?? "—"}</Td>
                <Td className="text-xs text-gray-600">{formatDateTime(d.lastSeenAt, locale)}</Td>
                <Td>{d.lastSpeedKmh !== null ? `${Number(d.lastSpeedKmh)} km/h` : "—"}</Td>
                <Td>
                  {d.status === "REVOKED" ? (
                    <Badge tone={statusTone("REVOKED")}>{t("tel.deviceStatus.REVOKED")}</Badge>
                  ) : (
                    <Badge tone={online(d) ? "green" : "gray"}>
                      {t(online(d) ? "tel.devices.online" : "tel.devices.offline")}
                    </Badge>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        )}
        {canManageDevices && (
          <Card className="mt-4">
            <h3 className="text-navy-900 mb-3 font-semibold">{t("tel.devices.register")}</h3>
            <p className="mb-3 text-sm text-gray-600">{t("tel.devices.registerHint")}</p>
            <RegisterDeviceForm />
          </Card>
        )}
      </section>

      <section className="mb-8 grid gap-6 lg:grid-cols-2">
        <div>
          <h2 className="text-navy-900 mb-3 text-lg font-semibold">{t("tel.geofences.title")}</h2>
          {fences.length === 0 ? (
            <p className="text-sm text-gray-500">{t("tel.geofences.empty")}</p>
          ) : (
            <Table head={[t("tel.geofences.name"), t("tel.geofences.radius"), ""]}>
              {fences.map((f) => (
                <tr key={f.id}>
                  <Td>
                    {f.name}
                    {!f.active && (
                      <span className="ml-2">
                        <Badge>{t("tel.inactive")}</Badge>
                      </span>
                    )}
                    <p className="font-mono text-xs text-gray-500">
                      {Number(f.centerLat)}, {Number(f.centerLng)}
                    </p>
                  </Td>
                  <Td>{f.radiusM} m</Td>
                  <Td>
                    {canManageFences && (
                      <TransitionButtons
                        action={geofenceAction}
                        fields={{ id: f.id }}
                        transitions={[f.active ? "deactivate" : "activate"]}
                        labelPrefix="tel.toggle"
                        size="sm"
                      />
                    )}
                  </Td>
                </tr>
              ))}
            </Table>
          )}
          {canManageFences && (
            <Card className="mt-4">
              <GeofenceForm />
            </Card>
          )}
        </div>
        <div>
          <h2 className="text-navy-900 mb-3 text-lg font-semibold">{t("tel.rules.title")}</h2>
          {rules.length === 0 ? (
            <p className="text-sm text-gray-500">{t("tel.rules.empty")}</p>
          ) : (
            <Table head={[t("tel.rules.name"), t("tel.rules.kind"), t("tel.rules.condition"), ""]}>
              {rules.map((r) => (
                <tr key={r.id}>
                  <Td>
                    {r.name}
                    {!r.active && (
                      <span className="ml-2">
                        <Badge>{t("tel.inactive")}</Badge>
                      </span>
                    )}
                  </Td>
                  <Td>{t(`tel.ruleKinds.${r.kind}`)}</Td>
                  <Td className="text-sm">
                    {r.geofence?.name ??
                      (r.speedLimitKmh !== null
                        ? `> ${r.speedLimitKmh} km/h`
                        : t("tel.rules.offlineFor", { n: r.offlineMinutes ?? 0 }))}
                  </Td>
                  <Td>
                    {canManageFences && (
                      <TransitionButtons
                        action={alertRuleAction}
                        fields={{ id: r.id }}
                        transitions={[r.active ? "deactivate" : "activate"]}
                        labelPrefix="tel.toggle"
                        size="sm"
                      />
                    )}
                  </Td>
                </tr>
              ))}
            </Table>
          )}
          {canManageFences && (
            <Card className="mt-4">
              <AlertRuleForm geofences={fences.filter((f) => f.active).map((f) => ({ value: f.id, label: f.name }))} />
            </Card>
          )}
        </div>
      </section>
    </>
  );
}
