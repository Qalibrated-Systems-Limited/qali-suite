import { EnrolRequest } from "@/lib/mobile/contract";
import { enrolDevice } from "@/app/db/mobileAuth";
import { failed } from "@/lib/mobile/result";
import { internalError, limitSignIn, noStore, parseBody, respond } from "@/lib/mobile/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/mobile/v1/auth/enrol
 * A shared phone redeems the one-time code an office user created on the web
 * (Fleet → Mobile devices) and receives its device secret. See lib/mobile/contract.
 */
export async function POST(request: Request) {
  const limited = limitSignIn(request, "enrol", 10);
  if (limited) return limited;
  const body = await parseBody(request, EnrolRequest);
  if (failed(body)) return body.response;
  try {
    return noStore(respond(await enrolDevice(body.data), 201));
  } catch (err) {
    return internalError("enrol", err);
  }
}
