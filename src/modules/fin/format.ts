export function formatMoney(amount: string | number | { toString(): string }, currency: string, locale = "pt-PT") {
  const value = Number(String(amount));
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: 2 }).format(value);
  } catch {
    // Moeda desconhecida (dados antigos ou importados): mostra o código em vez de partir a página.
    return `${new Intl.NumberFormat(locale, { minimumFractionDigits: 2 }).format(value)} ${currency}`;
  }
}
