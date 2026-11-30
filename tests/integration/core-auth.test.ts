import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { openSecret } from "@/lib/secret-box";
import { totpAt, totpStep } from "@/lib/totp";
import { createApiClient, listApiClients, revokeApiClient } from "@/modules/api/api-client.service";
import { emitEvent } from "@/modules/events/outbox";
import { loadActorContext } from "@/modules/iam/context-loader";
import { authenticate } from "@/modules/iam/services/auth.service";
import {
  confirmMfaEnrollment,
  disableMfa,
  startMfaEnrollment,
  verifyMfaCode,
} from "@/modules/iam/services/mfa.service";
import {
  addVerification,
  createPartner,
  reviewVerification,
  transitionPartner,
} from "@/modules/mkt/services/partner.service";
import { partnerSchema, verificationSchema } from "@/modules/mkt/schemas";
import { itemSchema, shipmentSchema, stopSchema } from "@/modules/shp/schemas";
import { addItem, addStop, createShipment, transitionShipment } from "@/modules/shp/services/shipment.service";
import { GET as listShipmentsRoute } from "@/app/api/v1/shipments/route";
import { GET as getShipmentRoute } from "@/app/api/v1/shipments/[id]/route";
import { GET as listTrackingRoute, POST as postTrackingRoute } from "@/app/api/v1/shipments/[id]/tracking-events/route";
import { GET as eventsRoute } from "@/app/api/v1/events/route";
import { createActiveCompany, PASSWORD, resetDatabase } from "./helpers";

type Company = Awaited<ReturnType<typeof createActiveCompany>>;
let A: Company;
let B: Company;

beforeEach(async () => {
  await resetDatabase();
  A = await createActiveCompany();
  B = await createActiveCompany();
});

const codeFor = async (userId: string, at = new Date()) => {
  const u = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  return totpAt(openSecret((u.mfaSecret ?? u.mfaPendingSecret)!), totpStep(at));
};

async function enableMfa(userId: string, at = new Date()) {
  await startMfaEnrollment(userId);
  return confirmMfaEnrollment(userId, await codeFor(userId, at), {}, at);
}

describe("MFA (TOTP)", () => {
  it("activa com código válido, pede o segundo factor no login e impede reutilização do código", async () => {
    await startMfaEnrollment(A.user.id);
    await expect(confirmMfaEnrollment(A.user.id, "000000")).rejects.toThrow("mfa.errors.invalidCode");
    const t0 = new Date(Date.now() - 60_000);
    const recovery = await confirmMfaEnrollment(A.user.id, await codeFor(A.user.id, t0), {}, t0);
    expect(recovery).toHaveLength(10);
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: A.user.id } });
    expect(stored.mfaEnabled).toBe(true);
    expect(stored.mfaSecret).toMatch(/^v1\./);
    expect(stored.mfaPendingSecret).toBeNull();

    expect(await authenticate(A.user.email, PASSWORD)).toEqual({ ok: false, code: "mfa_required" });
    expect(await authenticate(A.user.email, PASSWORD, {}, "123456")).toMatchObject({ ok: false, code: "mfa_invalid" });
    const code = await codeFor(A.user.id);
    expect(await authenticate(A.user.email, PASSWORD, {}, code)).toMatchObject({ ok: true });
    // O mesmo código (mesmo passo) não pode ser usado duas vezes.
    expect(await authenticate(A.user.email, PASSWORD, {}, code)).toMatchObject({ ok: false, code: "mfa_invalid" });
    // Palavra-passe errada nunca chega ao segundo factor.
    expect(await authenticate(A.user.email, "wrong-password!", {}, code)).toMatchObject({
      code: "invalid_credentials",
    });
  });

  it("códigos de recuperação são de uso único; desactivar exige palavra-passe e código", async () => {
    const [first] = await enableMfa(A.user.id, new Date(Date.now() - 60_000));
    expect(await verifyMfaCode(A.user.id, first.toLowerCase())).toBe(true);
    expect(await verifyMfaCode(A.user.id, first)).toBe(false);
    await expect(disableMfa(A.user.id, "wrong-password!", await codeFor(A.user.id))).rejects.toThrow(
      "account.wrongPassword",
    );
    await disableMfa(A.user.id, PASSWORD, await codeFor(A.user.id));
    const u = await prisma.user.findUniqueOrThrow({ where: { id: A.user.id } });
    expect(u.mfaEnabled).toBe(false);
    expect(await prisma.mfaRecoveryCode.count({ where: { userId: A.user.id } })).toBe(0);
    const actions = (await prisma.auditLog.findMany({ where: { entityId: A.user.id } })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["user.mfa.enabled", "user.mfa.disabled"]));
  });

  it("perfil que exige MFA fica sem permissões até o activar", async () => {
    const previous = process.env.MFA_REQUIRED_ROLES;
    process.env.MFA_REQUIRED_ROLES = "COMPANY_ADMIN";
    try {
      const before = await loadActorContext(A.user.id, A.organization.id);
      expect(before?.mfaSetupRequired).toBe(true);
      expect(before?.permissions.size).toBe(0);
      await enableMfa(A.user.id);
      const after = await loadActorContext(A.user.id, A.organization.id);
      expect(after?.mfaSetupRequired).toBe(false);
      expect(after?.permissions.has("tms.shipments.manage")).toBe(true);
    } finally {
      process.env.MFA_REQUIRED_ROLES = previous;
    }
  });
});

