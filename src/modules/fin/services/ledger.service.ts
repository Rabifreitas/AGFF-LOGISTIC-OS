import { Prisma, type BusinessLine, type FinancialEntry, type FinancialSource } from "@prisma/client";
import { prisma } from "@/lib/db";
import { ConflictError, InvalidStateError, NotFoundError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit.service";
import { emitEvent, eventSource } from "@/modules/events/outbox";
import { assertPermission, type ActorContext } from "@/modules/iam/rbac";
import type { tenantDb } from "@/modules/tenancy/tenant-db";
import { formatFinancialReference, fromCents, splitPlatformCharge, splitTransport, toCents } from "../commission";
import type { ManualEntryInput, ReferralInput } from "../schemas";

type Tx = Prisma.TransactionClient;
/** Aceita o cliente base e transacções de tenantDb (o razão não é um modelo com âmbito de tenant). */
export type LedgerTx = Tx | Parameters<Parameters<ReturnType<typeof tenantDb>["$transaction"]>[0]>[0];

async function nextReference(tx: Tx, now: Date) {
  const year = now.getUTCFullYear();
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`financial-ref:${year}`}))`;
  const last = await tx.financialEntry.findFirst({
    where: { reference: { startsWith: `FIN-${year}-` } },
    orderBy: { reference: "desc" },
    select: { reference: true },
  });
  return formatFinancialReference(year, last ? Number(last.reference.slice(-6)) + 1 : 1);
}

/** Parceiro comercial activo do cliente nesta data (angariação sem fim ou ainda dentro do prazo). */
export async function activePartnerFor(tx: Tx, clientOrganizationId: string, at: Date) {
  const ref = await tx.commercialReferral.findUnique({ where: { clientOrganizationId } });
  if (!ref || ref.startsAt > at || (ref.endsAt && ref.endsAt <= at)) return null;
  return ref.partnerOrganizationId;
}

type NewEntry = {
  organizationId: string;
  businessLine: BusinessLine;
  kind: "CHARGE" | "ADJUSTMENT" | "REVERSAL";
  source: FinancialSource;
  sourceId?: string | null;
  shipmentId?: string | null;
  description: string;
  currency: string;
  cents: { gross: number; carrier: number; platform: number; partner: number };
  carrierOrganizationId?: string | null;
  partnerOrganizationId?: string | null;
  reversesId?: string | null;
  reason?: string | null;
  idempotencyKey: string;
  occurredAt: Date;
};

async function appendEntry(tx: Tx, actor: ActorContext | null, e: NewEntry): Promise<FinancialEntry> {
  const existing = await tx.financialEntry.findUnique({ where: { idempotencyKey: e.idempotencyKey } });
  if (existing) return existing;
  // Mesma ordem de bloqueios em todos os caminhos: feed do cliente (já detido por entregas e adjudicações), depois referência.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`outbox:${e.organizationId}`}))`;
  const reference = await nextReference(tx, e.occurredAt);
  const entry = await tx.financialEntry.create({
    data: {
      organizationId: e.organizationId,
      reference,
      businessLine: e.businessLine,
      kind: e.kind,
      source: e.source,
      sourceId: e.sourceId ?? null,
      shipmentId: e.shipmentId ?? null,
      description: e.description,
      currency: e.currency,
      grossAmount: fromCents(e.cents.gross),
      carrierAmount: fromCents(e.cents.carrier),
      platformAmount: fromCents(e.cents.platform),
      partnerAmount: fromCents(e.cents.partner),
      carrierOrganizationId: e.carrierOrganizationId ?? null,
      partnerOrganizationId: e.partnerOrganizationId ?? null,
      reversesId: e.reversesId ?? null,
      reason: e.reason ?? null,
      idempotencyKey: e.idempotencyKey,
      createdById: actor?.userId ?? null,
      occurredAt: e.occurredAt,
    },
  });
  // A auditoria e o feed pertencem ao cliente: só levam o que o cliente vê no razão (sem repartição nem motivo interno).
  const data = {
    reference,
    businessLine: entry.businessLine,
    kind: entry.kind,
    source: entry.source,
    sourceId: entry.sourceId,
    shipmentId: entry.shipmentId,
    currency: entry.currency,
    grossAmount: entry.grossAmount.toString(),
    reversesId: entry.reversesId,
  };
  await recordAudit(tx, actor, {
    action: `finance.entry.${entry.kind.toLowerCase()}`,
    entityType: "FinancialEntry",
    entityId: entry.id,
    after: data,
    organizationId: entry.organizationId,
  });
  await emitEvent(tx, {
    organizationId: entry.organizationId,
    type: "finance.entry_recorded",
    occurredAt: entry.occurredAt,
    source: actor ? eventSource(actor) : "system",
    resource: { type: "FinancialEntry", id: entry.id },
    actorUserId: actor?.userId ?? null,
    data,
  });
  return entry;
}

