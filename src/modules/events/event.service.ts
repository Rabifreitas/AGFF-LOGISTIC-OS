import { prisma } from "@/lib/db";
import { assertPermission, type ActorContext } from "@/modules/iam/rbac";
import { toEnvelope } from "./outbox";

/** Feed de eventos da organização, ordenado por `sequence` (cursor = último sequence recebido). */
export async function listOrganizationEvents(ctx: ActorContext, opts: { after?: bigint; limit?: number } = {}) {
  assertPermission(ctx, "integrations.events.read");
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const rows = await prisma.outboxEvent.findMany({
    where: {
      organizationId: ctx.organizationId,
      ...(opts.after !== undefined ? { sequence: { gt: opts.after } } : {}),
    },
    orderBy: { sequence: "asc" },
    take: limit,
  });
  const events = rows.map(toEnvelope);
  const nextCursor = events.length ? events[events.length - 1].sequence : (opts.after?.toString() ?? null);
  return { events, nextCursor };
}