describe("Audit log append-only e outbox imutável", () => {
  it("a BD rejeita UPDATE e DELETE em audit_logs", async () => {
    const log = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: A.organization.id } });
    await expect(prisma.auditLog.update({ where: { id: log.id }, data: { action: "tampered" } })).rejects.toThrow(
      /append-only/,
    );
    await expect(prisma.auditLog.delete({ where: { id: log.id } })).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRaw`UPDATE audit_logs SET after = '{}'::jsonb WHERE id = ${log.id}`).rejects.toThrow(
      /append-only/,
    );
    expect((await prisma.auditLog.findUniqueOrThrow({ where: { id: log.id } })).action).toBe(log.action);
  });

  it("apagar uma organização continua possível (organization_id passa a NULL no audit)", async () => {
    const id = B.organization.id;
    const count = await prisma.auditLog.count({ where: { organizationId: id } });
    expect(count).toBeGreaterThan(0);
    await prisma.organization.delete({ where: { id } });
    expect(await prisma.auditLog.count({ where: { organizationId: id } })).toBe(0);
  });

  it("evento e alteração de domínio são atómicos; o envelope não pode ser alterado", async () => {
    const s = await createShipment(A.ctx, shipmentSchema.parse({ mode: "ROAD", currency: "AOA" }));
    const ev = await prisma.outboxEvent.findFirstOrThrow({ where: { resourceId: s.id } });
    expect(ev).toMatchObject({
      type: "shipment.created",
      schemaVersion: 1,
      source: "web",
      organizationId: A.organization.id,
    });
    await expect(prisma.outboxEvent.update({ where: { id: ev.id }, data: { type: "x" } })).rejects.toThrow(
      /append-only/,
    );
    await prisma.outboxEvent.update({ where: { id: ev.id }, data: { publishedAt: new Date() } });

    // Falha a meio da transacção → nem a expedição nem o evento ficam gravados.
    await expect(
      prisma.$transaction(async (tx) => {
        await emitEvent(tx, {
          organizationId: A.organization.id,
          type: "test.rollback",
          source: "system",
          resource: { type: "Test", id: "1" },
          data: {},
        });
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await prisma.outboxEvent.count({ where: { type: "test.rollback" } })).toBe(0);
  });
});

// ── API v1 ────────────────────────────────────────────────────────────────

