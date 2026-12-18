import { listDriversForDevice } from "@/app/db/mobileAuth";
import { internalError, limitSignIn, noStore, respond } from "@/lib/mobile/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/mobile/v1/auth/drivers   (header X-Device-Secret)
 * The people who may sign in with a PIN on this shared phone: active members
 * of its company who have a PIN. Names only.
 */
export async function GET(request: Request) {
  const limited = limitSignIn(request, "drivers", 60);
  if (limited) return limited;
  try {
    return noStore(respond(await listDriversForDevice(request.headers.get("x-device-secret"))));
  } catch (err) {
    return internalError("drivers", err);
  }
}
