export function formatMoney(amount: string | number | { toString(): string }, currency: string, locale = "pt-PT") {
  return new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: 2 }).format(
    Number(String(amount)),
  );
}
