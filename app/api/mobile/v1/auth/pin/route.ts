import { PinSignInRequest } from "@/lib/mobile/contract";
import { signInWithPin } from "@/app/db/mobileAuth";
import { failed } from "@/lib/mobile/result";
import { internalError, limitSignIn, noStore, parseBody, respond } from "@/lib/mobile/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/mobile/v1/auth/pin   (header X-Device-Secret)
 * A driver signs in on a shared phone. Five wrong PINs lock that driver's PIN
 * for 15 minutes in this company (mobile_pins), whatever the phone.
 */
export async function POST(request: Request) {
  const limited = limitSignIn(request, "pin");
  if (limited) return limited;
  const body = await parseBody(request, PinSignInRequest);
  if (failed(body)) return body.response;
  try {
    return noStore(respond(await signInWithPin(request.headers.get("x-device-secret"), body.data)));
  } catch (err) {
    return internalError("pin", err);
  }
}
