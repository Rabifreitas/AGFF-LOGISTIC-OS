"use server";

import { revalidatePath } from "next/cache";
import { UnauthenticatedError } from "@/lib/errors";
import { toActionState, type ActionState } from "@/modules/iam/action-result";
import { getActorContext } from "@/modules/iam/session-context";
import { createApiClient, revokeApiClient } from "./api-client.service";

async function actor() {
  const ctx = await getActorContext();
  if (!ctx) throw new UnauthenticatedError();
  return ctx;
}

export async function createApiClientAction(_: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const ctx = await actor();
    const days = Number(formData.get("expiresInDays") || 0);
    const { token } = await createApiClient(ctx, {
      name: String(formData.get("name") ?? ""),
      scopes: formData.getAll("scopes").map(String),
      expiresInDays: Number.isFinite(days) ? days : null,
    });
    revalidatePath("/app/organization/api");
    return { ok: true, message: "api.created", data: { token } };
  } catch (e) {
    return toActionState(e);
  }
}

export async function revokeApiClientAction(formData: FormData): Promise<void> {
  const ctx = await actor();
  await revokeApiClient(ctx, String(formData.get("id") ?? ""));
  revalidatePath("/app/organization/api");
}
