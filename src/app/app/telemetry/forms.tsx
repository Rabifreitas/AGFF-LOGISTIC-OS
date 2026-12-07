"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { ActionForm, Field, SelectField } from "@/components/form";
import type { ActionState } from "@/modules/iam/action-result";
import {
  bindDeviceAction,
  createAlertRuleAction,
  createGeofenceAction,
  registerDeviceAction,
  rotateDeviceKeyAction,
} from "@/modules/tel/actions";
import { ALERT_RULE_KINDS, DEVICE_KINDS } from "@/modules/tel/constants";

type Option = { value: string; label: string };

function OneTimeToken({ state }: { state: ActionState }) {
  const t = useTranslations();
  const token = state.ok ? (state.data?.token as string | undefined) : undefined;
  if (!token) return null;
  return (
    <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
      <p className="font-medium">{t("tel.devices.tokenOnce")}</p>
      <code className="mt-2 block font-mono text-xs break-all select-all" data-testid="device-token">
        {token}
      </code>
    </div>
  );
}

export function RegisterDeviceForm() {
  const t = useTranslations();
  return (
    <ActionForm action={registerDeviceAction} submitLabel={t("tel.devices.register")}>
      {(s) => (
        <>
          <div className="grid gap-4 md:grid-cols-3">
            <Field name="name" label={t("tel.devices.name")} state={s} required />
            <Field name="serial" label={t("tel.devices.serial")} state={s} required />
            <SelectField
              name="kind"
              label={t("tel.devices.kind")}
              state={s}
              defaultValue="GPS_TRACKER"
              options={DEVICE_KINDS.map((k) => ({ value: k, label: t(`tel.kinds.${k}`) }))}
            />
          </div>
          <OneTimeToken state={s} />
        </>
      )}
    </ActionForm>
  );
}

export function RotateKeyForm({ deviceId }: { deviceId: string }) {
  const t = useTranslations();
  return (
    <ActionForm action={rotateDeviceKeyAction} submitLabel={t("tel.devices.rotate")} variant="secondary">
      {(s) => (
        <>
          <input type="hidden" name="id" value={deviceId} />
          <p className="text-sm text-gray-600">{t("tel.devices.rotateHint")}</p>
          <OneTimeToken state={s} />
        </>
      )}
    </ActionForm>
  );
}

export function BindForm({ deviceId, vehicles }: { deviceId: string; vehicles: Option[] }) {
  const t = useTranslations();
  if (vehicles.length === 0) return <p className="text-sm text-gray-500">{t("tel.devices.noVehicles")}</p>;
  return (
    <ActionForm action={bindDeviceAction} submitLabel={t("tel.devices.bind")}>
      {(s) => (
        <>
          <input type="hidden" name="id" value={deviceId} />
          <SelectField name="vehicleId" label={t("tel.devices.vehicle")} state={s} options={vehicles} />
        </>
      )}
    </ActionForm>
  );
}

export function GeofenceForm() {
  const t = useTranslations();
  return (
    <ActionForm action={createGeofenceAction} submitLabel={t("tel.geofences.create")} resetOnSuccess>
      {(s) => (
        <div className="grid gap-4 md:grid-cols-4">
          <Field name="name" label={t("tel.geofences.name")} state={s} required />
          <Field name="centerLat" label={t("tel.geofences.lat")} state={s} type="number" step="0.000001" required />
          <Field name="centerLng" label={t("tel.geofences.lng")} state={s} type="number" step="0.000001" required />
          <Field name="radiusM" label={t("tel.geofences.radius")} state={s} type="number" defaultValue={500} required />
        </div>
      )}
    </ActionForm>
  );
}

export function AlertRuleForm({ geofences }: { geofences: Option[] }) {
  const t = useTranslations();
  const [kind, setKind] = useState<string>("OVERSPEED");
  const kinds = ALERT_RULE_KINDS.filter((k) => geofences.length > 0 || !k.startsWith("GEOFENCE"));
  return (
    <ActionForm action={createAlertRuleAction} submitLabel={t("tel.rules.create")} resetOnSuccess>
      {(s) => (
        <div className="grid gap-4 md:grid-cols-3">
          <Field name="name" label={t("tel.rules.name")} state={s} required />
          <div
            onChange={(e) => {
              if (e.target instanceof HTMLSelectElement && e.target.name === "kind") setKind(e.target.value);
            }}
          >
            <SelectField
              name="kind"
              label={t("tel.rules.kind")}
              state={s}
              defaultValue={kind}
              options={kinds.map((k) => ({ value: k, label: t(`tel.ruleKinds.${k}`) }))}
            />
          </div>
          {kind.startsWith("GEOFENCE") && (
            <SelectField name="geofenceId" label={t("tel.rules.geofence")} state={s} options={geofences} />
          )}
          {kind === "OVERSPEED" && (
            <Field name="speedLimitKmh" label={t("tel.rules.speedLimit")} state={s} type="number" required />
          )}
          {kind === "DEVICE_OFFLINE" && (
            <Field
              name="offlineMinutes"
              label={t("tel.rules.offlineMinutes")}
              state={s}
              type="number"
              defaultValue={30}
              required
            />
          )}
        </div>
      )}
    </ActionForm>
  );
}
