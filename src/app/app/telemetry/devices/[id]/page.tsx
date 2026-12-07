import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { FleetMap } from "@/components/map/fleet-map";
import { TransitionButtons } from "@/components/transition-buttons";
import { Badge, Button, Card, Input, Label, PageHeader, Table, Td } from "@/components/ui";
import { isAppError } from "@/lib/errors";
import { formatDateTime, parseLocalDateTime, toLocalDateTimeInput } from "@/lib/utils";
import { hasPermission } from "@/modules/iam/rbac";
import { requirePagePermission } from "@/modules/iam/session-context";
import { tenantDb } from "@/modules/tenancy/tenant-db";
import { deviceAction } from "@/modules/tel/actions";
import { getDevice } from "@/modules/tel/services/telemetry.service";
import { BindForm, RotateKeyForm } from "../../forms";

export async function generateMetadata() {
  const t = await getTranslations("nav");
  return { title: t("telemetry") };
}

function parseDate(v: string | string[] | undefined) {
  if (typeof v !== "string" || !v) return undefined;
  const d = parseLocalDateTime(v);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

export default async function DevicePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requirePagePermission("tel.devices.read");
  const t = await getTranslations();
  const locale = await getLocale();
  const { id } = await params;
  const sp = await searchParams;
  const data = await getDevice(ctx, id, { from: parseDate(sp.from), to: parseDate(sp.to) }).catch((e) => {
    if (isAppError(e) && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const { device, positions, from, to } = data;
  const canManage = hasPermission(ctx, "tel.devices.manage") && device.status === "ACTIVE";
  const current = device.bindings.find((b) => !b.unboundAt);
  const vehicles = canManage
    ? await tenantDb(ctx.organizationId).vehicle.findMany({
        where: { status: "ACTIVE" },
        orderBy: { plate: "asc" },
        select: { id: true, plate: true },
      })
    : [];
  const track = positions.map((p) => ({
    lat: Number(p.latitude),
    lng: Number(p.longitude),
    label: formatDateTime(p.recordedAt, locale),
  }));

  return (
    <>
      <PageHeader
        title={device.name}
        description={`${t(`tel.kinds.${device.kind}`)} · ${device.serial}`}
        actions={
          <Link href="/app/telemetry" className="text-sm hover:underline">
            {t("tel.back")}
          </Link>
        }
      />
      <div className="mb-6 grid gap-4 sm:grid-cols-4">
        <Card>
          <p className="text-xs text-gray-500">{t("tel.devices.status")}</p>
          <p className="mt-1">
            <Badge tone={device.status === "ACTIVE" ? "green" : "red"}>{t(`tel.deviceStatus.${device.status}`)}</Badge>
          </p>
        </Card>
        <Card>
          <p className="text-xs text-gray-500">{t("tel.devices.vehicle")}</p>
          <p className="text-navy-900 mt-1 font-semibold">{current?.vehicle.plate ?? "—"}</p>
        </Card>
        <Card>
          <p className="text-xs text-gray-500">{t("tel.devices.lastSeen")}</p>
          <p className="text-navy-900 mt-1 text-sm font-semibold">{formatDateTime(device.lastSeenAt, locale)}</p>
        </Card>
        <Card>
          <p className="text-xs text-gray-500">{t("tel.devices.lastPosition")}</p>
          <p className="text-navy-900 mt-1 font-mono text-sm">
            {device.lastLatitude ? `${Number(device.lastLatitude)}, ${Number(device.lastLongitude)}` : "—"}
          </p>
        </Card>
      </div>

      <section className="mb-8">
        <h2 className="text-navy-900 mb-3 text-lg font-semibold">{t("tel.history.title")}</h2>
        <form className="mb-4 flex flex-wrap items-end gap-3">
          <div>
            <Label htmlFor="from">{t("tel.history.from")}</Label>
            <Input id="from" name="from" type="datetime-local" defaultValue={toLocalDateTimeInput(from) ?? ""} />
          </div>
          <div>
            <Label htmlFor="to">{t("tel.history.to")}</Label>
            <Input id="to" name="to" type="datetime-local" defaultValue={toLocalDateTimeInput(to) ?? ""} />
          </div>
          <Button type="submit" variant="secondary">
            {t("tel.history.show")}
          </Button>
        </form>
        <Card className="mb-4 p-0">
          <FleetMap track={track} className="h-96 w-full rounded-lg" />
        </Card>
        <p className="mb-2 text-sm text-gray-600">{t("tel.history.count", { n: positions.length })}</p>
        {positions.length > 0 && (
          <Table
            head={[
              t("tel.history.recorded"),
              t("tel.history.received"),
              t("tel.history.coords"),
              t("tel.devices.speed"),
            ]}
          >
            {positions
              .slice(-50)
              .reverse()
              .map((p) => (
                <tr key={p.id}>
                  <Td className="text-xs">{formatDateTime(p.recordedAt, locale)}</Td>
                  <Td className="text-xs text-gray-500">{formatDateTime(p.receivedAt, locale)}</Td>
                  <Td className="font-mono text-xs">
                    {Number(p.latitude)}, {Number(p.longitude)}
                  </Td>
                  <Td>{p.speedKmh !== null ? `${Number(p.speedKmh)} km/h` : "—"}</Td>
                </tr>
              ))}
          </Table>
        )}
      </section>

      <section className="mb-8 grid gap-6 lg:grid-cols-2">
        <div>
          <h2 className="text-navy-900 mb-3 text-lg font-semibold">{t("tel.devices.bindings")}</h2>
          {device.bindings.length === 0 ? (
            <p className="mb-4 text-sm text-gray-500">{t("tel.devices.notBound")}</p>
          ) : (
            <Table head={[t("tel.devices.vehicle"), t("tel.devices.boundAt"), t("tel.devices.unboundAt")]}>
              {device.bindings.map((b) => (
                <tr key={b.id}>
                  <Td>{b.vehicle.plate}</Td>
                  <Td className="text-xs">{formatDateTime(b.boundAt, locale)}</Td>
                  <Td className="text-xs">
                    {b.unboundAt ? formatDateTime(b.unboundAt, locale) : t("tel.devices.current")}
                  </Td>
                </tr>
              ))}
            </Table>
          )}
          {canManage && (
            <Card className="mt-4 space-y-4">
              <BindForm deviceId={device.id} vehicles={vehicles.map((v) => ({ value: v.id, label: v.plate }))} />
              {current && (
                <TransitionButtons
                  action={deviceAction}
                  fields={{ id: device.id }}
                  transitions={["unbind"]}
                  labelPrefix="tel.devices.transition"
                />
              )}
            </Card>
          )}
        </div>
        <div>
          <h2 className="text-navy-900 mb-3 text-lg font-semibold">{t("tel.devices.keys")}</h2>
          <Table head={[t("tel.devices.keyPrefix"), t("tel.devices.createdAt"), t("tel.devices.status")]}>
            {device.credentials.map((c) => (
              <tr key={c.keyPrefix}>
                <Td className="font-mono text-xs">mld_{c.keyPrefix}_…</Td>
                <Td className="text-xs">{formatDateTime(c.createdAt, locale)}</Td>
                <Td>
                  <Badge tone={c.revokedAt ? "red" : "green"}>
                    {t(c.revokedAt ? "tel.deviceStatus.REVOKED" : "tel.deviceStatus.ACTIVE")}
                  </Badge>
                </Td>
              </tr>
            ))}
          </Table>
          {canManage && (
            <Card className="mt-4 space-y-4">
              <RotateKeyForm deviceId={device.id} />
              <TransitionButtons
                action={deviceAction}
                fields={{ id: device.id }}
                transitions={["revoke"]}
                labelPrefix="tel.devices.transition"
                danger={["revoke"]}
              />
            </Card>
          )}
        </div>
      </section>
    </>
  );
}