/** Comissão de transporte (Frete Imediato na entrega, leilão na adjudicação). Idempotente por origem. */
export async function recordTransportCommission(
  ltx: LedgerTx,
  actor: ActorContext | null,
  input: {
    source: "FREIGHT_REQUEST" | "AUCTION";
    sourceId: string;
    shipmentId: string | null;
    clientOrganizationId: string;
    carrierOrganizationId: string;
    currency: string;
    gross: { toString(): string } | string;
    description: string;
    occurredAt: Date;
  },
) {
  const tx = ltx as Tx;
  const partner = await activePartnerFor(tx, input.clientOrganizationId, input.occurredAt);
  const split = splitTransport(toCents(input.gross), partner !== null);
  return appendEntry(tx, actor, {
    organizationId: input.clientOrganizationId,
    businessLine: "MARKETPLACE",
    kind: "CHARGE",
    source: input.source,
    sourceId: input.sourceId,
    shipmentId: input.shipmentId,
    description: input.description,
    currency: input.currency,
    cents: split,
    carrierOrganizationId: input.carrierOrganizationId,
    partnerOrganizationId: partner,
    idempotencyKey: `${input.source}:${input.sourceId}:commission`,
    occurredAt: input.occurredAt,
  });
}

async function appendReversal(tx: Tx, actor: ActorContext | null, original: FinancialEntry, reason: string, now: Date) {
  if (original.kind === "REVERSAL") throw new InvalidStateError("fin.errors.cannotReverseReversal");
  // Bloqueia o original: dois estornos concorrentes do mesmo lançamento colidem aqui, não no índice único.
  await tx.$executeRaw`SELECT 1 FROM "financial_entries" WHERE id = ${original.id} FOR UPDATE`;
  const already = await tx.financialEntry.findUnique({ where: { reversesId: original.id }, select: { id: true } });
  if (already) throw new ConflictError("fin.errors.alreadyReversed");
  const neg = (d: Prisma.Decimal) => -toCents(d);
  return appendEntry(tx, actor, {
    organizationId: original.organizationId,
    businessLine: original.businessLine,
    kind: "REVERSAL",
    source: original.source,
    sourceId: original.sourceId,
    shipmentId: original.shipmentId,
    description: original.description,
    currency: original.currency,
    cents: {
      gross: neg(original.grossAmount),
      carrier: neg(original.carrierAmount),
      platform: neg(original.platformAmount),
      partner: neg(original.partnerAmount),
    },
    carrierOrganizationId: original.carrierOrganizationId,
    partnerOrganizationId: original.partnerOrganizationId,
    reversesId: original.id,
    reason,
    idempotencyKey: `reversal:${original.id}`,
    occurredAt: now,
  });
}

/** Expedição cancelada: estorna os lançamentos ainda não estornados que lhe estão associados. */
export async function reverseShipmentEntries(
  ltx: LedgerTx,
  actor: ActorContext | null,
  shipmentId: string,
  reason: string,
) {
  const tx = ltx as Tx;
  const open = await tx.financialEntry.findMany({
    where: { shipmentId, kind: { not: "REVERSAL" }, reversedBy: null },
    orderBy: { createdAt: "asc" },
  });
  const now = new Date();
  for (const e of open) await appendReversal(tx, actor, e, reason, now);
  return open.length;
}

export async function reverseEntry(ctx: ActorContext, entryId: string, reason: string) {
  assertPermission(ctx, "platform.finance.manage");
  return prisma.$transaction(async (tx) => {
    const original = await tx.financialEntry.findUnique({ where: { id: entryId } });
    if (!original) throw new NotFoundError();
    return appendReversal(tx, ctx, original, reason, new Date());
  });
}

async function organizationByNif(tx: Tx, nif: string) {
  const org = await tx.organization.findFirst({
    where: { nif, type: { not: "PLATFORM" } },
    select: { id: true, name: true },
  });
  if (!org) throw new NotFoundError("fin.errors.organizationNotFound");
  return org;
}

