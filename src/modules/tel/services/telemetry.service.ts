import { randomBytes, timingSafeEqual } from "node:crypto";
import type { AlertRuleKind, Prisma, TelemetryAlertStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import { hashToken } from "@/lib/crypto";
import { ConflictError, InvalidStateError, NotFoundError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit.service";
import { emitEvent, eventSource } from "@/modules/events/outbox";
import { assertPermission, type ActorContext } from "@/modules/iam/rbac";
import { tenantDb } from "@/modules/tenancy/tenant-db";
import { derivedMessageId, fenceTransitions, isAcceptableTimestamp, type Fence } from "../rules";
import type { AlertRuleInput, DeviceInput, GeofenceInput, PositionBatch } from "../schemas";

type Tx = Parameters<Parameters<ReturnType<typeof tenantDb>["$transaction"]>[0]>[0];

const KEY_PREFIX = "mld";
const DEVICE_KEY_RE = /^mld_([a-z0-9]{12})_([A-Za-z0-9_-]{43})$/;

function newDeviceKey() {
  const prefix = randomBytes(6).toString("hex");
  const token = `${KEY_PREFIX}_${prefix}_${randomBytes(32).toString("base64url")}`;
  return { prefix, token, hash: hashToken(token) };
}

async function lockDevice(tx: Tx, id: string, organizationId: string) {
  await tx.$executeRaw`SELECT 1 FROM "telemetry_devices" WHERE id = ${id} AND organization_id = ${organizationId} FOR UPDATE`;
  const device = await tx.telemetryDevice.findFirst({ where: { id, organizationId } });
  if (!device) throw new NotFoundError();
  return device;
}

// ---------------------------------------------------------------- Registo de dispositivos (TEL-001/002/003)

/** Regista o dispositivo e emite a primeira chave; o segredo só é devolvido aqui. */
export async function registerDevice(ctx: ActorContext, input: DeviceInput) {
  assertPermission(ctx, "tel.devices.manage");
  const key = newDeviceKey();
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    const clash = await tx.telemetryDevice.findFirst({ where: { serial: input.serial }, select: { id: true } });
    if (clash) throw new ConflictError("tel.errors.duplicateSerial");
    const device = await tx.telemetryDevice.create({
      data: { ...input, organizationId: ctx.organizationId, createdById: ctx.userId },
    });
    await tx.deviceCredential.create({
      data: {
        organizationId: ctx.organizationId,
        deviceId: device.id,
        keyPrefix: key.prefix,
        keyHash: key.hash,
        createdById: ctx.userId,
      },
    });
    await recordAudit(tx, ctx, {
      action: "telemetry.device.registered",
      entityType: "TelemetryDevice",
      entityId: device.id,
      after: { ...input, keyPrefix: key.prefix },
    });
    return { device, token: key.token };
  });
}

/** Nova chave; as anteriores deixam de autenticar de imediato. */
export async function rotateDeviceKey(ctx: ActorContext, deviceId: string) {
  assertPermission(ctx, "tel.devices.manage");
  const key = newDeviceKey();
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    const device = await lockDevice(tx, deviceId, ctx.organizationId);
    if (device.status !== "ACTIVE") throw new InvalidStateError("tel.errors.deviceRevoked");
    const now = new Date();
    await tx.deviceCredential.updateMany({ where: { deviceId, revokedAt: null }, data: { revokedAt: now } });
    await tx.deviceCredential.create({
      data: {
        organizationId: ctx.organizationId,
        deviceId,
        keyPrefix: key.prefix,
        keyHash: key.hash,
        createdById: ctx.userId,
      },
    });
    await recordAudit(tx, ctx, {
      action: "telemetry.device.key_rotated",
      entityType: "TelemetryDevice",
      entityId: deviceId,
      after: { keyPrefix: key.prefix },
    });
    return { token: key.token };
  });
}

