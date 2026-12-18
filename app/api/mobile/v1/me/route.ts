import { withMobileTenant } from "@/app/db/mobileTenant";
import { companyForMobile } from "@/app/db/repositories/mobileAuth";
import { okResponse } from "@/lib/integrations/utils/envelope";

export const dynamic = "force-dynamic";

/**
 * GET /api/mobile/v1/me   (Bearer)
 * Who is signed in, for which company, on which phone. The app calls this at
 * start-up to check the stored session still works.
 */
export async function GET(request: Request) {
  return withMobileTenant(request, {}, async (tx, ctx) => {
    const company = await companyForMobile(tx, ctx.companyId);
    return okResponse({
      user: { id: ctx.userId, name: ctx.userName, role: ctx.role },
      company: { id: ctx.companyId, name: company?.name ?? "" },
      device: { id: ctx.deviceId },
      session: { method: ctx.session.method, expiresAt: ctx.session.expiresAt.toISOString() },
    });
  });
}
