"use server";

import type { ActionState } from "@/modules/iam/action-result";
import { formId, runAction, runFormAction } from "@/modules/iam/form-action";
import { manualEntrySchema, referralSchema, reversalSchema } from "./schemas";
import * as ledger from "./services/ledger.service";

const ADMIN = "/admin/finance";

export async function createManualEntryAction(_: ActionState, f: FormData) {
  return runFormAction(f, manualEntrySchema, ledger.createManualEntry, ADMIN, "fin.recorded");
}

export async function reverseEntryAction(_: ActionState, f: FormData) {
  const id = formId(f);
  return runFormAction(f, reversalSchema, (ctx, d) => ledger.reverseEntry(ctx, id, d.reason), ADMIN, "fin.reversed");
}

export async function setReferralAction(_: ActionState, f: FormData) {
  return runFormAction(f, referralSchema, ledger.setReferral, ADMIN, "fin.referrals.saved");
}

export async function endReferralAction(_: ActionState, f: FormData) {
  const id = formId(f);
  return runAction((ctx) => ledger.endReferral(ctx, id), ADMIN);
}
