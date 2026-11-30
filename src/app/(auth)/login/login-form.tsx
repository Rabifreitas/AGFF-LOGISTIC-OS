"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { ActionForm, Field } from "@/components/form";
import { Input, Label } from "@/components/ui";
import { loginAction } from "@/modules/iam/actions";

const MFA_ERRORS = ["login.errors.mfa_required", "login.errors.mfa_invalid"];

export function LoginForm({ next }: { next?: string }) {
  const t = useTranslations();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  return (
    <ActionForm action={loginAction} submitLabel={t("login.submit")}>
      {(state) => {
        const mfaStep = !!state.error && MFA_ERRORS.includes(state.error);
        return (
          <>
            <input type="hidden" name="next" value={next ?? "/app"} />
            <div>
              <Label htmlFor="email">{t("common.email")}</Label>
              <Input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="password">{t("login.password")}</Label>
              <Input
                id="password"
                name="password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            {mfaStep && (
              <Field
                name="code"
                label={t("login.mfaCode")}
                state={state}
                autoComplete="one-time-code"
                placeholder="123456"
                required
              />
            )}
            {mfaStep && <p className="text-xs text-gray-500">{t("login.mfaHint")}</p>}
          </>
        );
      }}
    </ActionForm>
  );
}
