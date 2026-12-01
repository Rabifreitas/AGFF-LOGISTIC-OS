"use client";

import { useTranslations } from "next-intl";
import { ActionForm, Field, SelectField } from "@/components/form";
import {
  attachShipmentAction,
  createOperationAction,
  invitePartyAction,
  recordProofAction,
} from "@/modules/ops/actions";
import { OPERATION_PARTY_ROLES } from "@/modules/ops/schemas";

type Option = { value: string; label: string };

export function OperationForm() {
  const t = useTranslations();
  return (
    <ActionForm action={createOperationAction} submitLabel={t("ops.new")} resetOnSuccess>
      {(s) => (
        <div className="grid gap-4 md:grid-cols-2">
          <Field name="title" label={t("ops.titleField")} state={s} required />
          <Field name="description" label={t("ops.description")} state={s} />
        </div>
      )}
    </ActionForm>
  );
}

export function InvitePartyForm({ operationId }: { operationId: string }) {
  const t = useTranslations();
  return (
    <ActionForm action={invitePartyAction} submitLabel={t("ops.invite")} resetOnSuccess>
      {(s) => (
        <div className="grid gap-4 md:grid-cols-2">
          <input type="hidden" name="id" value={operationId} />
          <Field name="nif" label={t("ops.partyNif")} state={s} required />
          <SelectField
            name="role"
            label={t("ops.partyRole")}
            state={s}
            defaultValue="CARRIER"
            options={OPERATION_PARTY_ROLES.map((r) => ({ value: r, label: t(`ops.roles.${r}`) }))}
          />
        </div>
      )}
    </ActionForm>
  );
}

export function AttachShipmentForm({ operationId, shipments }: { operationId: string; shipments: Option[] }) {
  const t = useTranslations();
  return (
    <ActionForm action={attachShipmentAction} submitLabel={t("ops.attach")} resetOnSuccess>
      {(s) => (
        <>
          <input type="hidden" name="id" value={operationId} />
          <SelectField name="shipmentId" label={t("trk.shipment")} state={s} options={shipments} />
        </>
      )}
    </ActionForm>
  );
}

export function ProofForm({
  shipmentId,
  kinds,
  photos,
  proofs,
}: {
  shipmentId: string;
  kinds: ("PICKUP" | "DELIVERY")[];
  photos: Option[];
  proofs: Option[];
}) {
  const t = useTranslations();
  return (
    <ActionForm action={recordProofAction} submitLabel={t("ops.proofs.record")} resetOnSuccess>
      {(s) => (
        <div className="grid gap-4 md:grid-cols-2">
          <input type="hidden" name="id" value={shipmentId} />
          <SelectField
            name="kind"
            label={t("ops.proofs.kind")}
            state={s}
            defaultValue={kinds[kinds.length - 1]}
            options={kinds.map((k) => ({ value: k, label: t(`ops.proofs.kinds.${k}`) }))}
          />
          <Field name="recipientName" label={t("ops.proofs.recipientName")} state={s} />
          <SelectField
            name="photoDocumentId"
            label={t("ops.proofs.photo")}
            state={s}
            options={[{ value: "", label: t("common.none") }, ...photos]}
          />
          {proofs.length > 0 && (
            <SelectField
              name="supersedesId"
              label={t("ops.proofs.supersedes")}
              state={s}
              options={[{ value: "", label: t("common.none") }, ...proofs]}
            />
          )}
          <Field name="latitude" label={t("ops.proofs.latitude")} state={s} />
          <Field name="longitude" label={t("ops.proofs.longitude")} state={s} />
          <div className="md:col-span-2">
            <Field name="notes" label={t("shp.notes")} state={s} />
          </div>
        </div>
      )}
    </ActionForm>
  );
}
