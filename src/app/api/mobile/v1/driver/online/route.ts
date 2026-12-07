import { z } from "zod";
import { json } from "@/modules/api/http";
import { readJson, withDriver } from "@/modules/mobile/http";
import { locationSchema } from "@/modules/odf/schemas";
import { setDriverOnline } from "@/modules/odf/services/freight.service";

export const dynamic = "force-dynamic";

const schema = z.object({ online: z.boolean(), location: locationSchema.nullish() });

export const POST = withDriver(async (req, ctx) => {
  const d = schema.parse(await readJson(req));
  await setDriverOnline(ctx, d.online, d.location ?? null);
  return json({ data: { online: d.online } });
});
