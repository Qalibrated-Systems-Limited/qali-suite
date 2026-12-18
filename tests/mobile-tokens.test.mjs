/**
 * Mobile credentials with no database: enrolment codes, secrets, and the
 * access token's signature, expiry and audience. See lib/mobile/tokens.ts.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("server-only", () => ({}));

const tokens = await import("@/lib/mobile/tokens");

const CLAIMS = {
  userId: "user-1",
  companyId: "6f1b2c3d-0000-4000-8000-000000000001",
  deviceId: "6f1b2c3d-0000-4000-8000-000000000002",
  sessionId: "6f1b2c3d-0000-4000-8000-000000000003",
  role: "Employee",
  name: "John Banda",
};

describe("enrolment codes", () => {
  it("are ten Crockford characters with a dash", () => {
    const code = tokens.newEnrolmentCode();
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
  });

  it("match however the phone typed them", () => {
    const code = tokens.newEnrolmentCode();
    const sloppy = code.toLowerCase().replace("-", " ");
    expect(tokens.hashEnrolmentCode(sloppy)).toBe(tokens.hashEnrolmentCode(code));
  });

  it("fold the letters people confuse with digits", () => {
    expect(tokens.normaliseEnrolmentCode("o1lI0-ABCDE")).toBe("01110-ABCDE");
  });

  it("refuse anything that cannot be a code", () => {
    expect(tokens.hashEnrolmentCode("short")).toBeNull();
    expect(tokens.hashEnrolmentCode("ABCDE-FGHJU")).toBeNull(); // U is not Crockford
  });
});

describe("secrets", () => {
  it("are prefixed, long and different every time", () => {
    const a = tokens.newDeviceSecret();
    const b = tokens.newDeviceSecret();
    expect(a).toMatch(/^qfd_[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
    expect(tokens.newRefreshToken()).toMatch(/^qfr_/);
  });

  it("are stored as a SHA-256 hash", () => {
    expect(tokens.hashSecret("x")).toMatch(/^[0-9a-f]{64}$/);
    expect(tokens.hashSecret("x")).not.toBe(tokens.hashSecret("y"));
  });
});

describe("access tokens", () => {
  beforeEach(() => {
    delete process.env.MOBILE_JWT_SECRET;
    process.env.AUTH_SECRET = "test-auth-secret-for-mobile-tokens";
    tokens.resetSigningKeyForTests();
  });

  it("round-trip their claims and last fifteen minutes", async () => {
    const now = new Date();
    const { token, expiresAt } = await tokens.signAccessToken(CLAIMS, now);
    expect(expiresAt.getTime() - now.getTime()).toBeLessThanOrEqual(tokens.ACCESS_TTL_SECONDS * 1000);
    const v = await tokens.verifyAccessToken(token);
    expect(v).toEqual({ ok: true, claims: CLAIMS });
  });

  it("report an expired token as expired, not invalid", async () => {
    const { token } = await tokens.signAccessToken(CLAIMS, new Date(Date.now() - 16 * 60 * 1000));
    expect(await tokens.verifyAccessToken(token)).toEqual({ ok: false, reason: "expired" });
  });

  it("refuse a token whose payload was edited", async () => {
    const { token } = await tokens.signAccessToken(CLAIMS);
    const [h, p, s] = token.split(".");
    const payload = JSON.parse(Buffer.from(p, "base64url").toString());
    payload.cid = "6f1b2c3d-0000-4000-8000-0000000000ff";
    const forged = [h, Buffer.from(JSON.stringify(payload)).toString("base64url"), s].join(".");
    expect(await tokens.verifyAccessToken(forged)).toEqual({ ok: false, reason: "invalid" });
  });

  it("refuse a token signed with another secret", async () => {
    const { token } = await tokens.signAccessToken(CLAIMS);
    process.env.AUTH_SECRET = "a-different-deployment-secret";
    tokens.resetSigningKeyForTests();
    expect(await tokens.verifyAccessToken(token)).toEqual({ ok: false, reason: "invalid" });
  });

  it("are not signed with AUTH_SECRET itself, so a web session secret is not a mobile key", async () => {
    const { SignJWT } = await import("jose");
    const raw = await new SignJWT({ cid: CLAIMS.companyId, did: "d", sid: "s", role: "Admin" })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("user-1")
      .setIssuer("qali-suite")
      .setAudience("qali-mobile")
      .setExpirationTime("10m")
      .sign(new TextEncoder().encode(process.env.AUTH_SECRET));
    expect(await tokens.verifyAccessToken(raw)).toEqual({ ok: false, reason: "invalid" });
  });

  it("use MOBILE_JWT_SECRET when it is set, and refuse a short one", async () => {
    process.env.MOBILE_JWT_SECRET = "short";
    tokens.resetSigningKeyForTests();
    await expect(tokens.signAccessToken(CLAIMS)).rejects.toThrow(/at least 32/);
  });

  it("read the bearer header", () => {
    expect(tokens.bearerToken("Bearer abc.def")).toBe("abc.def");
    expect(tokens.bearerToken("bearer   abc")).toBe("abc");
    expect(tokens.bearerToken("Basic abc")).toBeNull();
    expect(tokens.bearerToken(null)).toBeNull();
  });
});
