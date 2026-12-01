import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { manualEntrySchema, referralSchema } from "@/modules/fin/schemas";
import {
  createManualEntry,
  endReferral,
  listOrganizationLedger,
  listPlatformLedger,
  recordTransportCommission,
  reverseEntry,
  setReferral,
} from "@/modules/fin/services/ledger.service";
import { createActiveCompany, resetDatabase, superAdminContext } from "./helpers";

type Company = Awaited<ReturnType<typeof createActiveCompany>>;
let Client: Company;
let Carrier: Company;
let Partner: Company;
let Other: Company;

beforeEach(async () => {
  await resetDatabase();
  Client = await createActiveCompany();
  Carrier = await createActiveCompany({ organizationType: "TRANSPORTER" });
  Partner = await createActiveCompany({ organizationType: "OTHER" });
  Other = await createActiveCompany();
});

function commission(sourceId: string, gross = "100000") {
  return prisma.$transaction((tx) =>
    recordTransportCommission(tx, null, {
      source: "FREIGHT_REQUEST",
      sourceId,
      shipmentId: null,
      clientOrganizationId: Client.organization.id,
      carrierOrganizationId: Carrier.organization.id,
      currency: "AOA",
      gross,
      description: `Frete ${sourceId}`,
      occurredAt: new Date(),
    }),
  );
}

async function refer() {
  return setReferral(
    await superAdminContext(),
    referralSchema.parse({ clientNif: Client.organization.nif, partnerNif: Partner.organization.nif }),
  );
}

