/**
 * A fixed-window limit for the mobile sign-in endpoints, per instance.
 *
 * In memory for the same reason as apiKeyAuth's: approximate across
 * instances, and no database write on the path it protects. It slows a guesser
 * down; it is not the defence. The defences are the PIN lock in mobile_pins
 * (in the database, so it holds across instances), enrolment codes that expire
 * and work once, and secrets too long to guess.
 */

const windows = new Map<string, { count: number; start: number }>();

export function takeToken(
  key: string,
  limit: number,
  windowMs = 60_000,
  now = Date.now(),
): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
  const w = windows.get(key);
  if (!w || now - w.start >= windowMs) {
    windows.set(key, { count: 1, start: now });
    if (windows.size > 50_000) windows.clear();
    return { allowed: true };
  }
  if (w.count >= limit) {
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((w.start + windowMs - now) / 1000)) };
  }
  w.count += 1;
  return { allowed: true };
}

export function clientIp(request: Request): string {
  return (
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "unknown"
  );
}

/** For tests. */
export function resetRateLimits() {
  windows.clear();
}
