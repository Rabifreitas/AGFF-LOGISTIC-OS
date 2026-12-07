import { json } from "@/modules/api/http";
import { withDriver } from "@/modules/mobile/http";
import { getDriverHome } from "@/modules/odf/services/freight.service";

export const dynamic = "force-dynamic";

/** Estado completo do motorista: viatura, presença, oferta pendente, corrida activa e ganhos. */
export const GET = withDriver(async (_req, ctx) =>
  json({ data: { user: { name: ctx.name, organization: ctx.organizationName }, ...(await getDriverHome(ctx)) } }),
);