/** Cobrança ou ajuste manual pela equipa financeira da plataforma (SaaS, Trust, logística gerida…). */
export async function createManualEntry(ctx: ActorContext, input: ManualEntryInput) {
  assertPermission(ctx, "platform.finance.manage");
  return prisma.$transaction(async (tx) => {
    const org = await organizationByNif(tx, input.organizationNif);
    const now = new Date();
    const cents = toCents(input.amount);
    if (cents === 0) throw new InvalidStateError("fin.errors.zeroAmount");
    if (input.kind === "CHARGE" && cents < 0) throw new InvalidStateError("fin.errors.negativeCharge");
    if (input.kind === "ADJUSTMENT" && !input.reason) throw new InvalidStateError("fin.errors.reasonRequired");
    // Ajustes corrigem a receita AGFF; a parte do parceiro só nasce em cobranças.
    const partner = input.kind === "CHARGE" ? await activePartnerFor(tx, org.id, now) : null;
    const split =
      input.kind === "CHARGE"
        ? splitPlatformCharge(cents, partner !== null)
        : { gross: cents, carrier: 0, platform: cents, partner: 0 };
    return appendEntry(tx, ctx, {
      organizationId: org.id,
      businessLine: input.businessLine,
      kind: input.kind,
      source: "MANUAL",
      description: input.description,
      currency: input.currency,
      cents: split,
      partnerOrganizationId: partner,
      reason: input.reason || null,
      idempotencyKey: `manual:${crypto.randomUUID()}`,
      occurredAt: now,
    });
  });
}

export type LedgerPerspective = "CLIENT" | "CARRIER" | "PARTNER";

const orgName = { select: { id: true, name: true } } as const;

/** Lançamentos de uma organização, projectados pelo papel: cliente vê o bruto, transportadora a sua parte e a comissão, parceiro só a sua parte. */
export async function listOrganizationLedger(ctx: ActorContext, take = 200) {
  assertPermission(ctx, "fin.ledger.read");
  const org = ctx.organizationId;
  const rows = await prisma.financialEntry.findMany({
    where: { OR: [{ organizationId: org }, { carrierOrganizationId: org }, { partnerOrganizationId: org }] },
    orderBy: [{ occurredAt: "desc" }, { reference: "desc" }],
    take,
    include: { organization: orgName, carrierOrganization: orgName, reverses: { select: { reference: true } } },
  });
  // Uma organização pode ter vários papéis no mesmo lançamento (ex.: parceiro que também transporta): uma linha por papel.
  const roles = (r: (typeof rows)[number]): LedgerPerspective[] => [
    ...(r.organizationId === org ? (["CLIENT"] as const) : []),
    ...(r.carrierOrganizationId === org ? (["CARRIER"] as const) : []),
    ...(r.partnerOrganizationId === org ? (["PARTNER"] as const) : []),
  ];
  const entries = rows.flatMap((r) =>
    roles(r).map((perspective) => {
      const amount =
        perspective === "CLIENT" ? r.grossAmount : perspective === "CARRIER" ? r.carrierAmount : r.partnerAmount;
      return {
        id: r.id,
        key: `${r.id}:${perspective}`,
        reference: r.reference,
        perspective,
        businessLine: r.businessLine,
        kind: r.kind,
        source: r.source,
        shipmentId: perspective === "PARTNER" ? null : r.shipmentId,
        description: perspective === "PARTNER" ? null : r.description,
        currency: r.currency,
        amount: amount.toString(),
        commission: perspective === "CARRIER" ? r.platformAmount.toString() : null,
        counterparty: perspective === "CLIENT" ? (r.carrierOrganization?.name ?? null) : r.organization.name,
        reverses: r.reverses?.reference ?? null,
        reason: perspective === "PARTNER" ? null : r.reason,
        occurredAt: r.occurredAt,
      };
    }),
  );
  // Totais sobre todo o razão (não só a página carregada); estornos já têm sinal negativo.
  const order = [{ businessLine: "asc" as const }, { currency: "asc" as const }];
  const [asClient, asCarrier, asPartner] = await Promise.all([
    prisma.financialEntry.groupBy({
      by: ["businessLine", "currency"],
      where: { organizationId: org },
      _sum: { grossAmount: true },
      orderBy: order,
    }),
    prisma.financialEntry.groupBy({
      by: ["businessLine", "currency"],
      where: { carrierOrganizationId: org },
      _sum: { carrierAmount: true },
      orderBy: order,
    }),
    prisma.financialEntry.groupBy({
      by: ["businessLine", "currency"],
      where: { partnerOrganizationId: org },
      _sum: { partnerAmount: true },
      orderBy: order,
    }),
  ]);
  const total = (perspective: LedgerPerspective, businessLine: BusinessLine, currency: string, sum: unknown) => ({
    perspective,
    businessLine,
    currency,
    amount: fromCents(toCents(String(sum ?? 0))),
  });
  const totals = [
    ...asClient.map((g) => total("CLIENT", g.businessLine, g.currency, g._sum.grossAmount)),
    ...asCarrier.map((g) => total("CARRIER", g.businessLine, g.currency, g._sum.carrierAmount)),
    ...asPartner.map((g) => total("PARTNER", g.businessLine, g.currency, g._sum.partnerAmount)),
  ];
  return { entries, totals };
}

