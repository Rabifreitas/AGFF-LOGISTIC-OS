import { apiError, json, withApiClient } from "@/modules/api/http";
import { listOrganizationEvents } from "@/modules/events/event.service";

export const dynamic = "force-dynamic";

export const GET = withApiClient(async (req, ctx) => {
  const after = req.nextUrl.searchParams.get("after");
  const limit = Number(req.nextUrl.searchParams.get("limit") ?? 50);
  if (after !== null && !/^\d{1,19}$/.test(after))
    return apiError(422, "validation", "after must be a sequence number.");
  if (!Number.isInteger(limit)) return apiError(422, "validation", "limit must be an integer.");
  const page = await listOrganizationEvents(ctx, { after: after === null ? undefined : BigInt(after), limit });
  return json({ data: page.events, nextCursor: page.nextCursor });
});
