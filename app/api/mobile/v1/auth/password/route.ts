import { PasswordSignInRequest } from "@/lib/mobile/contract";
import { signInWithPassword } from "@/app/db/mobileAuth";
import { failed } from "@/lib/mobile/result";
import { internalError, limitSignIn, noStore, parseBody, respond } from "@/lib/mobile/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/mobile/v1/auth/password
 * An office user or manager signs in on their own phone with the same email
 * and password as the web. The first sign-in on a phone registers it as a
 * personal device and returns its secret once.
 */
export async function POST(request: Request) {
  const limited = limitSignIn(request, "password", 20);
  if (limited) return limited;
  const body = await parseBody(request, PasswordSignInRequest);
  if (failed(body)) return body.response;
  try {
    return noStore(respond(await signInWithPassword(body.data)));
  } catch (err) {
    return internalError("password", err);
  }
}
