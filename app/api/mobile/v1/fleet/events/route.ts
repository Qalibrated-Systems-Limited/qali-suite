import { withMobileTenant } from "@/app/db/mobileTenant";
import { recordFleetEvents } from "@/app/db/repositories/mobileFleet";
import { fleetEventsBody, refuseFleetEvent } from "@/lib/mobile/fleet";
import { okResponse } from "@/lib/integrations/utils/envelope";
import { noStore, parseBody } from "@/lib/mobile/http";
import { failed } from "@/lib/mobile/result";

export const dynamic = "force-dynamic";

/**
 * POST /api/mobile/v1/fleet/events   (Bearer)
 * Body: { events: [{ id, kind, occurredAt, payload }] }, at most 100.
 *
 * Stores what was done on the phone. Each event is checked on its own:
 * `accepted` lists the ids now stored (including ones stored before, so a
 * resend after a dropped connection is harmless); `refused` lists the others
 * with the reason, and the phone drops them.
 */
export async function POST(request: Request) {
  const body = await parseBody(request, fleetEventsBody);
  if (failed(body)) return body.response;
  return withMobileTenant(request, {}, async (tx, ctx) => {
    const now = new Date();
    const refused: { id: string; reason: string }[] = [];
    const ok = body.data.events.filter((e) => {
      const reason = refuseFleetEvent(e, ctx.role, now);
      if (reason) refused.push({ id: e.id, reason });
      return !reason;
    });
    const accepted = await recordFleetEvents(tx, ctx, ok);
    return noStore(okResponse({ accepted, refused }));
  });
}