/** Revogação definitiva: chaves revogadas, associação terminada, alertas abertos resolvidos. */
export async function revokeDevice(ctx: ActorContext, deviceId: string) {
  assertPermission(ctx, "tel.devices.manage");
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    const device = await lockDevice(tx, deviceId, ctx.organizationId);
    if (device.status === "REVOKED") throw new InvalidStateError("tel.errors.deviceRevoked");
    const now = new Date();
    await tx.telemetryDevice.update({ where: { id: deviceId }, data: { status: "REVOKED", revokedAt: now } });
    await tx.deviceCredential.updateMany({ where: { deviceId, revokedAt: null }, data: { revokedAt: now } });
    await tx.deviceBinding.updateMany({ where: { deviceId, unboundAt: null }, data: { unboundAt: now } });
    await tx.telemetryAlert.updateMany({
      where: { deviceId, status: { not: "RESOLVED" } },
      data: { status: "RESOLVED", resolvedAt: now, resolvedById: ctx.userId },
    });
    await recordAudit(tx, ctx, {
      action: "telemetry.device.revoked",
      entityType: "TelemetryDevice",
      entityId: deviceId,
      before: { status: device.status },
      after: { status: "REVOKED" },
    });
  });
}

/** Associa o dispositivo a uma viatura da própria empresa (termina a associação anterior). */
export async function bindDevice(ctx: ActorContext, deviceId: string, vehicleId: string) {
  assertPermission(ctx, "tel.devices.manage");
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    const device = await lockDevice(tx, deviceId, ctx.organizationId);
    if (device.status !== "ACTIVE") throw new InvalidStateError("tel.errors.deviceRevoked");
    const vehicle = await tx.vehicle.findFirst({ where: { id: vehicleId }, select: { id: true, plate: true } });
    if (!vehicle) throw new NotFoundError("tel.errors.vehicleNotFound");
    const current = await tx.deviceBinding.findFirst({ where: { deviceId, unboundAt: null } });
    if (current?.vehicleId === vehicleId) return current;
    const now = new Date();
    if (current) await tx.deviceBinding.update({ where: { id: current.id }, data: { unboundAt: now } });
    const binding = await tx.deviceBinding.create({
      data: { organizationId: ctx.organizationId, deviceId, vehicleId, boundAt: now, boundById: ctx.userId },
    });
    await recordAudit(tx, ctx, {
      action: "telemetry.device.bound",
      entityType: "TelemetryDevice",
      entityId: deviceId,
      before: current ? { vehicleId: current.vehicleId } : undefined,
      after: { vehicleId, plate: vehicle.plate },
    });
    await emitEvent(tx, {
      organizationId: ctx.organizationId,
      type: "fleet.vehicle_assigned",
      source: eventSource(ctx),
      resource: { type: "TelemetryDevice", id: deviceId },
      actorUserId: ctx.userId,
      data: { deviceId, vehicleId, plate: vehicle.plate, previousVehicleId: current?.vehicleId ?? null },
    });
    return binding;
  });
}

export async function unbindDevice(ctx: ActorContext, deviceId: string) {
  assertPermission(ctx, "tel.devices.manage");
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    await lockDevice(tx, deviceId, ctx.organizationId);
    const current = await tx.deviceBinding.findFirst({ where: { deviceId, unboundAt: null } });
    if (!current) throw new InvalidStateError("tel.errors.notBound");
    await tx.deviceBinding.update({ where: { id: current.id }, data: { unboundAt: new Date() } });
    await recordAudit(tx, ctx, {
      action: "telemetry.device.unbound",
      entityType: "TelemetryDevice",
      entityId: deviceId,
      before: { vehicleId: current.vehicleId },
    });
  });
}

export async function listDevices(ctx: ActorContext) {
  assertPermission(ctx, "tel.devices.read");
  return tenantDb(ctx.organizationId).telemetryDevice.findMany({
    orderBy: [{ status: "asc" }, { name: "asc" }],
    include: {
      bindings: { where: { unboundAt: null }, include: { vehicle: { select: { id: true, plate: true } } } },
      credentials: { where: { revokedAt: null }, select: { keyPrefix: true, lastUsedAt: true } },
    },
  });
}

