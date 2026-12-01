/**
 * Divisão da receita de transporte (PRD 2.0): 90% para a transportadora, 10% de comissão AGFF,
 * e o parceiro comercial que angariou o cliente recebe 10% da comissão AGFF.
 * Contas em cêntimos inteiros; o arredondamento fica na comissão e a transportadora recebe o resto.
 */
export const PLATFORM_COMMISSION_BPS = 1000;
export const PARTNER_SHARE_OF_PLATFORM_BPS = 1000;

export type Split = { gross: number; carrier: number; platform: number; partner: number; platformNet: number };

function bps(cents: number, rate: number) {
  return Math.round((cents * rate) / 10_000);
}

export function toCents(value: string | number | { toString(): string }) {
  const [int, frac = ""] = String(value).trim().replace(/^\+/, "").split(".");
  const negative = int.startsWith("-");
  const cents = Math.abs(Number(int)) * 100 + Number((frac + "00").slice(0, 2));
  if (!Number.isFinite(cents) || frac.length > 2) throw new RangeError(`invalid amount ${String(value)}`);
  return negative ? -cents : cents;
}

export function fromCents(cents: number) {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** Transporte: a comissão é deduzida ao valor da transportadora; o cliente paga o bruto. */
export function splitTransport(grossCents: number, hasPartner: boolean): Split {
  if (!Number.isInteger(grossCents) || grossCents < 0) throw new RangeError("gross must be non-negative cents");
  const platform = bps(grossCents, PLATFORM_COMMISSION_BPS);
  const partner = hasPartner ? bps(platform, PARTNER_SHARE_OF_PLATFORM_BPS) : 0;
  return { gross: grossCents, carrier: grossCents - platform, platform, partner, platformNet: platform - partner };
}

/** Cobranças AGFF (SaaS, Trust, logística gerida): tudo é receita AGFF, com a parte do parceiro se houver. */
export function splitPlatformCharge(grossCents: number, hasPartner: boolean): Split {
  if (!Number.isInteger(grossCents) || grossCents <= 0) throw new RangeError("gross must be positive cents");
  const partner = hasPartner ? bps(grossCents, PARTNER_SHARE_OF_PLATFORM_BPS) : 0;
  return { gross: grossCents, carrier: 0, platform: grossCents, partner, platformNet: grossCents - partner };
}

export function formatFinancialReference(year: number, seq: number) {
  return `FIN-${year}-${String(seq).padStart(6, "0")}`;
}