export async function listPlatformLedger(
  ctx: ActorContext,
  filter: { businessLine?: BusinessLine; q?: string } = {},
  take = 300,
) {
  assertPermission(ctx, "platform.finance.manage");
  const where = filter.businessLine ? { businessLine: filter.businessLine } : {};
  // A pesquisa (referência, NIF ou nome do cliente) só filtra a lista; os totais continuam a ser de todo o razão.
  const q = filter.q?.trim();
  const search: Prisma.FinancialEntryWhereInput = q
    ? {
        OR: [
          { reference: { contains: q, mode: "insensitive" } },
          { organization: { nif: q } },
          { organization: { name: { contains: q, mode: "insensitive" } } },
        ],
      }
    : {};
  const [entries, sums] = await Promise.all([
    prisma.financialEntry.findMany({
      where: { ...where, ...search },
      orderBy: [{ occurredAt: "desc" }, { reference: "desc" }],
      take,
      include: {
        organization: orgName,
        carrierOrganization: orgName,
        partnerOrganization: orgName,
        reverses: { select: { reference: true } },
        reversedBy: { select: { reference: true } },
      },
    }),
    prisma.financialEntry.groupBy({
      by: ["businessLine", "currency"],
      where,
      _sum: { grossAmount: true, carrierAmount: true, platformAmount: true, partnerAmount: true },
      orderBy: [{ businessLine: "asc" }, { currency: "asc" }],
    }),
  ]);
  const totals = sums.map((s) => {
    const platform = toCents(s._sum.platformAmount ?? 0);
    const partner = toCents(s._sum.partnerAmount ?? 0);
    return {
      businessLine: s.businessLine,
      currency: s.currency,
      gross: fromCents(toCents(s._sum.grossAmount ?? 0)),
      carrier: fromCents(toCents(s._sum.carrierAmount ?? 0)),
      platform: fromCents(platform),
      partner: fromCents(partner),
      platformNet: fromCents(platform - partner),
    };
  });
  return { entries, totals };
}

export async function listReferrals(ctx: ActorContext) {
  assertPermission(ctx, "platform.finance.manage");
  return prisma.commercialReferral.findMany({
    orderBy: { createdAt: "desc" },
    include: { client: orgName, partner: orgName },
  });
}

/** Associa (ou substitui) o parceiro comercial de um cliente a partir de agora. */
export async function setReferral(ctx: ActorContext, input: ReferralInput) {
  assertPermission(ctx, "platform.finance.manage");
  return prisma.$transaction(async (tx) => {
    const client = await organizationByNif(tx, input.clientNif);
    const partner = await organizationByNif(tx, input.partnerNif);
    if (client.id === partner.id) throw new InvalidStateError("fin.errors.selfReferral");
    const before = await tx.commercialReferral.findUnique({ where: { clientOrganizationId: client.id } });
    const now = new Date();
    const data = { partnerOrganizationId: partner.id, startsAt: now, endsAt: null, notes: input.notes || null };
    const ref = await tx.commercialReferral.upsert({
      where: { clientOrganizationId: client.id },
      create: { ...data, clientOrganizationId: client.id, createdById: ctx.userId },
      update: data,
    });
    await recordAudit(tx, ctx, {
      action: "finance.referral.set",
      entityType: "CommercialReferral",
      entityId: ref.id,
      before: before ? { partnerOrganizationId: before.partnerOrganizationId, endsAt: before.endsAt } : undefined,
      after: { client: client.name, partner: partner.name, partnerOrganizationId: partner.id },
      organizationId: client.id,
    });
    return ref;
  });
}

export async function endReferral(ctx: ActorContext, referralId: string) {
  assertPermission(ctx, "platform.finance.manage");
  return prisma.$transaction(async (tx) => {
    const ref = await tx.commercialReferral.findUnique({ where: { id: referralId } });
    if (!ref) throw new NotFoundError();
    if (ref.endsAt) throw new InvalidStateError("fin.errors.referralEnded");
    const endsAt = new Date();
    await tx.commercialReferral.update({ where: { id: referralId }, data: { endsAt } });
    await recordAudit(tx, ctx, {
      action: "finance.referral.ended",
      entityType: "CommercialReferral",
      entityId: referralId,
      before: { endsAt: null },
      after: { endsAt },
      organizationId: ref.clientOrganizationId,
    });
  });
}
