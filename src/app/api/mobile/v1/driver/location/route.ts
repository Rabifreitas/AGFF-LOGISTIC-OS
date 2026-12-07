import { json } from "@/modules/api/http";
import { readJson, withDriver } from "@/modules/mobile/http";
import { locationSchema } from "@/modules/odf/schemas";
import { pollDriver, reportLocation } from "@/modules/odf/services/freight.service";

export const dynamic = "force-dynamic";

/** GPS em segundo plano: actualiza a presença e devolve a oferta pendente (para o alerta local) e a corrida activa. */
export const POST = withDriver(async (req, ctx) => {
  await reportLocation(ctx, locationSchema.parse(await readJson(req)));
  return json({ data: await pollDriver(ctx) });
});
