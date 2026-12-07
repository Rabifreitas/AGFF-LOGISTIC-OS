import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, generateTotpSecret, otpauthUri, totpAt, totpStep, verifyTotp } from "@/lib/totp";
import { openSecret, sealSecret } from "@/lib/secret-box";
import { DEFAULT_MFA_REQUIRED_ROLES, mfaRequiredRoles, roleRequiresMfa } from "@/modules/iam/mfa-policy";
import { API_SCOPES, ORGANIZATION_ROLE_KEYS, ROLE_DEFINITIONS } from "@/modules/iam/permissions";
import { apiTrackingEventSchema } from "@/modules/api/dto";
import { openApiDocument } from "@/modules/api/openapi";

// RFC 6238, apêndice B (SHA-1, segredo ASCII "12345678901234567890"), 6 dígitos.
const RFC_SECRET = base32Encode(Buffer.from("12345678901234567890"));

describe("TOTP", () => {
  it("cumpre os vectores do RFC 6238", () => {
    expect(totpAt(RFC_SECRET, totpStep(new Date(59_000)))).toBe("287082");
    expect(totpAt(RFC_SECRET, totpStep(new Date(1_111_111_109_000)))).toBe("081804");
    expect(totpAt(RFC_SECRET, totpStep(new Date(1_234_567_890_000)))).toBe("005924");
    expect(totpAt(RFC_SECRET, totpStep(new Date(2_000_000_000_000)))).toBe("279037");
  });

  it("aceita ±1 passo e rejeita códigos antigos ou mal formados", () => {
    const secret = generateTotpSecret();
    const now = new Date("2026-11-30T10:00:15Z");
    const step = totpStep(now);
    expect(verifyTotp(secret, totpAt(secret, step), now)).toBe(step);
    expect(verifyTotp(secret, totpAt(secret, step - 1), now)).toBe(step - 1);
    expect(verifyTotp(secret, totpAt(secret, step + 1), now)).toBe(step + 1);
    expect(verifyTotp(secret, totpAt(secret, step - 3), now)).toBeNull();
    expect(verifyTotp(secret, "12345", now)).toBeNull();
    expect(verifyTotp(secret, "abcdef", now)).toBeNull();
  });

  it("base32 é reversível e o URI otpauth tem emissor e conta", () => {
    const buf = Buffer.from("mobilog-os!");
    expect(base32Decode(base32Encode(buf)).equals(buf)).toBe(true);
    const uri = otpauthUri("ABCDEF", "ana@agff.ao");
    expect(uri.startsWith("otpauth://totp/MOBI%20LOG%20OS%3Aana%40agff.ao?")).toBe(true);
    expect(uri).toContain("issuer=MOBI+LOG+OS");
  });
});

describe("secret-box", () => {
  it("cifra com IV aleatório e detecta adulteração", () => {
    process.env.AUTH_SECRET ||= "unit-test-secret";
    const a = sealSecret("JBSWY3DPEHPK3PXP");
    expect(a).not.toBe(sealSecret("JBSWY3DPEHPK3PXP"));
    expect(openSecret(a)).toBe("JBSWY3DPEHPK3PXP");
    const parts = a.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => openSecret(parts.join("."))).toThrow();
  });
});

describe("política de MFA", () => {
  it("por omissão exige MFA a administradores e finanças, não a motoristas", () => {
    expect(mfaRequiredRoles(undefined)).toEqual(DEFAULT_MFA_REQUIRED_ROLES);
    expect(roleRequiresMfa("SUPER_ADMIN", "")).toBe(true);
    expect(roleRequiresMfa("FINANCE_OFFICER", "")).toBe(true);
    expect(roleRequiresMfa("DRIVER", "")).toBe(false);
    expect(roleRequiresMfa("SUPER_ADMIN", "none")).toBe(false);
    expect(mfaRequiredRoles("DRIVER, bogus")).toEqual(["DRIVER"]);
  });
});

describe("contas de serviço e API v1", () => {
  it("SERVICE_ACCOUNT só tem âmbitos de API e não é atribuível a pessoas", () => {
    expect(ROLE_DEFINITIONS.SERVICE_ACCOUNT.permissions).toEqual(API_SCOPES);
    expect(ORGANIZATION_ROLE_KEYS).not.toContain("SERVICE_ACCOUNT");
  });

  it("valida o corpo de tracking: ISO com fuso, coordenadas aos pares, sem campos extra", () => {
    const ok = apiTrackingEventSchema.parse({ code: "DEPARTED", occurredAt: "2026-11-30T09:00:00+01:00" });
    expect(ok.occurredAt.toISOString()).toBe("2026-11-30T08:00:00.000Z");
    expect(() => apiTrackingEventSchema.parse({ code: "DEPARTED", occurredAt: "2026-11-30 09:00" })).toThrow();
    expect(() => apiTrackingEventSchema.parse({ code: "DEPARTED", latitude: -8.8 })).toThrow();
    expect(() => apiTrackingEventSchema.parse({ code: "DEPARTED", organizationId: "x" })).toThrow();
  });

  it("o documento OpenAPI descreve todas as rotas v1", () => {
    const doc = openApiDocument("https://example.test");
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.servers[0].url).toBe("https://example.test/api/v1");
    expect(Object.keys(doc.paths).sort()).toEqual(
      ["/events", "/shipments", "/shipments/{id}", "/shipments/{id}/tracking-events", "/telemetry/positions"].sort(),
    );
  });
});
