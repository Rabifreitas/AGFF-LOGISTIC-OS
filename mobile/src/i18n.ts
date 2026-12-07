import { getLocales } from "expo-localization";
import messages from "./messages.json";

type Messages = (typeof messages)["pt"];
export const lang: "pt" | "en" = getLocales()[0]?.languageCode === "en" ? "en" : "pt";
export const locale = lang === "en" ? "en-GB" : "pt-PT";
const m: Messages = messages[lang];

const fill = (s: string, vars: Record<string, string | number> = {}) =>
  s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ""));

export const t = (key: keyof Messages["app"], vars?: Record<string, string | number>) => fill(m.app[key], vars);
export const tm = (key: Exclude<keyof Messages["m"], "loginErrors">, vars?: Record<string, string | number>) =>
  fill(m.m[key], vars);
export const loginError = (code: string) => (m.m.loginErrors as Record<string, string>)[code] ?? m.m.genericError;
export const pickupLabel = m.pickup ?? "Pickup";
export const dropoffLabel = m.dropoff ?? "Dropoff";

/** Mensagens de erro do servidor (chaves i18n como `odf.errors.badCode`). */
export function errorText(message: string) {
  const errors = m.errors as Record<string, string>;
  return errors[message] ?? errors[message.replace(/^errors\./, "")] ?? m.m.genericError;
}

export const category = (c: string) => (m.categories as Record<string, string>)[c] ?? c.replaceAll("_", " ");
export const place = (p: string) => (m.places as Record<string, string>)[p] ?? p;

export function money(amount: number, currency: string) {
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency, maximumFractionDigits: 0 }).format(amount);
  } catch {
    return `${Math.round(amount).toLocaleString()} ${currency}`;
  }
}

export const km = (v: string | number) => `${Number(v).toFixed(1)} km`;
export const time = (iso: string) => new Date(iso).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
export const dateTime = (iso: string) =>
  new Date(iso).toLocaleString(locale, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
