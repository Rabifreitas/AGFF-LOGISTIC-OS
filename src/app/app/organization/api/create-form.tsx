"use client";

import { useTranslations } from "next-intl";
import { ActionForm, Field } from "@/components/form";
import { createApiClientAction } from "@/modules/api/actions";

export function CreateApiClientForm({ scopes }: { scopes: string[] }) {
  const t = useTranslations("api");
  return (
    <ActionForm action={createApiClientAction} submitLabel={t("create")} variant="gold" resetOnSuccess>
      {(state) => {
        const token = state.data?.token as string | undefined;
        return (
          <>
            {token && (
              <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
                <p className="text-navy-900 font-semibold">{t("tokenTitle")}</p>
                <p className="mb-2 text-xs text-gray-600">{t("tokenHint")}</p>
                <code className="block font-mono text-xs break-all" data-testid="api-token">
                  {token}
                </code>
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field name="name" label={t("name")} state={state} required />
              <Field name="expiresInDays" type="number" label={t("expiresInDays")} state={state} placeholder="0" />
            </div>
            <fieldset>
              <legend className="mb-1 text-sm font-medium text-gray-700">{t("scopes")}</legend>
              <div className="grid gap-1 sm:grid-cols-2">
                {scopes.map((s) => (
                  <label key={s} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="scopes" value={s} defaultChecked={s.endsWith(".read")} />
                    <span className="font-mono text-xs">{s}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          </>
        );
      }}
    </ActionForm>
  );
}
