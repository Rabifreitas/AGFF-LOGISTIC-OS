import { isRoleKey, type RoleKey } from "./permissions";

/** Perfis que exigem MFA (PRD 2.0: Super Admin, administradores e perfis financeiros). */
export const DEFAULT_MFA_REQUIRED_ROLES: readonly RoleKey[] = [
  "SUPER_ADMIN",
  "PLATFORM_OPERATIONS",
  "COMPANY_ADMIN",
  "TRANSPORTER_ADMIN",
  "FINANCE_OFFICER",
];

/** MFA_REQUIRED_ROLES: lista separada por vírgulas; "none" desactiva (só para testes automáticos). */
export function mfaRequiredRoles(raw = process.env.MFA_REQUIRED_ROLES): readonly RoleKey[] {
  if (raw === undefined || raw.trim() === "") return DEFAULT_MFA_REQUIRED_ROLES;
  if (raw.trim().toLowerCase() === "none") return [];
  return raw
    .split(",")
    .map((r) => r.trim())
    .filter(isRoleKey);
}

export function roleRequiresMfa(roleKey: RoleKey, raw?: string): boolean {
  return mfaRequiredRoles(raw).includes(roleKey);
}
