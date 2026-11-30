"use client";

import { useTranslations } from "next-intl";
import { ActionForm, Field } from "@/components/form";
import { confirmMfaAction, disableMfaAction } from "@/modules/iam/actions";

export function ConfirmMfaForm() {
  const t = useTranslations("mfa");
  return (
    <ActionForm action={confirmMfaAction} submitLabel={t("confirm")} variant="gold">
      {(state) => {
        const codes = (state.data?.recoveryCodes as string[] | undefined) ?? [];
        return (
          <>
            {codes.length > 0 && (
              <div className="rounded-md border border-amber-300 bg-amber-50 p-3">
                <p className="text-navy-900 font-semibold">{t("recoveryTitle")}</p>
                <p className="mb-2 text-xs text-gray-600">{t("recoveryHint")}</p>
                <ul className="grid grid-cols-2 gap-1 font-mono text-sm" data-testid="recovery-codes">
                  {codes.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              </div>
            )}
            {codes.length === 0 && (
              <Field name="code" label={t("code")} state={state} autoComplete="one-time-code" required />
            )}
          </>
        );
      }}
    </ActionForm>
  );
}

export function DisableMfaForm() {
  const t = useTranslations();
  return (
    <ActionForm action={disableMfaAction} submitLabel={t("mfa.disable")} variant="danger">
      {(state) => (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            name="password"
            type="password"
            label={t("login.password")}
            state={state}
            autoComplete="current-password"
            required
          />
          <Field name="code" label={t("mfa.code")} state={state} autoComplete="one-time-code" required />
        </div>
      )}
    </ActionForm>
  );
}
