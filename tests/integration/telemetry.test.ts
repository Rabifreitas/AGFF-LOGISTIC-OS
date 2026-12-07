import { VehicleCategory } from "@prisma/client";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { positionBatchSchema } from "@/modules/tel/schemas";
import {
  authenticateDevice,
  bindDevice,
  createAlertRule,
  createGeofence,
  getDevice,
  ingestPositions,
  listAlerts,
  listDevices,
  registerDevice,
  revokeDevice,
  rotateDeviceKey,
  setGeofenceActive,
  sweepOfflineDevices,
  transitionAlert,
} from "@/modules/tel/services/telemetry.service";
import { createActiveCompany, resetDatabase } from "./helpers";

type Company = Awaited<ReturnType<typeof createActiveCompany>>;
let A: Company;
let B: Company;

beforeEach(async () => {
  await resetDatabase();
  A = await createActiveCompany({ organizationType: "TRANSPORTER" });
  B = await createActiveCompany({ organizationType: "TRANSPORTER" });
});

const vehicle = (c: Company, plate: string) =>
  prisma.vehicle.create({
    data: { organizationId: c.organization.id, plate, category: Object.values(VehicleCategory)[0] },
  });

async function device(c: Company = A, serial = "IMEI-1") {
  const { device, token } = await registerDevice(c.ctx, { name: `Tracker ${serial}`, serial, kind: "GPS_TRACKER" });
  const auth = await authenticateDevice(`Bearer ${token}`);
  if (!auth) throw new Error("auth failed");
  return { device, token, auth };
}

const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString();
const batch = (positions: Record<string, unknown>[]) => positionBatchSchema.parse({ positions });
const PORT = { lat: -8.8, lng: 13.23 };
const OUTSIDE = { lat: -8.9, lng: 13.23 };

describe("Dispositivos e chaves", () => {
  it("só autentica com a chave activa; revogação e rotação cortam o acesso", async () => {
    const { device: d, token } = await device();
    expect(await prisma.deviceCredential.findFirst({ where: { keyHash: token } })).toBeNull();
    expect(await authenticateDevice(`Bearer ${token}x`)).toBeNull();
    expect(await authenticateDevice(`Bearer mlk_abc_def`)).toBeNull();
    expect(await authenticateDevice(null)).toBeNull();

    const { token: next } = await rotateDeviceKey(A.ctx, d.id);
    expect(await authenticateDevice(`Bearer ${token}`)).toBeNull();
    expect((await authenticateDevice(`Bearer ${next}`))?.id).toBe(d.id);

    await revokeDevice(A.ctx, d.id);
    expect(await authenticateDevice(`Bearer ${next}`)).toBeNull();
    await expect(rotateDeviceKey(A.ctx, d.id)).rejects.toThrow("tel.errors.deviceRevoked");
  });

  it("número de série único por empresa, mas pode repetir noutra", async () => {
    await device(A, "SN");
    await expect(device(A, "SN")).rejects.toThrow("tel.errors.duplicateSerial");
    await expect(device(B, "SN")).resolves.toBeTruthy();
  });

  it("isolamento entre empresas", async () => {
    const { device: d } = await device(A);
    expect(await listDevices(B.ctx)).toHaveLength(0);
    await expect(getDevice(B.ctx, d.id)).rejects.toThrow();
    await expect(revokeDevice(B.ctx, d.id)).rejects.toThrow();
    const vB = await vehicle(B, "LD-00-00-BB");
    await expect(bindDevice(A.ctx, d.id, vB.id)).rejects.toThrow("tel.errors.vehicleNotFound");
  });

  it("associação a viatura guarda o histórico e marca as posições", async () => {
    const { device: d, auth } = await device();
    const v1 = await vehicle(A, "LD-11-11-AA");
    const v2 = await vehicle(A, "LD-22-22-AA");
    await bindDevice(A.ctx, d.id, v1.id);
    await ingestPositions(auth, batch([{ messageId: "1", recordedAt: at(10), ...OUTSIDE }]));
    await bindDevice(A.ctx, d.id, v2.id);
    await ingestPositions(auth, batch([{ messageId: "2", recordedAt: at(5), ...OUTSIDE }]));

    const { device: full, positions } = await getDevice(A.ctx, d.id);
    expect(full.bindings).toHaveLength(2);
    expect(full.bindings.filter((b) => !b.unboundAt)).toHaveLength(1);
    expect(positions.map((p) => p.vehicleId)).toEqual([v1.id, v2.id]);
    const ev = await prisma.outboxEvent.findFirst({ where: { type: "fleet.vehicle_assigned" } });
    expect(ev?.organizationId).toBe(A.organization.id);
  });
});

