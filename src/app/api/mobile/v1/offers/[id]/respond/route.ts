import { z } from "zod";
import { json } from "@/modules/api/http";
import { readJson, withDriver } from "@/modules/mobile/http";
import { respondToOffer } from "@/modules/odf/services/freight.service";

export const dynamic = "force-dynamic";

const schema = z.object({ accept: z.boolean() });

export const POST = withDriver(async (req, ctx, { id }) => {
  const { accept } = schema.parse(await readJson(req));
  await respondToOffer(ctx, id, accept);
  return json({ data: { accepted: accept } });
});