export async function getDevice(ctx: ActorContext, deviceId: string, opts: { from?: Date; to?: Date } = {}) {
  assertPermission(ctx, "tel.devices.read");
  const db = tenantDb(ctx.organizationId);
  const device = await db.telemetryDevice.findFirst({
    where: { id: deviceId },
    include: {
      bindings: { orderBy: { boundAt: "desc" }, include: { vehicle: { select: { id: true, plate: true } } } },
      credentials: { orderBy: { createdAt: "desc" }, select: { keyPrefix: true, createdAt: true, revokedAt: true } },
    },
  });
  if (!device) throw new NotFoundError();
  const to = opts.to ?? new Date();
  const from = opts.from ?? new Date(to.getTime() - 24 * 3_600_000);
  const positions = await db.position.findMany({
    where: { deviceId, recordedAt: { gte: from, lte: to } },
    orderBy: { recordedAt: "asc" },
    take: 2000,
  });
  return { device, positions, from, to };
}

// ---------------------------------------------------------------- Autenticação e ingestão (TEL-003/004/005)

/** Valida `Authorization: Bearer mld_…`. Devolve o dispositivo activo, ou null. */
export async function authenticateDevice(authorization: string | null, now = new Date()) {
  const token = authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const match = token?.match(DEVICE_KEY_RE);
  if (!token || !match) return null;
  const cred = await prisma.deviceCredential.findUnique({
    where: { keyPrefix: match[1] },
    include: { device: true, organization: { select: { status: true } } },
  });
  if (!cred || cred.revokedAt || cred.device.status !== "ACTIVE" || cred.organization.status !== "ACTIVE") return null;
  const expected = Buffer.from(cred.keyHash);
  const actual = Buffer.from(hashToken(token));
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  if (!cred.lastUsedAt || now.getTime() - cred.lastUsedAt.getTime() > 60_000) {
    await prisma.deviceCredential.update({ where: { id: cred.id }, data: { lastUsedAt: now } });
  }
  return { ...cred.device, credentialId: cred.id };
}

type AuthenticatedDevice = NonNullable<Awaited<ReturnType<typeof authenticateDevice>>>;
type Device = Omit<AuthenticatedDevice, "credentialId">;

async function raiseAlert(
  tx: Tx,
  device: Device,
  a: {
    ruleId: string;
    kind: AlertRuleKind;
    vehicleId: string | null;
    occurredAt: Date;
    lat?: number;
    lng?: number;
    details: Record<string, unknown>;
  },
) {
  const alert = await tx.telemetryAlert.create({
    data: {
      organizationId: device.organizationId,
      ruleId: a.ruleId,
      deviceId: device.id,
      vehicleId: a.vehicleId,
      kind: a.kind,
      occurredAt: a.occurredAt,
      latitude: a.lat ?? null,
      longitude: a.lng ?? null,
      details: a.details as Prisma.InputJsonValue,
    },
  });
  await emitEvent(tx, {
    organizationId: device.organizationId,
    type: "telemetry.alert_raised",
    occurredAt: a.occurredAt,
    source: `device:${device.id}`,
    resource: { type: "TelemetryAlert", id: alert.id },
    data: {
      alertId: alert.id,
      kind: a.kind,
      ruleId: a.ruleId,
      deviceId: device.id,
      vehicleId: a.vehicleId,
      ...a.details,
    },
  });
  return alert;
}

/**
 * Lote de posições de um dispositivo. Reenvios (mesmo messageId) são ignorados; posições antigas recebidas fora
 * de ordem ficam no histórico mas não mudam o estado (última posição, geofences, alertas).
 */