describe("Ingestão de posições", () => {
  it("deduplica reenvios, aceita offline fora de ordem e rejeita datas inválidas", async () => {
    const { device: d, auth } = await device();
    const r1 = await ingestPositions(
      auth,
      batch([
        { messageId: "a", recordedAt: at(3), ...OUTSIDE, speedKmh: 30 },
        { messageId: "b", recordedAt: at(2), lat: -8.85, lng: 13.23, speedKmh: 40 },
        { messageId: "b", recordedAt: at(2), lat: -8.85, lng: 13.23, speedKmh: 40 },
        { recordedAt: new Date(Date.now() + 3_600_000).toISOString(), ...OUTSIDE },
      ]),
    );
    expect(r1).toMatchObject({ accepted: 2, duplicates: 1, rejected: 1 });

    // Reenvio do lote offline com um ponto mais antigo: guardado no histórico, não muda a última posição.
    const r2 = await ingestPositions(
      auth,
      batch([
        { messageId: "a", recordedAt: at(3), ...OUTSIDE },
        { messageId: "old", recordedAt: at(30), ...PORT },
      ]),
    );
    expect(r2).toMatchObject({ accepted: 1, duplicates: 1, geofencesEntered: 0 });

    const dev = await prisma.telemetryDevice.findUniqueOrThrow({ where: { id: d.id } });
    expect(Number(dev.lastLatitude)).toBe(-8.85);
    expect(Number(dev.lastSpeedKmh)).toBe(40);
    expect(dev.lastSeenAt).not.toBeNull();
    expect(await prisma.position.count({ where: { deviceId: d.id } })).toBe(3);
    const events = await prisma.outboxEvent.findMany({ where: { type: "telemetry.position_received" } });
    expect(events).toHaveLength(1);
    expect(events[0].organizationId).toBe(A.organization.id);
  });

  it("lote autenticado com a chave antiga é recusado se a rotação terminar antes da gravação", async () => {
    const { device: d, auth } = await device();
    await rotateDeviceKey(A.ctx, d.id);
    await expect(ingestPositions(auth, batch([{ recordedAt: at(1), ...PORT }]))).rejects.toThrow(
      "tel.errors.keyRevoked",
    );
    expect(await prisma.position.count()).toBe(0);
  });

  it("dispositivo revogado deixa de poder enviar", async () => {
    const { device: d, auth } = await device();
    await revokeDevice(A.ctx, d.id);
    await expect(ingestPositions(auth, batch([{ recordedAt: at(1), ...PORT }]))).rejects.toThrow(
      "tel.errors.deviceRevoked",
    );
  });
});

