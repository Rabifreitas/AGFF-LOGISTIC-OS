"use client";

import { useTranslations } from "next-intl";
import { ActionForm, Field, SelectField } from "@/components/form";
import { createManualEntryAction, reverseEntryAction, setReferralAction } from "@/modules/fin/actions";
import { MANUAL_BUSINESS_LINES } from "@/modules/fin/schemas";

export function ManualEntryForm() {
  const t = useTranslations();
  return (
    <ActionForm action={createManualEntryAction} submitLabel={t("fin.record")} resetOnSuccess>
      {(s) => (
        <div className="grid gap-4 md:grid-cols-3">
          <Field name="organizationNif" label={t("fin.clientNif")} state={s} required />
          <SelectField
            name="businessLine"
            label={t("fin.line")}
            state={s}
            defaultValue="SAAS"
            options={MANUAL_BUSINESS_LINES.map((l) => ({ value: l, label: t(`fin.lines.${l}`) }))}
          />
          <SelectField
            name="kind"
            label={t("fin.kind")}
            state={s}
            defaultValue="CHARGE"
            options={(["CHARGE", "ADJUSTMENT"] as const).map((k) => ({ value: k, label: t(`fin.kinds.${k}`) }))}
          />
          <Field name="description" label={t("fin.descriptionField")} state={s} required />
          <Field name="amount" label={t("fin.amountHint")} state={s} required />
          <Field name="currency" label={t("fin.currency")} state={s} defaultValue="AOA" required />
          <Field name="reason" label={t("fin.reasonAdjustment")} state={s} />
        </div>
      )}
    </ActionForm>
  );
}

export function ReverseEntryForm({ entryId }: { entryId: string }) {
  const t = useTranslations();
  return (
    <ActionForm action={reverseEntryAction} submitLabel={t("fin.reverse")} variant="danger" resetOnSuccess>
      {(s) => (
        <>
          <input type="hidden" name="id" value={entryId} />
          <Field name="reason" label={t("fin.reason")} state={s} required />
        </>
      )}
    </ActionForm>
  );
}

export function ReferralForm() {
  const t = useTranslations();
  return (
    <ActionForm action={setReferralAction} submitLabel={t("fin.referrals.save")} resetOnSuccess>
      {(s) => (
        <div className="grid gap-4 md:grid-cols-3">
          <Field name="clientNif" label={t("fin.clientNif")} state={s} required />
          <Field name="partnerNif" label={t("fin.referrals.partnerNif")} state={s} required />
          <Field name="notes" label={t("fin.referrals.notes")} state={s} />
        </div>
      )}
    </ActionForm>
  );
}