export async function ingestPositions(device: AuthenticatedDevice, batch: PositionBatch, now = new Date()) {
  return tenantDb(device.organizationId).$transaction(async (tx) => {
    // Um lote de cada vez por dispositivo: deduplicação e transições de geofence sem corridas.
    const current = await lockDevice(tx, device.id, device.organizationId);
    if (current.status !== "ACTIVE") throw new InvalidStateError("tel.errors.deviceRevoked");
    // Rotação/revogação também bloqueiam o dispositivo: com o bloqueio, a chave usada tem de continuar válida.
    const cred = await tx.deviceCredential.findUnique({
      where: { id: device.credentialId },
      select: { revokedAt: true },
    });
    if (!cred || cred.revokedAt) throw new InvalidStateError("tel.errors.keyRevoked");
    const binding = await tx.deviceBinding.findFirst({ where: { deviceId: device.id, unboundAt: null } });
    const vehicleId = binding?.vehicleId ?? null;

    const items = batch.positions.map((p) => ({
      ...p,
      lat: Math.round(p.lat * 1e6) / 1e6,
      lng: Math.round(p.lng * 1e6) / 1e6,
      messageId: p.messageId ?? derivedMessageId(p),
    }));
    const valid = items.filter((p) => isAcceptableTimestamp(p.recordedAt, now));
    const unique = [...new Map(valid.map((p) => [p.messageId, p])).values()];
    const seen = new Set(
      (
        await tx.position.findMany({
          where: { deviceId: device.id, messageId: { in: unique.map((p) => p.messageId) } },
          select: { messageId: true },
        })
      ).map((p) => p.messageId),
    );
    const fresh = unique.filter((p) => !seen.has(p.messageId)).sort((a, b) => +a.recordedAt - +b.recordedAt);
    if (fresh.length) {
      await tx.position.createMany({
        data: fresh.map((p) => ({
          organizationId: device.organizationId,
          deviceId: device.id,
          vehicleId,
          messageId: p.messageId,
          recordedAt: p.recordedAt,
          receivedAt: now,
          latitude: p.lat,
          longitude: p.lng,
          speedKmh: p.speedKmh ?? null,
          headingDeg: p.headingDeg ?? null,
          accuracyM: p.accuracyM ?? null,
        })),
      });
    }

    const newer = fresh.filter((p) => !current.lastRecordedAt || p.recordedAt > current.lastRecordedAt);
    let entered = 0;
    let exited = 0;
    let alerts = 0;
    if (newer.length) {
      const [fenceRows, rules, states] = await Promise.all([
        tx.geofence.findMany({ where: { active: true } }),
        tx.alertRule.findMany({ where: { active: true } }),
        tx.deviceGeofenceState.findMany({ where: { deviceId: device.id } }),
      ]);
      const fences: Fence[] = fenceRows.map((f) => ({
        id: f.id,
        centerLat: Number(f.centerLat),
        centerLng: Number(f.centerLng),
        radiusM: f.radiusM,
      }));
      const names = new Map(fenceRows.map((f) => [f.id, f.name]));
      const inside = new Map(states.map((s) => [s.geofenceId, s.inside]));
      const known = new Set(states.map((s) => s.geofenceId));
      const overspeedOpen = new Set(
        (
          await tx.telemetryAlert.findMany({
            where: { deviceId: device.id, kind: "OVERSPEED", status: { not: "RESOLVED" } },
            select: { ruleId: true },
          })
        ).map((a) => a.ruleId),
      );

      for (const p of newer) {
        for (const t of fenceTransitions(p, fences, inside)) {
          inside.set(t.fenceId, t.entered);
          if (t.entered) entered++;
          else exited++;
          const data = { geofenceId: t.fenceId, geofenceName: names.get(t.fenceId), deviceId: device.id, vehicleId };
          if (known.has(t.fenceId)) {
            await tx.deviceGeofenceState.updateMany({
              where: { deviceId: device.id, geofenceId: t.fenceId },
              data: { inside: t.entered, changedAt: p.recordedAt },
            });
          } else {
            known.add(t.fenceId);
            await tx.deviceGeofenceState.create({
              data: {
                organizationId: device.organizationId,
                deviceId: device.id,
                geofenceId: t.fenceId,
                inside: t.entered,
                changedAt: p.recordedAt,
              },
            });
          }
          await emitEvent(tx, {
            organizationId: device.organizationId,
            type: t.entered ? "telemetry.geofence_entered" : "telemetry.geofence_exited",
            occurredAt: p.recordedAt,
            source: `device:${device.id}`,
            resource: { type: "Geofence", id: t.fenceId },
            data: { ...data, latitude: p.lat, longitude: p.lng },
          });
          const kind: AlertRuleKind = t.entered ? "GEOFENCE_ENTER" : "GEOFENCE_EXIT";
          for (const r of rules.filter((r) => r.kind === kind && r.geofenceId === t.fenceId)) {
            await raiseAlert(tx, device, {
              ruleId: r.id,
              kind,
              vehicleId,
              occurredAt: p.recordedAt,
              lat: p.lat,
              lng: p.lng,
              details: { ruleName: r.name, geofenceName: names.get(t.fenceId) },
            });
            alerts++;
          }
        }
        if (p.speedKmh !== undefined) {
          for (const r of rules.filter((r) => r.kind === "OVERSPEED" && r.speedLimitKmh !== null)) {
            if (p.speedKmh > r.speedLimitKmh! && !overspeedOpen.has(r.id)) {
              overspeedOpen.add(r.id);
              await raiseAlert(tx, device, {
                ruleId: r.id,
                kind: "OVERSPEED",
                vehicleId,
                occurredAt: p.recordedAt,
                lat: p.lat,
                lng: p.lng,
                details: { ruleName: r.name, speedKmh: p.speedKmh, limitKmh: r.speedLimitKmh },
              });
              alerts++;
            }
          }
        }
      }
      const last = newer[newer.length - 1];
      await tx.telemetryDevice.update({
        where: { id: device.id },
        data: {
          lastRecordedAt: last.recordedAt,
          lastLatitude: last.lat,
          lastLongitude: last.lng,
          lastSpeedKmh: last.speedKmh ?? null,
        },
      });
      await emitEvent(tx, {
        organizationId: device.organizationId,
        type: "telemetry.position_received",
        occurredAt: last.recordedAt,
        source: `device:${device.id}`,
        resource: { type: "TelemetryDevice", id: device.id },
        data: {
          deviceId: device.id,
          vehicleId,
          latitude: last.lat,
          longitude: last.lng,
          speedKmh: last.speedKmh ?? null,
          recordedAt: last.recordedAt.toISOString(),
          count: fresh.length,
        },
      });
    }
    // Falha de sinal que a varredura não apanhou (corre com pouca frequência): regista-a ao reconectar.
    const prevSeen = current.lastSeenAt;
    if (prevSeen) {
      const offlineRules = await tx.alertRule.findMany({
        where: { organizationId: device.organizationId, kind: "DEVICE_OFFLINE", active: true },
      });
      for (const rule of offlineRules) {
        const limitMs = rule.offlineMinutes! * 60_000;
        if (now.getTime() - prevSeen.getTime() <= limitMs) continue;
        const covered = await tx.telemetryAlert.findFirst({
          where: { ruleId: rule.id, deviceId: device.id, occurredAt: { gt: prevSeen } },
          select: { id: true },
        });
        if (covered) continue;
        // Não antes da criação da regra (regra criada a meio de uma falha já longa).
        const occurredAt = new Date(Math.max(prevSeen.getTime() + limitMs, rule.createdAt.getTime()));
        // A viatura em que o dispositivo estava quando o limite foi ultrapassado, não a actual.
        const then = await tx.deviceBinding.findFirst({
          where: {
            deviceId: device.id,
            boundAt: { lte: occurredAt },
            OR: [{ unboundAt: null }, { unboundAt: { gt: occurredAt } }],
          },
          select: { vehicleId: true },
        });
        await raiseAlert(tx, current, {
          ruleId: rule.id,
          kind: "DEVICE_OFFLINE",
          vehicleId: then?.vehicleId ?? null,
          occurredAt,
          details: {
            ruleName: rule.name,
            offlineMinutes: rule.offlineMinutes,
            lastSeenAt: prevSeen.toISOString(),
            reconnectedAt: now.toISOString(),
          },
        });
        alerts++;
      }
    }
    // O dispositivo voltou a comunicar: fecha os alertas de "sem sinal".
    await tx.telemetryDevice.update({ where: { id: device.id }, data: { lastSeenAt: now } });
    await tx.telemetryAlert.updateMany({
      where: { deviceId: device.id, kind: "DEVICE_OFFLINE", status: { not: "RESOLVED" } },
      data: { status: "RESOLVED", resolvedAt: now },
    });
    return {
      accepted: fresh.length,
      duplicates: valid.length - fresh.length,
      rejected: items.length - valid.length,
      geofencesEntered: entered,
      geofencesExited: exited,
      alertsRaised: alerts,
    };
  });
}

