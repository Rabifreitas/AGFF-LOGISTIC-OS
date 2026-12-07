"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/modules/iam/action-result";
import { formId, requireActionActor, runAction, runFormAction } from "@/modules/iam/form-action";
import { toActionState } from "@/modules/iam/action-result";
import { alertRuleSchema, bindSchema, deviceSchema, geofenceSchema } from "./schemas";
import * as tel from "./services/telemetry.service";

const HOME = "/app/telemetry";
const devicePath = (id: string) => `${HOME}/devices/${id}`;

/** Devolve a chave uma única vez, para o formulário a mostrar. */
export async function registerDeviceAction(_: ActionState, f: FormData): Promise<ActionState> {
  try {
    const ctx = await requireActionActor();
    const { token } = await tel.registerDevice(ctx, deviceSchema.parse(Object.fromEntries(f)));
    revalidatePath(HOME);
    return { ok: true, message: "tel.devices.registered", data: { token } };
  } catch (e) {
    return toActionState(e);
  }
}

export async function rotateDeviceKeyAction(_: ActionState, f: FormData): Promise<ActionState> {
  try {
    const ctx = await requireActionActor();
    const { token } = await tel.rotateDeviceKey(ctx, formId(f));
    revalidatePath(devicePath(formId(f)));
    return { ok: true, message: "tel.devices.rotated", data: { token } };
  } catch (e) {
    return toActionState(e);
  }
}

export async function deviceAction(_: ActionState, f: FormData) {
  const id = formId(f);
  const t = String(f.get("transition"));
  if (t === "revoke") return runAction((ctx) => tel.revokeDevice(ctx, id), devicePath(id));
  if (t === "unbind") return runAction((ctx) => tel.unbindDevice(ctx, id), devicePath(id));
  return { ok: false, error: "errors.invalidState" };
}

export async function bindDeviceAction(_: ActionState, f: FormData) {
  const id = formId(f);
  return runFormAction(f, bindSchema, (ctx, d) => tel.bindDevice(ctx, id, d.vehicleId), devicePath(id));
}

export async function createGeofenceAction(_: ActionState, f: FormData) {
  return runFormAction(f, geofenceSchema, tel.createGeofence, HOME, "tel.geofences.created");
}

export async function geofenceAction(_: ActionState, f: FormData) {
  const id = formId(f);
  const t = String(f.get("transition"));
  if (t !== "activate" && t !== "deactivate") return { ok: false, error: "errors.invalidState" };
  return runAction((ctx) => tel.setGeofenceActive(ctx, id, t === "activate"), HOME);
}

export async function createAlertRuleAction(_: ActionState, f: FormData) {
  return runFormAction(f, alertRuleSchema, tel.createAlertRule, HOME, "tel.rules.created");
}

export async function alertRuleAction(_: ActionState, f: FormData) {
  const id = formId(f);
  const t = String(f.get("transition"));
  if (t !== "activate" && t !== "deactivate") return { ok: false, error: "errors.invalidState" };
  return runAction((ctx) => tel.setAlertRuleActive(ctx, id, t === "activate"), HOME);
}

export async function alertAction(_: ActionState, f: FormData) {
  const id = formId(f);
  const t = String(f.get("transition"));
  if (!tel.isAlertTransition(t)) return { ok: false, error: "errors.invalidState" };
  return runAction((ctx) => tel.transitionAlert(ctx, id, t), HOME);
}
