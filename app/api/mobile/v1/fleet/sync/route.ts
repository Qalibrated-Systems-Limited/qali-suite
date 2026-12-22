import { withMobileTenant } from "@/app/db/mobileTenant";
import { getFleetSetup, listFleetEvents } from "@/app/db/repositories/mobileFleet";
import { fleetRights } from "@/lib/mobile/fleet";
import { okResponse } from "@/lib/integrations/utils/envelope";
import { noStore } from "@/lib/mobile/http";

export const dynamic = "force-dynamic";

const PAGE = 500;

/**
 * GET /api/mobile/v1/fleet/sync?after=<seq>&setup=<version>   (Bearer)
 *
 * The company's fleet records for a phone: the setup (only when the phone's
 * version is not the current one) and the events after `after`, oldest first,
 * up to 500 at a time (`more` says to ask again). Also what the signed-in
 * person may decide, from the server's role lists.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const after = Math.max(0, Math.floor(Number(url.searchParams.get("after") ?? 0)) || 0);
  const known = Number(url.searchParams.get("setup") ?? 0) || 0;
  return withMobileTenant(request, {}, async (tx, ctx) => {
    const setup = await getFleetSetup(tx);
    const events = await listFleetEvents(tx, after, PAGE + 1);
    const more = events.length > PAGE;
    const page = more ? events.slice(0, PAGE) : events;
    return noStore(
      okResponse({
        setup: setup == null ? null : { version: setup.version, data: setup.version === known ? null : setup.data },
        events: page,
        last: page.length ? page[page.length - 1].seq : after,
        more,
        me: { id: ctx.userId, name: ctx.userName, role: ctx.role, ...fleetRights(ctx.role) },
      }),
    );
  });
}