/** Dispositivos activos sem comunicar há mais do que o limite de uma regra DEVICE_OFFLINE (um alerta aberto por regra). */
export async function sweepOfflineDevices(now = new Date(), organizationId?: string) {
  const rules = await prisma.alertRule.findMany({
    where: { kind: "DEVICE_OFFLINE", active: true, ...(organizationId ? { organizationId } : {}) },
  });
  let raised = 0;
  for (const rule of rules) {
    const cutoff = new Date(now.getTime() - rule.offlineMinutes! * 60_000);
    const quiet = await prisma.telemetryDevice.findMany({
      where: {
        organizationId: rule.organizationId,
        status: "ACTIVE",
        OR: [{ lastSeenAt: { lt: cutoff } }, { lastSeenAt: null, createdAt: { lt: cutoff } }],
        alerts: { none: { ruleId: rule.id, status: { not: "RESOLVED" } } },
      },
      take: 500,
    });
    for (const d of quiet) {
      const created = await tenantDb(rule.organizationId)
        .$transaction(async (tx) => {
          const locked = await lockDevice(tx, d.id, rule.organizationId);
          // Revalida com o dispositivo bloqueado: pode ter comunicado ou ter sido revogado entretanto.
          if (locked.status !== "ACTIVE" || (locked.lastSeenAt && locked.lastSeenAt >= cutoff)) return false;
          const open = await tx.telemetryAlert.findFirst({
            where: { ruleId: rule.id, deviceId: d.id, status: { not: "RESOLVED" } },
            select: { id: true },
          });
          if (open) return false;
          const binding = await tx.deviceBinding.findFirst({ where: { deviceId: d.id, unboundAt: null } });
          await raiseAlert(tx, locked, {
            ruleId: rule.id,
            kind: "DEVICE_OFFLINE",
            vehicleId: binding?.vehicleId ?? null,
            occurredAt: now,
            details: {
              ruleName: rule.name,
              offlineMinutes: rule.offlineMinutes,
              lastSeenAt: locked.lastSeenAt?.toISOString() ?? null,
            },
          });
          return true;
        })
        .catch(() => false);
      if (created) raised++;
    }
  }
  return { raised };
}

