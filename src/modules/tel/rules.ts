import { createHash } from "node:crypto";
import { haversineKm } from "@/modules/odf/geo";

export type Fence = { id: string; centerLat: number; centerLng: number; radiusM: number };
export type Point = { lat: number; lng: number };

export function insideFence(p: Point, f: Fence) {
  return haversineKm(p, { lat: f.centerLat, lng: f.centerLng }) * 1000 <= f.radiusM;
}

/** Transições dentro/fora face ao último estado conhecido (sem estado = fora). */
export function fenceTransitions(p: Point, fences: Fence[], inside: Map<string, boolean>) {
  const out: { fenceId: string; entered: boolean }[] = [];
  for (const f of fences) {
    const now = insideFence(p, f);
    if (now !== (inside.get(f.id) ?? false)) out.push({ fenceId: f.id, entered: now });
  }
  return out;
}

/** Id de mensagem estável quando o dispositivo não o envia: reenvios idênticos deduplicam. */
export function derivedMessageId(p: { recordedAt: Date; lat: number; lng: number }) {
  return createHash("sha256")
    .update(`${p.recordedAt.toISOString()}|${p.lat.toFixed(6)}|${p.lng.toFixed(6)}`)
    .digest("hex")
    .slice(0, 32);
}

/** Posições mais de 5 min no futuro (relógio do dispositivo errado) ou com mais de 30 dias são rejeitadas. */
export const MAX_FUTURE_SKEW_MS = 5 * 60_000;
export const MAX_AGE_MS = 30 * 86_400_000;
export const MAX_BATCH = 500;

export function isAcceptableTimestamp(recordedAt: Date, now: Date) {
  const t = recordedAt.getTime();
  return t <= now.getTime() + MAX_FUTURE_SKEW_MS && t >= now.getTime() - MAX_AGE_MS;
}
