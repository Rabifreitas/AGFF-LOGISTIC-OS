import { describe, expect, it } from "vitest";
import {
  formatFinancialReference,
  fromCents,
  splitPlatformCharge,
  splitTransport,
  toCents,
} from "@/modules/fin/commission";
import { ledgerTotals } from "@/modules/fin/services/ledger.service";

describe("divisão de comissões", () => {
  it("transporte: 90% transportadora, 10% AGFF, parceiro 10% da comissão", () => {
    expect(splitTransport(toCents("100000"), false)).toEqual({
      gross: 10_000_000,
      carrier: 9_000_000,
      platform: 1_000_000,
      partner: 0,
      platformNet: 1_000_000,
    });
    expect(splitTransport(toCents("100000"), true)).toMatchObject({
      platform: 1_000_000,
      partner: 100_000,
      platformNet: 900_000,
    });
  });

  it("arredonda ao cêntimo e a soma fecha sempre com o bruto", () => {
    for (const g of [1, 5, 9, 15, 333, 123_457, 99_999_999]) {
      const s = splitTransport(g, true);
      expect(s.carrier + s.platform).toBe(g);
      expect(s.platformNet + s.partner).toBe(s.platform);
    }
    expect(splitTransport(toCents("0.05"), false)).toMatchObject({ platform: 1, carrier: 4 });
  });

  it("cobranças da plataforma vão inteiras para a AGFF, com a parte do parceiro", () => {
    expect(splitPlatformCharge(toCents("25000"), true)).toMatchObject({
      carrier: 0,
      platform: 2_500_000,
      partner: 250_000,
    });
    expect(() => splitPlatformCharge(0, false)).toThrow();
    expect(() => splitTransport(-1, false)).toThrow();
  });

  it("converte valores sem erros de vírgula flutuante", () => {
    expect(toCents("0.1")).toBe(10);
    expect(toCents("1234.56")).toBe(123_456);
    expect(toCents("-7.05")).toBe(-705);
    expect(toCents(12000)).toBe(1_200_000);
    expect(() => toCents("1.234")).toThrow();
    expect(fromCents(-705)).toBe("-7.05");
    expect(fromCents(5)).toBe("0.05");
    expect(formatFinancialReference(2026, 42)).toBe("FIN-2026-000042");
  });

  it("totais por papel, linha e moeda somam estornos com sinal", () => {
    const totals = ledgerTotals([
      { perspective: "CLIENT", businessLine: "MARKETPLACE", currency: "AOA", amount: "100.10" },
      { perspective: "CLIENT", businessLine: "MARKETPLACE", currency: "AOA", amount: "-100.10" },
      { perspective: "CLIENT", businessLine: "SAAS", currency: "AOA", amount: "50" },
      { perspective: "CARRIER", businessLine: "MARKETPLACE", currency: "USD", amount: "90.00" },
    ]);
    expect(totals.map((t) => [t.perspective, t.businessLine, t.currency, t.amount])).toEqual([
      ["CLIENT", "MARKETPLACE", "AOA", "0.00"],
      ["CLIENT", "SAAS", "AOA", "50.00"],
      ["CARRIER", "MARKETPLACE", "USD", "90.00"],
    ]);
  });
});