// ---------------------------------------------------------------- Geofences e regras (TEL-006/007)

export async function listGeofences(ctx: ActorContext) {
  assertPermission(ctx, "tel.devices.read");
  return tenantDb(ctx.organizationId).geofence.findMany({ orderBy: [{ active: "desc" }, { name: "asc" }] });
}

export async function createGeofence(ctx: ActorContext, input: GeofenceInput) {
  assertPermission(ctx, "tel.geofences.manage");
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    const fence = await tx.geofence.create({
      data: { ...input, organizationId: ctx.organizationId, createdById: ctx.userId },
    });
    await recordAudit(tx, ctx, {
      action: "telemetry.geofence.created",
      entityType: "Geofence",
      entityId: fence.id,
      after: input,
    });
    return fence;
  });
}

export async function setGeofenceActive(ctx: ActorContext, id: string, active: boolean) {
  assertPermission(ctx, "tel.geofences.manage");
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    const fence = await tx.geofence.findFirst({ where: { id } });
    if (!fence) throw new NotFoundError();
    await tx.geofence.update({ where: { id }, data: { active } });
    // Ao desactivar, esquece o estado dentro/fora: ao reactivar, a primeira posição dentro conta como entrada.
    if (!active) await tx.deviceGeofenceState.deleteMany({ where: { geofenceId: id } });
    await recordAudit(tx, ctx, {
      action: active ? "telemetry.geofence.activated" : "telemetry.geofence.deactivated",
      entityType: "Geofence",
      entityId: id,
      before: { active: fence.active },
      after: { active },
    });
  });
}

export async function listAlertRules(ctx: ActorContext) {
  assertPermission(ctx, "tel.devices.read");
  return tenantDb(ctx.organizationId).alertRule.findMany({
    orderBy: [{ active: "desc" }, { name: "asc" }],
    include: { geofence: { select: { name: true } } },
  });
}

