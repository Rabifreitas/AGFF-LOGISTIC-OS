import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { loadActorContext } from "@/modules/iam/context-loader";
import type { ActorContext } from "@/modules/iam/rbac";
import { acceptInviteAsNewUser, createInvite } from "@/modules/iam/services/invite.service";
import { setMemberStatus } from "@/modules/iam/services/member.service";
import { changePassword } from "@/modules/iam/services/password.service";
import { providerProfileSchema } from "@/modules/mkt/auction-schemas";
import {
  reviewProviderProfile,
  saveProviderProfile,
  submitProviderProfile,
} from "@/modules/mkt/services/auction.service";
import { freightRequestSchema, tariffSchema, vehicleSchema } from "@/modules/odf/schemas";
import { createFreightRequest, saveTariff, saveVehicle } from "@/modules/odf/services/freight.service";
import { POST as login } from "@/app/api/mobile/v1/auth/login/route";
import { POST as logout } from "@/app/api/mobile/v1/auth/logout/route";
import { GET as home } from "@/app/api/mobile/v1/driver/route";
import { POST as online } from "@/app/api/mobile/v1/driver/online/route";
import { POST as location } from "@/app/api/mobile/v1/driver/location/route";
import { POST as respond } from "@/app/api/mobile/v1/offers/[id]/respond/route";
import { POST as advance } from "@/app/api/mobile/v1/trips/[id]/advance/route";
import { createActiveCompany, PASSWORD, resetDatabase, superAdminContext } from "./helpers";

type Company = Awaited<ReturnType<typeof createActiveCompany>>;
let Shipper: Company;
let Carrier: Company;
let driver: ActorContext;
const EMAIL = () => `driver@${Carrier.organization.id}.test`;

