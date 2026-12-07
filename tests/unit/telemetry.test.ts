import { describe, expect, it } from "vitest";
import {
  derivedMessageId,
  fenceTransitions,
  insideFence,
  isAcceptableTimestamp,
  MAX_AGE_MS,
  MAX_FUTURE_SKEW_MS,
} from "@/modules/tel/rules";
import { alertRuleSchema, geofenceSchema, positionBatchSchema } from "@/modules/tel/schemas";

const port = { id: "port", centerLat: -8.8, centerLng: 13.23, radiusM: 1000 };

describe("Geofences", () => {
  it("dentro/fora pelo raio (haversine)", () => {
    expect(insideFence({ lat: -8.8, lng: 13.23 }, port)).toBe(true);
    expect(insideFence({ lat: -8.805, lng: 13.23 }, port)).toBe(true); // ~556 m
    expect(insideFence({ lat: -8.81, lng: 13.23 }, port)).toBe(false); // ~1112 m
  });

  it("só há transição quando o estado muda", () => {
    const state = new Map<string, boolean>();
    expect(fenceTransitions({ lat: -8.9, lng: 13.23 }, [port], state)).toEqual([]);
    expect(fenceTransitions({ lat: -8.8, lng: 13.23 }, [port], state)).toEqual([{ fenceId: "port", entered: true }]);
    state.set("port", true);
    expect(fenceTransitions({ lat: -8.8001, lng: 13.23 }, [port], state)).toEqual([]);
    expect(fenceTransitions({ lat: -8.9, lng: 13.23 }, [port], state)).toEqual([{ fenceId: "port", entered: false }]);
  });
});

describe("Ingestão", () => {
  it("messageId derivado é estável e depende de hora e posição", () => {
    const p = { recordedAt: new Date("2026-12-01T10:00:00Z"), lat: -8.8, lng: 13.23 };
    expect(derivedMessageId(p)).toBe(derivedMessageId({ ...p, lat: -8.8000001 }));
    expect(derivedMessageId(p)).not.toBe(derivedMessageId({ ...p, lng: 13.231 }));
    expect(derivedMessageId(p)).toHaveLength(32);
  });

  it("rejeita futuro além da tolerância e posições demasiado antigas", () => {
    const now = new Date("2026-12-01T10:00:00Z");
    expect(isAcceptableTimestamp(new Date(now.getTime() + MAX_FUTURE_SKEW_MS), now)).toBe(true);
    expect(isAcceptableTimestamp(new Date(now.getTime() + MAX_FUTURE_SKEW_MS + 1), now)).toBe(false);
    expect(isAcceptableTimestamp(new Date(now.getTime() - MAX_AGE_MS), now)).toBe(true);
    expect(isAcceptableTimestamp(new Date(now.getTime() - MAX_AGE_MS - 1), now)).toBe(false);
  });

  it("valida o lote", () => {
    const ok = positionBatchSchema.safeParse({
      positions: [{ recordedAt: "2026-12-01T10:00:00Z", lat: -8.8, lng: 13.23, speedKmh: 40, headingDeg: 90 }],
    });
    expect(ok.success).toBe(true);
    expect(positionBatchSchema.safeParse({ positions: [] }).success).toBe(false);
    expect(
      positionBatchSchema.safeParse({ positions: [{ recordedAt: "2026-12-01T10:00:00Z", lat: 91, lng: 0 }] }).success,
    ).toBe(false);
    expect(
      positionBatchSchema.safeParse({
        positions: [{ recordedAt: "2026-12-01T10:00:00Z", lat: 0, lng: 0, headingDeg: 360 }],
      }).success,
    ).toBe(false);
    const many = Array.from({ length: 501 }, () => ({ recordedAt: "2026-12-01T10:00:00Z", lat: 0, lng: 0 }));
    expect(positionBatchSchema.safeParse({ positions: many }).success).toBe(false);
  });
});

describe("Regras de alerta", () => {
  it("cada tipo exige o seu parâmetro", () => {
    expect(alertRuleSchema.safeParse({ name: "Velocidade", kind: "OVERSPEED", speedLimitKmh: "80" }).success).toBe(
      true,
    );
    expect(alertRuleSchema.safeParse({ name: "Velocidade", kind: "OVERSPEED", speedLimitKmh: "" }).success).toBe(false);
    expect(alertRuleSchema.safeParse({ name: "Porto", kind: "GEOFENCE_ENTER" }).success).toBe(false);
    expect(alertRuleSchema.safeParse({ name: "Sem sinal", kind: "DEVICE_OFFLINE", offlineMinutes: "30" }).success).toBe(
      true,
    );
  });

  it("raio da geofence entre 10 m e 100 km", () => {
    const base = { name: "Porto", centerLat: "-8.8", centerLng: "13.23" };
    expect(geofenceSchema.safeParse({ ...base, radiusM: "9" }).success).toBe(false);
    expect(geofenceSchema.safeParse({ ...base, radiusM: "500" }).success).toBe(true);
    expect(geofenceSchema.safeParse({ ...base, radiusM: "100001" }).success).toBe(false);
  });
});