const req = (
  url: string,
  token?: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
) =>
  new NextRequest(`http://localhost${url}`, {
    method: init.method ?? "GET",
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
      ...init.headers,
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
const params = (p: Record<string, string> = {}) => ({ params: Promise.resolve(p) });

async function bookedShipment(ctx: Company["ctx"]) {
  const carrier = await createPartner(
    ctx,
    partnerSchema.parse({ name: "Transportes Lobito", type: "TRANSPORTER", country: "AO" }),
  );
  const v = await addVerification(ctx, carrier.id, verificationSchema.parse({ kind: "TRANSPORT_LICENSE" }));
  await reviewVerification(ctx, v.id, "APPROVED");
  await transitionPartner(ctx, carrier.id, "submit");
  await transitionPartner(ctx, carrier.id, "verify");
  const s = await createShipment(
    ctx,
    shipmentSchema.parse({ mode: "ROAD", currency: "AOA", carrierPartnerId: carrier.id }),
  );
  await addStop(
    ctx,
    s.id,
    stopSchema.parse({ type: "PICKUP", address: "Porto de Luanda", city: "Luanda", country: "AO" }),
  );
  await addStop(
    ctx,
    s.id,
    stopSchema.parse({ type: "DELIVERY", address: "Zona Industrial", city: "Lobito", country: "AO" }),
  );
  await addItem(ctx, s.id, itemSchema.parse({ description: "Tubagem", quantity: "12", weightKg: "3400" }));
  await transitionShipment(ctx, s.id, "request");
  await transitionShipment(ctx, s.id, "book");
  return s;
}

describe("Credenciais de API e /api/v1", () => {
  it("autentica, isola por organização e aplica os âmbitos", async () => {
    const sA = await bookedShipment(A.ctx);
    const sB = await bookedShipment(B.ctx);
    const { token } = await createApiClient(A.ctx, { name: "ERP", scopes: ["tms.shipments.read"] });

    expect((await listShipmentsRoute(req("/api/v1/shipments"), params())).status).toBe(401);
    expect((await listShipmentsRoute(req("/api/v1/shipments", `${token}x`), params())).status).toBe(401);

    const list = await listShipmentsRoute(req("/api/v1/shipments", token), params());
    expect(list.status).toBe(200);
    const ids = ((await list.json()).data as { id: string }[]).map((s) => s.id);
    expect(ids).toEqual([sA.id]);

    expect((await getShipmentRoute(req(`/api/v1/shipments/${sB.id}`, token), params({ id: sB.id }))).status).toBe(404);
    const one = await getShipmentRoute(req(`/api/v1/shipments/${sA.id}`, token), params({ id: sA.id }));
    expect((await one.json()).data.stops).toHaveLength(2);

    // Sem trk.events.create → 403; sem integrations.events.read → 403.
    const post = await postTrackingRoute(
      req(`/api/v1/shipments/${sA.id}/tracking-events`, token, { method: "POST", body: { code: "PICKED_UP" } }),
      params({ id: sA.id }),
    );
    expect(post.status).toBe(403);
    expect((await eventsRoute(req("/api/v1/events", token), params())).status).toBe(403);
  });

  it("não permite delegar âmbitos que o administrador não tem nem criar sem permissão", async () => {
    await expect(createApiClient(A.ctx, { name: "Xyz", scopes: ["platform.access"] })).rejects.toThrow(
      "api.errors.scopes",
    );
    const reduced = { ...A.ctx, permissions: new Set([...A.ctx.permissions].filter((p) => p !== "trk.events.create")) };
    await expect(createApiClient(reduced, { name: "Xyz", scopes: ["trk.events.create"] })).rejects.toThrow(
      "errors.forbidden",
    );
    const noManage = {
      ...A.ctx,
      permissions: new Set([...A.ctx.permissions].filter((p) => p !== "iam.api_clients.manage")),
    };
    await expect(createApiClient(noManage, { name: "Xyz", scopes: ["tms.shipments.read"] })).rejects.toThrow(
      "errors.forbidden",
    );
    // A conta de serviço não pode iniciar sessão na web.
    await createApiClient(A.ctx, { name: "Web?", scopes: ["tms.shipments.read"] });
    const svc = await prisma.user.findFirstOrThrow({ where: { kind: "SERVICE" } });
    expect(await authenticate(svc.email, "anything-long-enough")).toMatchObject({
      ok: false,
      code: "invalid_credentials",
    });
  });

  it("regista tracking com Idempotency-Key, emite eventos versionados e revoga", async () => {
    const s = await bookedShipment(A.ctx);
    const { token, client } = await createApiClient(A.ctx, {
      name: "Telemática",
      scopes: ["tms.shipments.read", "trk.events.read", "trk.events.create", "integrations.events.read"],
    });
    const body = { code: "PICKED_UP", occurredAt: "2026-11-30T08:00:00+01:00", latitude: -8.81, longitude: 13.23 };
    const send = (b: unknown, key = "evt-001") =>
      postTrackingRoute(
        req(`/api/v1/shipments/${s.id}/tracking-events`, token, {
          method: "POST",
          body: b,
          headers: { "idempotency-key": key },
        }),
        params({ id: s.id }),
      );

    const first = await send(body);
    expect(first.status).toBe(201);
    const created = (await first.json()).data;
    expect(created).toMatchObject({ code: "PICKED_UP", source: "API", shipmentStatus: "IN_TRANSIT", latitude: -8.81 });
    expect(created.occurredAt).toBe("2026-11-30T07:00:00.000Z");

    const replay = await send(body);
    expect(replay.status).toBe(201);
    expect(replay.headers.get("Idempotent-Replayed")).toBe("true");
    expect((await replay.json()).data.id).toBe(created.id);
    expect(await prisma.trackingEvent.count({ where: { shipmentId: s.id } })).toBe(1);

    expect((await send({ ...body, code: "DEPARTED" })).status).toBe(422);
    expect((await send({ code: "BOGUS" }, "evt-002")).status).toBe(422);
    // Transição inválida (entregar uma expedição em rascunho) → 409, e a chave fica livre para nova tentativa.
    const draft = await createShipment(A.ctx, shipmentSchema.parse({ mode: "ROAD", currency: "AOA" }));
    const invalid = await postTrackingRoute(
      req(`/api/v1/shipments/${draft.id}/tracking-events`, token, {
        method: "POST",
        body: { code: "DELIVERED" },
        headers: { "idempotency-key": "evt-003" },
      }),
      params({ id: draft.id }),
    );
    expect(invalid.status).toBe(409);
    expect(await prisma.apiIdempotencyKey.count({ where: { key: "evt-003" } })).toBe(0);

    const list = await listTrackingRoute(req(`/api/v1/shipments/${s.id}/tracking-events`, token), params({ id: s.id }));
    expect((await list.json()).data).toHaveLength(1);

    const feed = await (await eventsRoute(req("/api/v1/events?limit=200", token), params())).json();
    const types = (feed.data as { type: string }[]).map((e) => e.type);
    expect(types).toEqual(
      expect.arrayContaining(["shipment.created", "shipment.status_changed", "tracking.event_recorded"]),
    );
    const tracked = feed.data.find((e: { type: string }) => e.type === "tracking.event_recorded");
    expect(tracked).toMatchObject({
      schemaVersion: 1,
      source: `api:${client.id}`,
      organizationId: A.organization.id,
      resource: { type: "Shipment", id: s.id },
      occurredAt: "2026-11-30T07:00:00.000Z",
    });
    expect(Date.parse(tracked.receivedAt)).toBeGreaterThan(Date.parse(tracked.occurredAt));
    // Cursor: depois do último não há mais eventos; eventos de B nunca aparecem.
    await bookedShipment(B.ctx);
    const next = await (await eventsRoute(req(`/api/v1/events?after=${feed.nextCursor}`, token), params())).json();
    expect(next.data).toEqual([]);

    await revokeApiClient(A.ctx, client.id);
    expect((await listShipmentsRoute(req("/api/v1/shipments", token), params())).status).toBe(401);
    expect((await listApiClients(A.ctx))[0].revokedAt).not.toBeNull();
    expect(await prisma.auditLog.count({ where: { entityId: client.id } })).toBe(2);
  });

  it("chaves expiradas e de empresas suspensas deixam de funcionar", async () => {
    const { token, client } = await createApiClient(A.ctx, { name: "ERP", scopes: ["tms.shipments.read"] });
    await prisma.apiClient.update({ where: { id: client.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await listShipmentsRoute(req("/api/v1/shipments", token), params())).status).toBe(401);

    const other = await createApiClient(B.ctx, { name: "ERP", scopes: ["tms.shipments.read"] });
    await prisma.organization.update({ where: { id: B.organization.id }, data: { status: "SUSPENDED" } });
    expect((await listShipmentsRoute(req("/api/v1/shipments", other.token), params())).status).toBe(403);
  });
});

describe("Revisão da Fase A", () => {
  it("activar MFA termina as outras sessões; substituir o autenticador exige o código actual", async () => {
    const expiresAt = new Date(Date.now() + 3_600_000);
    const keep = await prisma.session.create({ data: { userId: A.user.id, expiresAt } });
    const other = await prisma.session.create({ data: { userId: A.user.id, expiresAt } });
    const t0 = new Date(Date.now() - 90_000);
    await startMfaEnrollment(A.user.id);
    await confirmMfaEnrollment(A.user.id, await codeFor(A.user.id, t0), {}, t0, { keepSessionId: keep.id });
    expect((await prisma.session.findUniqueOrThrow({ where: { id: keep.id } })).revokedAt).toBeNull();
    expect((await prisma.session.findUniqueOrThrow({ where: { id: other.id } })).revokedAt).not.toBeNull();

    await startMfaEnrollment(A.user.id);
    const pending = await prisma.user.findUniqueOrThrow({ where: { id: A.user.id } });
    const newCode = (at: Date) => totpAt(openSecret(pending.mfaPendingSecret!), totpStep(at));
    const t1 = new Date(Date.now() - 30_000);
    await expect(confirmMfaEnrollment(A.user.id, newCode(t1), {}, t1)).rejects.toThrow(
      "mfa.errors.currentCodeRequired",
    );
    const current = totpAt(openSecret(pending.mfaSecret!), totpStep(t1));
    await confirmMfaEnrollment(A.user.id, newCode(t1), {}, t1, { currentCode: current });
    const after = await prisma.user.findUniqueOrThrow({ where: { id: A.user.id } });
    expect(after.mfaSecret).toBe(pending.mfaPendingSecret);
  });

  it("a chave perde os âmbitos que o emissor deixou de ter; tracking só exige trk.events.read; cursor mantém-se", async () => {
    const s = await bookedShipment(A.ctx);
    const { token: readTracking } = await createApiClient(A.ctx, {
      name: "Leitura",
      scopes: ["trk.events.read", "integrations.events.read"],
    });
    const list = await listTrackingRoute(
      req(`/api/v1/shipments/${s.id}/tracking-events`, readTracking),
      params({ id: s.id }),
    );
    expect(list.status).toBe(200);
    const sB = await bookedShipment(B.ctx);
    expect(
      (await listTrackingRoute(req(`/api/v1/shipments/${sB.id}/tracking-events`, readTracking), params({ id: sB.id })))
        .status,
    ).toBe(404);

    const feed = await (await eventsRoute(req("/api/v1/events", readTracking), params())).json();
    const empty = await (
      await eventsRoute(req(`/api/v1/events?after=${feed.nextCursor}`, readTracking), params())
    ).json();
    expect(empty).toMatchObject({ data: [], nextCursor: feed.nextCursor });

    await prisma.membership.updateMany({ where: { userId: A.user.id }, data: { status: "SUSPENDED" } });
    expect((await eventsRoute(req("/api/v1/events", readTracking), params())).status).toBe(403);
  });
});