function req(path: string, body?: unknown, token?: string) {
  return new NextRequest(`http://localhost/api/mobile/v1${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const noParams = { params: Promise.resolve({}) };
const withId = (id: string) => ({ params: Promise.resolve({ id }) });

async function signIn(email = EMAIL(), password = PASSWORD) {
  const res = await login(req("/auth/login", { email, password }));
  return { status: res.status, body: await res.json() };
}

describe("API da app nativa do motorista", () => {
  beforeEach(async () => {
    await resetDatabase();
    const root = await superAdminContext();
    await saveTariff(
      root,
      tariffSchema.parse({
        category: "CONTAINER_TRUCK",
        baseFee: "60000",
        perKm: "1500",
        minimumFee: "90000",
        stevedoreFee: "7500",
        waybillFee: "2500",
        insuranceRatePct: "0.35",
        active: "on",
      }),
    );
    Shipper = await createActiveCompany();
    Carrier = await createActiveCompany({ organizationType: "TRANSPORTER" });
    const p = await saveProviderProfile(
      Carrier.ctx,
      providerProfileSchema.parse({ modes: ["ROAD"], services: ["TRANSPORT"], countries: "AO" }),
    );
    await submitProviderProfile(Carrier.ctx);
    await reviewProviderProfile(root, p.id, { decision: "verify", validUntil: null, reason: null });
    const { token } = await createInvite(Carrier.ctx, { email: EMAIL(), roleKey: "DRIVER" });
    const { user } = await acceptInviteAsNewUser(token, { name: "Motorista", password: PASSWORD });
    driver = (await loadActorContext(user.id, Carrier.organization.id))!;
    await saveVehicle(
      Carrier.ctx,
      vehicleSchema.parse({ plate: "LD-77-00-AA", category: "CONTAINER_TRUCK", driverUserId: driver.userId }),
    );
  });

  it("login devolve token de 30 dias guardado só como hash; credenciais erradas e não-motoristas são recusados", async () => {
    const ok = await signIn();
    expect(ok.status).toBe(200);
    expect(ok.body.data.token).toMatch(/^mlm_[A-Za-z0-9_-]{43}$/);
    const session = await prisma.session.findFirstOrThrow({ where: { userId: driver.userId, revokedAt: null } });
    expect(session.tokenHash).not.toContain(ok.body.data.token);
    expect(session.expiresAt.getTime() - Date.now()).toBeGreaterThan(29 * 86_400_000);

    expect((await signIn(EMAIL(), "wrong-password")).body.error.code).toBe("invalid_credentials");
    const buyerEmail = `buyer@${Carrier.organization.id}.test`;
    const invite = await createInvite(Carrier.ctx, { email: buyerEmail, roleKey: "PROCUREMENT_OFFICER" });
    const { user: buyer } = await acceptInviteAsNewUser(invite.token, { name: "Compras", password: PASSWORD });
    const denied = await signIn(buyerEmail);
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe("not_driver");
    expect(await prisma.session.count({ where: { userId: buyer.id, revokedAt: null } })).toBe(0);

    const shipperBuyer = await prisma.role.findFirstOrThrow({
      where: { key: "PROCUREMENT_OFFICER", organizationId: null },
    });
    await prisma.membership.create({
      data: {
        userId: driver.userId,
        organizationId: Shipper.organization.id,
        roleId: shipperBuyer.id,
        createdAt: new Date(Date.now() - 86_400_000),
      },
    });
    const multi = await signIn();
    expect(multi.status).toBe(200);
    const me = await home(req("/driver", undefined, multi.body.data.token), noParams);
    expect((await me.json()).data.user.organization).toBe(Carrier.organization.name);

    expect((await home(req("/driver"), noParams)).status).toBe(401);
    expect((await home(req("/driver", undefined, "mlm_" + "x".repeat(43)), noParams)).status).toBe(401);
  });

  it("corrida completa: online, oferta no ping de GPS, aceitar, passos e código de entrega", async () => {
    const { token } = (await signIn()).body.data;
    expect(
      (await online(req("/driver/online", { online: true, location: { lat: -8.805, lng: 13.245 } }, token), noParams))
        .status,
    ).toBe(200);
    const r = await createFreightRequest(
      Shipper.ctx,
      freightRequestSchema.parse({
        category: "CONTAINER_TRUCK",
        pickupPlace: "LUANDA_PORT",
        dropoffPlace: "VIANA",
        cargoDescription: "Contentor 40' HC",
        weightKg: "24500",
        containerType: "40HC",
        stevedores: "0",
      }),
    );
    const ping = await (await location(req("/driver/location", { lat: -8.806, lng: 13.246 }, token), noParams)).json();
    expect(ping.data.offer?.id).toBeTruthy();
    const h = await (await home(req("/driver", undefined, token), noParams)).json();
    expect(h.data.offer.request).not.toHaveProperty("pickupAddress");
    for (const k of ["pickupLat", "pickupLng", "dropoffLat", "dropoffLng", "priceBreakdown"]) {
      expect(h.data.offer.request).not.toHaveProperty(k);
    }
    expect(h.data.vehicle.plate).toBe("LD-77-00-AA");

    expect(
      (await respond(req(`/offers/${ping.data.offer.id}/respond`, { accept: true }, token), withId(ping.data.offer.id)))
        .status,
    ).toBe(200);
    expect((await advance(req(`/trips/${r.id}/advance`, { step: "arrive" }, token), withId(r.id))).status).toBe(200);
    expect((await advance(req(`/trips/${r.id}/advance`, { step: "pickUp" }, token), withId(r.id))).status).toBe(200);
    const bad = await advance(
      req(`/trips/${r.id}/advance`, { step: "deliver", deliveryCode: "0000000" }, token),
      withId(r.id),
    );
    expect(bad.status).toBe(409);
    expect((await bad.json()).error.message).toBe("odf.errors.badCode");
    const { deliveryCode } = await prisma.freightRequest.findUniqueOrThrow({ where: { id: r.id } });
    expect(
      (await advance(req(`/trips/${r.id}/advance`, { step: "deliver", deliveryCode }, token), withId(r.id))).status,
    ).toBe(200);
    expect((await advance(req(`/trips/${r.id}/advance`, { step: "fly" }, token), withId(r.id))).status).toBe(422);

    const after = await (await home(req("/driver", undefined, token), noParams)).json();
    expect(after.data.trip).toBeNull();
    expect(after.data.done).toHaveLength(1);
  });

  it("logout, troca de password e suspensão cortam o acesso do token", async () => {
    const a = (await signIn()).body.data.token;
    await online(req("/driver/online", { online: true, location: { lat: -8.805, lng: 13.245 } }, a), noParams);
    expect((await prisma.driverPresence.findUniqueOrThrow({ where: { userId: driver.userId } })).online).toBe(true);
    expect((await logout(req("/auth/logout", {}, a))).status).toBe(204);
    expect((await prisma.driverPresence.findUniqueOrThrow({ where: { userId: driver.userId } })).online).toBe(false);
    expect((await home(req("/driver", undefined, a), noParams)).status).toBe(401);

    const b = (await signIn()).body.data.token;
    await changePassword(driver.userId, undefined, PASSWORD, "N3wSecret!pw-long");
    expect((await home(req("/driver", undefined, b), noParams)).status).toBe(401);

    const c = (await signIn(EMAIL(), "N3wSecret!pw-long")).body.data.token;
    await setMemberStatus(Carrier.ctx, driver.membershipId, "SUSPENDED");
    expect((await home(req("/driver", undefined, c), noParams)).status).toBe(403);
  });
});