describe("Geofences e alertas", () => {
  it("entrada e saída geram eventos e alertas; geofence inactiva é ignorada", async () => {
    const { auth } = await device();
    const fence = await createGeofence(A.ctx, {
      name: "Porto de Luanda",
      centerLat: PORT.lat,
      centerLng: PORT.lng,
      radiusM: 1000,
    });
    await createAlertRule(A.ctx, { name: "Chegou ao porto", kind: "GEOFENCE_ENTER", geofenceId: fence.id });
    await createAlertRule(A.ctx, { name: "Saiu do porto", kind: "GEOFENCE_EXIT", geofenceId: fence.id });

    const r = await ingestPositions(
      auth,
      batch([
        { messageId: "1", recordedAt: at(6), ...OUTSIDE },
        { messageId: "2", recordedAt: at(5), ...PORT },
        { messageId: "3", recordedAt: at(4), ...PORT },
        { messageId: "4", recordedAt: at(3), ...OUTSIDE },
      ]),
    );
    expect(r).toMatchObject({ geofencesEntered: 1, geofencesExited: 1, alertsRaised: 2 });
    expect((await listAlerts(A.ctx)).map((a) => a.kind).sort()).toEqual(["GEOFENCE_ENTER", "GEOFENCE_EXIT"]);
    expect(await listAlerts(B.ctx)).toHaveLength(0);
    expect(await prisma.outboxEvent.count({ where: { type: "telemetry.geofence_entered" } })).toBe(1);
    expect(await prisma.outboxEvent.count({ where: { type: "telemetry.geofence_exited" } })).toBe(1);

    await setGeofenceActive(A.ctx, fence.id, false);
    const r2 = await ingestPositions(auth, batch([{ messageId: "5", recordedAt: at(2), ...PORT }]));
    expect(r2.geofencesEntered).toBe(0);
  });

  it("geofence de outra empresa não dispara", async () => {
    const { auth } = await device();
    await createGeofence(B.ctx, { name: "Depósito B", centerLat: PORT.lat, centerLng: PORT.lng, radiusM: 1000 });
    const r = await ingestPositions(auth, batch([{ recordedAt: at(1), ...PORT }]));
    expect(r.geofencesEntered).toBe(0);
  });

  it("excesso de velocidade: um alerta aberto por regra; reconhecer e resolver", async () => {
    const { auth } = await device();
    await createAlertRule(A.ctx, { name: "Limite 80", kind: "OVERSPEED", geofenceId: null, speedLimitKmh: 80 });
    await ingestPositions(
      auth,
      batch([
        { messageId: "1", recordedAt: at(3), ...OUTSIDE, speedKmh: 95 },
        { messageId: "2", recordedAt: at(2), ...OUTSIDE, speedKmh: 110 },
      ]),
    );
    await ingestPositions(auth, batch([{ messageId: "3", recordedAt: at(1), ...OUTSIDE, speedKmh: 100 }]));
    const [alert] = await listAlerts(A.ctx);
    expect(await prisma.telemetryAlert.count()).toBe(1);
    expect(alert.details).toMatchObject({ speedKmh: 95, limitKmh: 80 });

    await expect(transitionAlert(B.ctx, alert.id, "acknowledge")).rejects.toThrow();
    await transitionAlert(A.ctx, alert.id, "acknowledge");
    await expect(transitionAlert(A.ctx, alert.id, "acknowledge")).rejects.toThrow("tel.errors.alertState");
    await transitionAlert(A.ctx, alert.id, "resolve");
    expect(await listAlerts(A.ctx, "OPEN")).toHaveLength(0);
    expect((await listAlerts(A.ctx)).map((a) => a.status)).toEqual(["RESOLVED"]);
    expect(await prisma.auditLog.count({ where: { action: { startsWith: "telemetry.alert." } } })).toBe(2);

    // Depois de resolvido, novo excesso abre novo alerta.
    await ingestPositions(auth, batch([{ messageId: "4", recordedAt: at(0), ...OUTSIDE, speedKmh: 120 }]));
    expect(await prisma.telemetryAlert.count()).toBe(2);
  });

  it("dispositivo sem sinal: alerta único, fechado quando volta a comunicar", async () => {
    const { device: d, auth } = await device();
    const { device: quiet } = await device(A, "IMEI-2");
    await createAlertRule(A.ctx, {
      name: "30 min sem sinal",
      kind: "DEVICE_OFFLINE",
      geofenceId: null,
      offlineMinutes: 30,
    });
    await ingestPositions(auth, batch([{ recordedAt: at(1), ...OUTSIDE }]));

    const later = new Date(Date.now() + 31 * 60_000);
    expect(await sweepOfflineDevices(later)).toEqual({ raised: 2 });
    expect(await sweepOfflineDevices(later)).toEqual({ raised: 0 });
    expect(await prisma.outboxEvent.count({ where: { type: "telemetry.alert_raised" } })).toBe(2);

    await ingestPositions(auth, batch([{ recordedAt: at(0), ...OUTSIDE }]));
    const open = await prisma.telemetryAlert.findMany({ where: { status: { not: "RESOLVED" } } });
    expect(open.map((a) => a.deviceId)).toEqual([quiet.id]);
    expect(d.id).not.toBe(quiet.id);

    // Revogar resolve os alertas abertos do dispositivo.
    await revokeDevice(A.ctx, quiet.id);
    expect(await prisma.telemetryAlert.count({ where: { status: { not: "RESOLVED" } } })).toBe(0);
  });

  it("falha de sinal entre varreduras é registada quando o dispositivo volta a comunicar", async () => {
    const { auth } = await device();
    await createAlertRule(A.ctx, {
      name: "30 min sem sinal",
      kind: "DEVICE_OFFLINE",
      geofenceId: null,
      offlineMinutes: 30,
    });
    await ingestPositions(auth, batch([{ messageId: "1", recordedAt: at(1), ...OUTSIDE }]));
    const back = new Date(Date.now() + 45 * 60_000);
    const r = await ingestPositions(
      auth,
      batch([{ messageId: "2", recordedAt: new Date(back.getTime() - 1000).toISOString(), ...OUTSIDE }]),
      back,
    );
    expect(r.alertsRaised).toBe(1);
    const [gap] = await listAlerts(A.ctx);
    expect(gap).toMatchObject({ kind: "DEVICE_OFFLINE", status: "RESOLVED" });
    expect(gap.details).toMatchObject({ offlineMinutes: 30, reconnectedAt: back.toISOString() });

    // Já coberto pela varredura: não duplica.
    const later = new Date(back.getTime() + 31 * 60_000);
    expect(await sweepOfflineDevices(later)).toEqual({ raised: 1 });
    const r2 = await ingestPositions(
      auth,
      batch([{ messageId: "3", recordedAt: new Date(later.getTime() - 1000).toISOString(), ...OUTSIDE }]),
      later,
    );
    expect(r2.alertsRaised).toBe(0);
    expect(await prisma.telemetryAlert.count({ where: { status: { not: "RESOLVED" } } })).toBe(0);
    expect(await prisma.telemetryAlert.count()).toBe(2);
  });

  it("falha registada na reconexão fica na viatura daquele momento e nunca antes da regra", async () => {
    const { device: d, auth } = await device();
    const v1 = await vehicle(A, "LD-33-33-AA");
    const v2 = await vehicle(A, "LD-44-44-AA");
    await bindDevice(A.ctx, d.id, v1.id);
    await ingestPositions(auth, batch([{ messageId: "1", recordedAt: at(1), ...OUTSIDE }]));
    const rule = await createAlertRule(A.ctx, {
      name: "30 min sem sinal",
      kind: "DEVICE_OFFLINE",
      geofenceId: null,
      offlineMinutes: 30,
    });
    const back = new Date(Date.now() + 60 * 60_000);
    // A regra "nasceu" aos +35 min e a troca de viatura foi aos +50 min.
    const ruleBorn = new Date(Date.now() + 35 * 60_000);
    await prisma.alertRule.update({ where: { id: rule.id }, data: { createdAt: ruleBorn } });
    await bindDevice(A.ctx, d.id, v2.id);
    const swap = new Date(Date.now() + 50 * 60_000);
    await prisma.deviceBinding.updateMany({ where: { vehicleId: v1.id }, data: { unboundAt: swap } });
    await prisma.deviceBinding.updateMany({ where: { vehicleId: v2.id }, data: { boundAt: swap } });

    await ingestPositions(
      auth,
      batch([{ messageId: "2", recordedAt: new Date(back.getTime() - 1000).toISOString(), ...OUTSIDE }]),
      back,
    );
    const gap = await prisma.telemetryAlert.findFirstOrThrow({ where: { kind: "DEVICE_OFFLINE" } });
    expect(gap.occurredAt).toEqual(ruleBorn);
    expect(gap.vehicleId).toBe(v1.id);
  });
});