describe("Razão financeiro", () => {
  it("divide a comissão com o parceiro comercial e projecta cada papel", async () => {
    await refer();
    const e = await commission("req-1");
    expect([e.grossAmount, e.carrierAmount, e.platformAmount, e.partnerAmount].map(String)).toEqual([
      "100000",
      "90000",
      "10000",
      "1000",
    ]);
    expect(e.reference).toMatch(/^FIN-\d{4}-000001$/);
    expect((await commission("req-1")).id).toBe(e.id);

    const client = (await listOrganizationLedger(Client.ctx)).entries;
    expect(client).toHaveLength(1);
    expect(client[0]).toMatchObject({ perspective: "CLIENT", amount: "100000", commission: null });
    const carrier = (await listOrganizationLedger(Carrier.ctx)).entries;
    expect(carrier[0]).toMatchObject({ perspective: "CARRIER", amount: "90000", commission: "10000" });
    const partner = (await listOrganizationLedger(Partner.ctx)).entries;
    expect(partner[0]).toMatchObject({ perspective: "PARTNER", amount: "1000", description: null, shipmentId: null });
    expect((await listOrganizationLedger(Other.ctx)).entries).toHaveLength(0);

    // Totais vêm de todo o razão, não só da página carregada.
    await commission("req-1b", "50000");
    const page = await listOrganizationLedger(Client.ctx, 1);
    expect(page.entries).toHaveLength(1);
    expect(page.totals).toEqual([
      { perspective: "CLIENT", businessLine: "MARKETPLACE", currency: "AOA", amount: "150000.00" },
    ]);

    const audit = await prisma.auditLog.findFirst({ where: { action: "finance.entry.charge", entityId: e.id } });
    expect(audit?.organizationId).toBe(Client.organization.id);
    expect(audit?.after).not.toHaveProperty("partnerAmount");
    const [event] = await prisma.outboxEvent.findMany({ where: { type: "finance.entry_recorded", resourceId: e.id } });
    expect(event.payload).toMatchObject({ grossAmount: "100000" });
    expect(event.payload).not.toHaveProperty("partnerAmount");
    expect(event.payload).not.toHaveProperty("carrierAmount");
  });

  it("corrige com estornos e nunca por edição", async () => {
    const e = await commission("req-2");
    await expect(reverseEntry(Client.ctx, e.id, "erro")).rejects.toThrow();
    const root = await superAdminContext();
    const r = await reverseEntry(root, e.id, "preço errado");
    expect(r).toMatchObject({ kind: "REVERSAL", reversesId: e.id, reason: "preço errado" });
    expect([r.grossAmount, r.carrierAmount, r.platformAmount].map(String)).toEqual(["-100000", "-90000", "-10000"]);
    await expect(reverseEntry(root, e.id, "de novo")).rejects.toThrow("fin.errors.alreadyReversed");
    await expect(reverseEntry(root, r.id, "x")).rejects.toThrow("fin.errors.cannotReverseReversal");

    const { totals } = await listOrganizationLedger(Client.ctx);
    expect((await listOrganizationLedger(Client.ctx)).entries.find((x) => x.id === r.id)?.reason).toBe("preço errado");
    expect(totals).toEqual([expect.objectContaining({ perspective: "CLIENT", amount: "0.00" })]);
    const platform = await listPlatformLedger(root);
    const found = await listPlatformLedger(root, { q: e.reference.toLowerCase() }, 1);
    expect(found.entries.map((x) => x.id)).toEqual([e.id]);
    expect((await listPlatformLedger(root, { q: Client.organization.nif })).entries).toHaveLength(2);
    expect(platform.totals[0]).toMatchObject({ businessLine: "MARKETPLACE", gross: "0.00", platformNet: "0.00" });

    await expect(prisma.financialEntry.update({ where: { id: e.id }, data: { reason: "x" } })).rejects.toThrow(
      /append-only/,
    );
    await expect(prisma.financialEntry.delete({ where: { id: r.id } })).rejects.toThrow(/append-only/);
    await expect(
      prisma.financialEntry.create({
        data: {
          organizationId: Client.organization.id,
          reference: "FIN-X",
          businessLine: "SAAS",
          kind: "REVERSAL",
          source: "MANUAL",
          description: "x",
          currency: "AOA",
          grossAmount: -1,
          platformAmount: -1,
          idempotencyKey: "x",
        },
      }),
    ).rejects.toThrow();
  });

  it("cobranças e ajustes manuais da plataforma", async () => {
    const root = await superAdminContext();
    await refer();
    const nif = Client.organization.nif;
    const charge = await createManualEntry(
      root,
      manualEntrySchema.parse({
        organizationNif: nif,
        businessLine: "SAAS",
        kind: "CHARGE",
        description: "Plano Pro",
        amount: "25000",
      }),
    );
    expect([charge.platformAmount, charge.partnerAmount, charge.carrierAmount].map(String)).toEqual([
      "25000",
      "2500",
      "0",
    ]);
    const base = { organizationNif: nif, businessLine: "TRUST", description: "Ajuste" };
    expect(manualEntrySchema.safeParse({ ...base, kind: "CHARGE", amount: "1", currency: "EU1" }).success).toBe(false);
    await expect(
      createManualEntry(root, manualEntrySchema.parse({ ...base, kind: "CHARGE", amount: "-10" })),
    ).rejects.toThrow("fin.errors.negativeCharge");
    await expect(
      createManualEntry(root, manualEntrySchema.parse({ ...base, kind: "ADJUSTMENT", amount: "-10" })),
    ).rejects.toThrow("fin.errors.reasonRequired");
    const adj = await createManualEntry(
      root,
      manualEntrySchema.parse({ ...base, kind: "ADJUSTMENT", amount: "-10.50", reason: "desconto" }),
    );
    expect([adj.platformAmount, adj.partnerAmount].map(String)).toEqual(["-10.5", "0"]);
    await expect(
      createManualEntry(
        root,
        manualEntrySchema.parse({ ...base, organizationNif: "999999999", kind: "CHARGE", amount: "1" }),
      ),
    ).rejects.toThrow("fin.errors.organizationNotFound");
    await expect(
      createManualEntry(Client.ctx, manualEntrySchema.parse({ ...base, kind: "CHARGE", amount: "1" })),
    ).rejects.toThrow();
  });

  it("mostra os dois papéis quando o parceiro comercial também transporta", async () => {
    await setReferral(
      await superAdminContext(),
      referralSchema.parse({ clientNif: Client.organization.nif, partnerNif: Carrier.organization.nif }),
    );
    await commission("req-4");
    const { entries, totals } = await listOrganizationLedger(Carrier.ctx);
    expect(entries.map((e) => [e.perspective, e.amount]).sort()).toEqual([
      ["CARRIER", "90000"],
      ["PARTNER", "1000"],
    ]);
    expect(totals.map((t) => [t.perspective, t.amount]).sort()).toEqual([
      ["CARRIER", "90000.00"],
      ["PARTNER", "1000.00"],
    ]);
  });

  it("parceiro só recebe enquanto a angariação está activa", async () => {
    const root = await superAdminContext();
    const ref = await refer();
    await expect(
      setReferral(
        root,
        referralSchema.parse({ clientNif: Client.organization.nif, partnerNif: Client.organization.nif }),
      ),
    ).rejects.toThrow("fin.errors.selfReferral");
    await endReferral(root, ref.id);
    await expect(endReferral(root, ref.id)).rejects.toThrow("fin.errors.referralEnded");
    const e = await commission("req-3");
    expect(e.partnerOrganizationId).toBeNull();
    expect(String(e.partnerAmount)).toBe("0");
  });
});
