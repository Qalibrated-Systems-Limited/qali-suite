import "server-only";
import { createHash, hkdfSync, randomBytes } from "node:crypto";
import { SignJWT, jwtVerify, errors as joseErrors } from "jose";

/**
 * Credentials for the mobile app (qali-fleet). No database here: this file
 * makes and checks secrets, and signs and verifies the access token.
 *
 * Four credentials, each with one job:
 *
 *   enrolment code  shown once on the web, typed or scanned on the phone,
 *                   redeemed once. Short and human: 10 Crockford base32
 *                   characters (50 bits), valid for ENROLMENT_TTL_MS, behind a
 *                   rate limit. It only ever buys a device secret.
 *   device secret   the phone's own credential, kept in its secure storage.
 *                   On a SHARED phone it is what lets a driver sign in with a
 *                   PIN at all: a PIN alone, from anywhere, is not enough.
 *   refresh token   one per session, rotated on every use, revoked on reuse.
 *   access token    a JWT for ACCESS_TTL_SECONDS, sent on every API call. It
 *                   is never stored server-side; withMobileTenant re-checks
 *                   the session row behind it on each request.
 *
 * Only SHA-256 hashes of the first three are stored. They are 50 to 256 bits
 * of randomness, so a fast hash is the right one: there is nothing to brute
 * force that a slow hash would protect. PINs are the exception and use bcrypt
 * (see the repository), because four digits are.
 */

export const ACCESS_TTL_SECONDS = 15 * 60;
/** An office user's session lasts a month of inactivity-free use. */
export const REFRESH_TTL_PASSWORD_MS = 30 * 24 * 60 * 60 * 1000;
/** A driver's PIN session lasts one shift. The legal driving day is 8 hours. */
export const REFRESH_TTL_PIN_MS = 12 * 60 * 60 * 1000;
export const ENROLMENT_TTL_MS = 24 * 60 * 60 * 1000;
/**
 * A refresh token presented again within this window of being rotated is
 * treated as a retry, not theft: on a weak network the phone often never
 * receives the response that carried its new token. See rotateRefreshToken.
 */
export const REFRESH_RETRY_GRACE_MS = 60 * 1000;
export const PIN_MAX_ATTEMPTS = 5;
export const PIN_LOCK_MS = 15 * 60 * 1000;

const ISSUER = "qali-suite";
const AUDIENCE = "qali-mobile";

// ── secrets ──────────────────────────────────────────────────────────────────

export function hashSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

/** Prefixed so a leaked one is recognisable in a log or a secret scanner. */
export function newDeviceSecret(): string {
  return "qfd_" + randomBytes(32).toString("base64url");
}
export function newRefreshToken(): string {
  return "qfr_" + randomBytes(32).toString("base64url");
}

/** Crockford base32: no I, L, O or U, so it survives being read aloud. */
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** "7K3QD-M9X2P": 10 characters, shown with a dash for reading. */
export function newEnrolmentCode(): string {
  const bytes = randomBytes(10);
  let out = "";
  for (let i = 0; i < 10; i++) out += CROCKFORD[bytes[i] & 31];
  return `${out.slice(0, 5)}-${out.slice(5)}`;
}

/**
 * What the phone typed, made comparable: case, spaces and dashes dropped, and
 * the letters Crockford folds (O→0, I/L→1) folded. Null if it cannot be a code.
 */
export function normaliseEnrolmentCode(input: string): string | null {
  const s = String(input ?? "")
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  if (s.length !== 10) return null;
  for (const ch of s) if (!CROCKFORD.includes(ch)) return null;
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}

/** Hashes the code in its canonical, dashed form, so either spelling matches. */
export function hashEnrolmentCode(input: string): string | null {
  const code = normaliseEnrolmentCode(input);
  return code ? hashSecret(code) : null;
}

// ── access token ─────────────────────────────────────────────────────────────

let cachedKey: Uint8Array | null = null;

/**
 * MOBILE_JWT_SECRET when set. Otherwise derived from AUTH_SECRET with HKDF
 * under its own label, so one deployment secret serves both without a mobile
 * token ever being a valid web session or the reverse. Set MOBILE_JWT_SECRET
 * to rotate mobile tokens on their own.
 */
function signingKey(): Uint8Array {
  if (cachedKey) return cachedKey;
  const own = process.env.MOBILE_JWT_SECRET;
  if (own) {
    if (own.length < 32) throw new Error("MOBILE_JWT_SECRET must be at least 32 characters");
    cachedKey = new TextEncoder().encode(own);
    return cachedKey;
  }
  const base = process.env.AUTH_SECRET;
  if (!base) throw new Error("Set MOBILE_JWT_SECRET or AUTH_SECRET to sign mobile tokens");
  cachedKey = new Uint8Array(hkdfSync("sha256", base, "qali-suite", "qali-mobile-access-v1", 32));
  return cachedKey;
}

/** For tests that change the environment between cases. */
export function resetSigningKeyForTests() {
  cachedKey = null;
}

export interface AccessClaims {
  /** users.id */
  userId: string;
  /** The tenant's Postgres uuid. */
  companyId: string;
  deviceId: string;
  sessionId: string;
  /** The role in THIS company, as resolveRoleForCompany gives it. */
  role: string;
  name: string;
}

export async function signAccessToken(
  claims: AccessClaims,
  now: Date = new Date(),
): Promise<{ token: string; expiresAt: Date }> {
  const iat = Math.floor(now.getTime() / 1000);
  const exp = iat + ACCESS_TTL_SECONDS;
  const token = await new SignJWT({
    cid: claims.companyId,
    did: claims.deviceId,
    sid: claims.sessionId,
    role: claims.role,
    name: claims.name,
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(claims.userId)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt(iat)
    .setExpirationTime(exp)
    .sign(signingKey());
  return { token, expiresAt: new Date(exp * 1000) };
}

export type VerifyResult =
  | { ok: true; claims: AccessClaims }
  | { ok: false; reason: "expired" | "invalid" };

export async function verifyAccessToken(token: string): Promise<VerifyResult> {
  try {
    const { payload } = await jwtVerify(token, signingKey(), {
      issuer: ISSUER,
      audience: AUDIENCE,
      algorithms: ["HS256"],
    });
    const str = (v: unknown) => (typeof v === "string" && v ? v : null);
    const claims = {
      userId: str(payload.sub),
      companyId: str(payload.cid),
      deviceId: str(payload.did),
      sessionId: str(payload.sid),
      role: str(payload.role),
      name: typeof payload.name === "string" ? payload.name : "",
    };
    if (!claims.userId || !claims.companyId || !claims.deviceId || !claims.sessionId || !claims.role) {
      return { ok: false, reason: "invalid" };
    }
    return { ok: true, claims: claims as AccessClaims };
  } catch (err) {
    if (err instanceof joseErrors.JWTExpired) return { ok: false, reason: "expired" };
    return { ok: false, reason: "invalid" };
  }
}

/** "Bearer <token>" → token, or null. */
export function bearerToken(header: string | null): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1].trim() : null;
}
