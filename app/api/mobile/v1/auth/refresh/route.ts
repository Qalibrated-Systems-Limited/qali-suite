import { RefreshRequest } from "@/lib/mobile/contract";
import { refreshSession } from "@/app/db/mobileAuth";
import { failed } from "@/lib/mobile/result";
import { internalError, limitSignIn, noStore, parseBody, respond } from "@/lib/mobile/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/mobile/v1/auth/refresh
 * Exchanges a refresh token for a new access token AND a new refresh token.
 * The old refresh token stops working; presenting it again later ends the
 * whole session (see rotateRefreshToken for the retry allowance).
 */
export async function POST(request: Request) {
  const limited = limitSignIn(request, "refresh", 120);
  if (limited) return limited;
  const body = await parseBody(request, RefreshRequest);
  if (failed(body)) return body.response;
  try {
    return noStore(respond(await refreshSession(body.data.refreshToken)));
  } catch (err) {
    return internalError("refresh", err);
  }
}
