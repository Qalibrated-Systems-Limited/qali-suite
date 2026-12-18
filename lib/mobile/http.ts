import type { z } from "zod";
import { errorResponse, okResponse } from "@/lib/integrations/utils/envelope";
import { clientIp, takeToken } from "./rateLimit";
import { failed, refused } from "./result";

/**
 * The small amount of HTTP every /api/mobile/v1 route repeats: read and
 * validate the body, apply the sign-in rate limit, and turn a result into the
 * standard envelope.
 */

export async function parseBody<S extends z.ZodTypeAny>(
  request: Request,
  schema: S,
): Promise<{ ok: true; data: z.infer<S> } | { ok: false; response: Response }> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return { ok: false, response: errorResponse("VALIDATION_ERROR", "Send a JSON body.", 400) };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      response: errorResponse("VALIDATION_ERROR", "Some fields are missing or not valid.", 400, {
        fields: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      }),
    };
  }
  return { ok: true, data: parsed.data };
}

/**
 * Per IP, per endpoint. Generous enough for a yard where twenty drivers sign
 * in behind one NAT address at shift start, tight enough to slow a guesser.
 */
export function limitSignIn(request: Request, endpoint: string, perMinute = 30): Response | null {
  const verdict = takeToken(`mobile:${endpoint}:${clientIp(request)}`, perMinute);
  if (!refused(verdict)) return null;
  const res = errorResponse("RATE_LIMITED", "Too many attempts. Wait a minute and try again.", 429, {
    retryAfterSeconds: verdict.retryAfterSeconds,
  });
  res.headers.set("Retry-After", String(verdict.retryAfterSeconds));
  return res;
}

type ServiceResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; message: string; status: number; extra?: Record<string, unknown> };

export function respond<T>(result: ServiceResult<T>, successStatus = 200): Response {
  if (!failed(result)) return okResponse(result.data, successStatus);
  return errorResponse(result.code, result.message, result.status, result.extra ?? {});
}

/** For a thrown error the caller did not cause. Never leaks the message. */
export function internalError(where: string, err: unknown): Response {
  console.error(`[mobile] ${where}:`, err);
  return errorResponse("INTERNAL_ERROR", "Something went wrong. Try again.", 500);
}

/** Mobile auth responses carry secrets: never cache them anywhere. */
export function noStore(res: Response): Response {
  res.headers.set("Cache-Control", "no-store");
  return res;
}
