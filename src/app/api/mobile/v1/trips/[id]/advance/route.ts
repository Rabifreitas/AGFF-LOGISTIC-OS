import { z } from "zod";
import { json } from "@/modules/api/http";
import { readJson, withDriver } from "@/modules/mobile/http";
import { TRIP_STEPS, type TripStep } from "@/modules/odf/rules";
import { locationSchema } from "@/modules/odf/schemas";
import { advanceTrip } from "@/modules/odf/services/freight.service";

export const dynamic = "force-dynamic";

const schema = z.object({
  step: z.enum(Object.keys(TRIP_STEPS) as [TripStep, ...TripStep[]]),
  deliveryCode: z.string().trim().max(20).nullish(),
  location: locationSchema.nullish(),
});

export const POST = withDriver(async (req, ctx, { id }) => {
  const d = schema.parse(await readJson(req));
  await advanceTrip(ctx, id, d.step, { deliveryCode: d.deliveryCode ?? null, location: d.location ?? null });
  return json({ data: { step: d.step } });
});
