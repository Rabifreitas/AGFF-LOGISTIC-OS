"use server";

import type { ActionState } from "@/modules/iam/action-result";
import { formId, runAction, runFormAction } from "@/modules/iam/form-action";
import { attachShipmentSchema, operationSchema, partyInviteSchema, proofSchema } from "./schemas";
import * as ops from "./services/operation.service";
import { recordShipmentProof } from "./services/proof.service";

const path = (id: string) => `/app/operations/${id}`;

export async function createOperationAction(_: ActionState, f: FormData) {
  return runFormAction(f, operationSchema, ops.createOperation, "/app/operations", "ops.created");
}

export async function attachShipmentAction(_: ActionState, f: FormData) {
  const id = formId(f);
  return runFormAction(f, attachShipmentSchema, (ctx, d) => ops.attachShipment(ctx, id, d.shipmentId), path(id));
}

export async function detachShipmentAction(_: ActionState, f: FormData) {
  const id = formId(f);
  const shipmentId = String(f.get("shipmentId") ?? "");
  return runAction((ctx) => ops.detachShipment(ctx, id, shipmentId), path(id));
}

export async function invitePartyAction(_: ActionState, f: FormData) {
  const id = formId(f);
  return runFormAction(f, partyInviteSchema, (ctx, d) => ops.inviteParty(ctx, id, d), path(id), "ops.invited");
}

/** transition = accept | decline (convidada) ou revoke (dono). */
export async function partyAction(_: ActionState, f: FormData) {
  const partyId = formId(f);
  const t = String(f.get("transition"));
  const back = String(f.get("back") ?? "/app/operations");
  if (t === "accept" || t === "decline") {
    return runAction(
      (ctx) => ops.respondToInvitation(ctx, partyId, t === "accept"),
      back.startsWith("/app/") ? back : "/app/operations",
    );
  }
  if (t === "revoke")
    return runAction((ctx) => ops.revokeParty(ctx, partyId), back.startsWith("/app/") ? back : "/app/operations");
  return { ok: false, error: "errors.invalidState" };
}

export async function transitionOperationAction(_: ActionState, f: FormData) {
  const id = formId(f);
  const t = String(f.get("transition"));
  if (!ops.isOperationTransition(t)) return { ok: false, error: "errors.invalidState" };
  return runAction((ctx) => ops.transitionOperation(ctx, id, t), path(id));
}

export async function recordProofAction(_: ActionState, f: FormData) {
  const shipmentId = formId(f);
  return runFormAction(
    f,
    proofSchema,
    (ctx, d) => recordShipmentProof(ctx, shipmentId, d),
    `/app/shipments/${shipmentId}`,
    "ops.proofs.recorded",
  );
}
