import "server-only";
import { withTenant, type Tx } from "./client";
import { sessionState, type LiveSession } from "./repositories/mobileAuth";
import { bearerToken, verifyAccessToken } from "@/lib/mobile/tokens";
import { errorResponse } from "@/lib/integrations/utils/envelope";
import { roleAllowed } from "@/lib/permissions";
import { failed, notLive } from "@/lib/mobile/result";

/**
 * The door into Postgres for the mobile app: the phone's counterpart of
 * `withAuthorizedTenant` (a browser session) and `withApiKeyTenant` (a machine).
 *
 * The three differ only in how the person and the company are established.
 * Inside, it is the same transaction, the same `app.company_id` and
 * `app.user_id`, and the same row-level security. An endpoint for phones must
 * not be a second, weaker way into the same rows.
 *
 * WHAT IT CHECKS, in order:
 *   1. The access token's signature and expiry (no database).
 *   2. Inside the tenant transaction, that the session behind the token is
 *      still live: not revoked or expired, the phone not revoked, the person
 *      still active with an active grant in this company, and their token
 *      version unchanged. One indexed query. This is what makes revoking a
 *      phone, or suspending a driver, take effect on the next request rather
 *      than when the 15-minute token runs out.
 *   3. The role, if the route names allowed roles. The role is the one in the
 *      token, resolved per company at sign-in or the last refresh, so a role
 *      change reaches the phone within 15 minutes. A change that must be
 *      immediate should bump users.token_version, which ends the session.
 *
 * Repositories are called with the tx; server actions are not (they read the
 * NextAuth session). Same rule as apiTenant.ts.
 */

export interface MobileContext {
  companyId: string;
  userId: string;
  userName: string;
  role: string;
  deviceId: string;
  session: LiveSession;
}

export async function withMobileTenant(
  request: Request,
  opts: { roles?: readonly string[] },
  fn: (tx: Tx, ctx: MobileContext) => Promise<Response>,
): Promise<Response> {
  const token = bearerToken(request.headers.get("authorization"));
  if (!token) return errorResponse("UNAUTHENTICATED", "Sign in first.", 401);

  const verified = await verifyAccessToken(token);
  if (failed(verified)) {
    return verified.reason === "expired"
      ? errorResponse("TOKEN_EXPIRED", "The access token expired. Refresh it.", 401)
      : errorResponse("UNAUTHENTICATED", "The access token is not valid.", 401);
  }
  const claims = verified.claims;

  if (opts.roles?.length && !roleAllowed(claims.role, opts.roles as string[])) {
    return errorResponse("FORBIDDEN", "Your role cannot do this.", 403);
  }

  try {
    return await withTenant(
      claims.companyId,
      async (tx) => {
        const state = await sessionState(tx, claims.sessionId);
        if (notLive(state)) {
          return errorResponse("SESSION_ENDED", "Sign in again.", 401, { reason: state.reason });
        }
        // The token names its user and device; the session row must agree, so
        // a token cannot be minted for one person on another's session.
        if (state.session.userId !== claims.userId || state.session.deviceId !== claims.deviceId) {
          return errorResponse("UNAUTHENTICATED", "The access token is not valid.", 401);
        }
        return fn(tx, {
          companyId: claims.companyId,
          userId: claims.userId,
          userName: state.session.userName,
          role: claims.role,
          deviceId: claims.deviceId,
          session: state.session,
        });
      },
      claims.userId,
    );
  } catch (err) {
    // Same split as apiTenant.ts: a constraint is the caller's fault, anything
    // else is ours and must not leak its internals.
    const driver = (err as { cause?: { code?: string; message?: string } })?.cause ?? err;
    const code = (driver as { code?: string })?.code;
    if (typeof code === "string" && code.startsWith("23")) {
      return errorResponse("CONSTRAINT_VIOLATION", (driver as { message?: string })?.message ?? "Request failed", 409);
    }
    console.error(`[mobile] ${claims.userId} on ${claims.deviceId}:`, err);
    return errorResponse("INTERNAL_ERROR", "Request failed", 500);
  }
}