export async function createAlertRule(ctx: ActorContext, input: AlertRuleInput) {
  assertPermission(ctx, "tel.geofences.manage");
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    const geofenceBased = input.kind === "GEOFENCE_ENTER" || input.kind === "GEOFENCE_EXIT";
    if (geofenceBased) {
      const fence = await tx.geofence.findFirst({ where: { id: input.geofenceId! }, select: { id: true } });
      if (!fence) throw new NotFoundError("tel.errors.geofenceNotFound");
    }
    const rule = await tx.alertRule.create({
      data: {
        organizationId: ctx.organizationId,
        name: input.name,
        kind: input.kind,
        geofenceId: geofenceBased ? input.geofenceId : null,
        speedLimitKmh: input.kind === "OVERSPEED" ? (input.speedLimitKmh ?? null) : null,
        offlineMinutes: input.kind === "DEVICE_OFFLINE" ? (input.offlineMinutes ?? null) : null,
        createdById: ctx.userId,
      },
    });
    await recordAudit(tx, ctx, {
      action: "telemetry.rule.created",
      entityType: "AlertRule",
      entityId: rule.id,
      after: rule,
    });
    return rule;
  });
}

export async function setAlertRuleActive(ctx: ActorContext, id: string, active: boolean) {
  assertPermission(ctx, "tel.geofences.manage");
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    const rule = await tx.alertRule.findFirst({ where: { id } });
    if (!rule) throw new NotFoundError();
    await tx.alertRule.update({ where: { id }, data: { active } });
    await recordAudit(tx, ctx, {
      action: active ? "telemetry.rule.activated" : "telemetry.rule.deactivated",
      entityType: "AlertRule",
      entityId: id,
      before: { active: rule.active },
      after: { active },
    });
  });
}

// ---------------------------------------------------------------- Alertas

export async function listAlerts(ctx: ActorContext, status?: TelemetryAlertStatus) {
  assertPermission(ctx, "tel.alerts.read");
  const db = tenantDb(ctx.organizationId);
  const query = (where: Prisma.TelemetryAlertWhereInput, take: number) =>
    db.telemetryAlert.findMany({
      where,
      orderBy: { occurredAt: "desc" },
      take,
      include: {
        device: { select: { id: true, name: true } },
        vehicle: { select: { plate: true } },
        rule: { select: { name: true } },
      },
    });
  if (status) return query({ status }, 200);
  // Por tratar primeiro, com limite próprio; depois os resolvidos nas últimas 24 h (ex.: falhas de sinal já terminadas).
  const [pending, resolved] = await Promise.all([
    query({ status: { not: "RESOLVED" } }, 200),
    query({ status: "RESOLVED", resolvedAt: { gte: new Date(Date.now() - 86_400_000) } }, 50),
  ]);
  return [...pending, ...resolved];
}

const ALERT_NEXT = {
  acknowledge: { from: ["OPEN"], to: "ACKNOWLEDGED" },
  resolve: { from: ["OPEN", "ACKNOWLEDGED"], to: "RESOLVED" },
} as const;
export type AlertTransition = keyof typeof ALERT_NEXT;
export const isAlertTransition = (t: string): t is AlertTransition => t in ALERT_NEXT;

export async function transitionAlert(ctx: ActorContext, id: string, transition: AlertTransition) {
  assertPermission(ctx, "tel.alerts.manage");
  const def = ALERT_NEXT[transition];
  return tenantDb(ctx.organizationId).$transaction(async (tx) => {
    const alert = await tx.telemetryAlert.findFirst({ where: { id } });
    if (!alert) throw new NotFoundError();
    const now = new Date();
    const { count } = await tx.telemetryAlert.updateMany({
      where: { id, status: { in: [...def.from] } },
      data:
        def.to === "ACKNOWLEDGED"
          ? { status: def.to, acknowledgedAt: now, acknowledgedById: ctx.userId }
          : { status: def.to, resolvedAt: now, resolvedById: ctx.userId },
    });
    if (count !== 1) throw new InvalidStateError("tel.errors.alertState");
    await recordAudit(tx, ctx, {
      action: `telemetry.alert.${transition}`,
      entityType: "TelemetryAlert",
      entityId: id,
      before: { status: alert.status },
      after: { status: def.to },
    });
  });
}
