/**
 * The mobile app's way in, against a real database as the non-bypass role:
 * enrolling a shared phone, PIN sign-in and its lock, password sign-in on a
 * personal phone, refresh rotation with reuse detection, and withMobileTenant
 * noticing a revoked phone, a suspended grant or a changed token version on
 * the very next request.
 *
 * Migration 20261218T091450_phones_sign_in_on_registered_devices.
 * Skipped unless DATABASE_URL is set.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import postgres from "postgres";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";

const DATABASE_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DIRECT_DATABASE_URL || DATABASE_URL;
const suite = DATABASE_URL ? describe : describe.skip;

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/utils/tenant-utils", () => ({ getTenantContext: vi.fn() }));

process.env.AUTH_SECRET = process.env.AUTH_SECRET || "test-auth-secret-for-mobile";

const { withTenant, withMobileCredentialScope, db } = await import("@/app/db/client");
const repo = await import("@/app/db/repositories/mobileAuth");
const auth = await import("@/app/db/mobileAuth");
const { withMobileTenant } = await import("@/app/db/mobileTenant");
const { verifyAccessToken, hashSecret } = await import("@/lib/mobile/tokens");
const { sql } = await import("drizzle-orm");

suite("mobile sign-in", () => {
  let admin;
  let coA;
  let coB;
  const U = {};
  const ACTOR = { id: "office-1", name: "Fleet Office" };
  const PHONE = { platform: "android", model: "Samsung A15", appVersion: "1.0.0+1" };

  beforeAll(async () => {
    admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    if (admin) await admin.end();
  });

  beforeEach(async () => {
    await admin`TRUNCATE companies, users CASCADE`;
    coA = randomUUID();
    coB = randomUUID();
    await admin`
      INSERT INTO companies (id, name, slug) VALUES
        (${coA}, 'Qalibrated Haulage', ${"a-" + coA.slice(0, 8)}),
        (${coB}, 'Elsewhere Ltd',      ${"b-" + coB.slice(0, 8)})
    `;
    const people = [
      ["driver", "John Banda", coA, "active", null],
      ["suspended", "Peter Mwale", coA, "suspended", null],
      ["officer", "Grace Wanjiru", coA, "active", "Manager"],
      ["outsider", "Kwame Mensah", coB, "active", null],
    ];
    for (const [key, name, co, grant, role] of people) {
      U[key] = `u-${key}-${randomUUID().slice(0, 8)}`;
      await admin`
        INSERT INTO users (id, name, email, role, home_company_id, password_hash)
        VALUES (${U[key]}, ${name}, ${U[key] + "@example.test"}, 'Employee', ${co},
                ${await bcrypt.hash("correct horse", 4)})
      `;
      await admin`
        INSERT INTO user_company_access (user_id, company_id, role, status)
        VALUES (${U[key]}, ${co}, ${role}, ${grant})
      `;
    }
  });

  /** Registers a shared phone in company A and enrols it. */
  async function sharedPhone(label = "T-01 cab phone") {
    const { device, enrolmentCode } = await withTenant(coA, (tx) =>
      repo.createSharedDevice(tx, { companyId: coA, label, actor: ACTOR }),
    );
    const enrolled = await auth.enrolDevice({ code: enrolmentCode, ...PHONE });
    expect(enrolled.ok).toBe(true);
    return { device, secret: enrolled.data.deviceSecret, code: enrolmentCode };
  }

  async function givePin(userId, pin = "4821", company = coA) {
    await withTenant(company, (tx) => repo.setPin(tx, { companyId: company, userId, pin, actor: ACTOR }));
  }

  function bearer(token, path = "/api/mobile/v1/me") {
    return new Request(`https://example.test${path}`, { headers: { authorization: `Bearer ${token}` } });
  }

  const ok = () => new Response("ok");

  // ── enrolment ──────────────────────────────────────────────────────────────

  it("enrols a shared phone once, with the code however it was typed", async () => {
    const { device, enrolmentCode } = await withTenant(coA, (tx) =>
      repo.createSharedDevice(tx, { companyId: coA, label: "Yard phone", actor: ACTOR }),
    );
    const typed = enrolmentCode.toLowerCase().replace("-", "");
    const first = await auth.enrolDevice({ code: typed, ...PHONE });
    expect(first.ok).toBe(true);
    expect(first.data.device.id).toBe(device.id);
    expect(first.data.company).toEqual({ id: coA, name: "Qalibrated Haulage" });
    expect(first.data.deviceSecret).toMatch(/^qfd_/);

    const again = await auth.enrolDevice({ code: enrolmentCode, ...PHONE });
    expect(again).toMatchObject({ ok: false, code: "INVALID_CODE" });

    const [row] = await admin`SELECT status, secret_hash, enrolment_code_hash, model FROM mobile_devices WHERE id = ${device.id}`;
    expect(row).toMatchObject({ status: "active", enrolment_code_hash: null, model: "Samsung A15" });
    expect(row.secret_hash).toBe(hashSecret(first.data.deviceSecret));
  });

  it("refuses an expired code", async () => {
    const { enrolmentCode } = await withTenant(coA, (tx) =>
      repo.createSharedDevice(tx, { companyId: coA, label: "Late phone", actor: ACTOR }),
    );
    const tomorrowAndABit = new Date(Date.now() + 25 * 60 * 60 * 1000);
    expect(await auth.enrolDevice({ code: enrolmentCode, ...PHONE }, tomorrowAndABit)).toMatchObject({
      ok: false,
      code: "INVALID_CODE",
    });
  });

  it("shows nothing to a connection that holds no credential", async () => {
    await sharedPhone();
    const rows = await db.transaction((tx) => tx.execute(sql`SELECT id FROM mobile_devices`));
    expect(rows.length).toBe(0);
  });

  it("shows a credential exactly one row, and only its own", async () => {
    const one = await sharedPhone("Phone one");
    await sharedPhone("Phone two");
    const seen = await withMobileCredentialScope("device", hashSecret(one.secret), (tx) =>
      tx.execute(sql`SELECT id FROM mobile_devices`),
    );
    expect(seen.map((r) => r.id)).toEqual([one.device.id]);
    const sessions = await withMobileCredentialScope("device", hashSecret(one.secret), (tx) =>
      tx.execute(sql`SELECT id FROM mobile_sessions`),
    );
    expect(sessions.length).toBe(0);
  });

  // ── PIN sign-in ────────────────────────────────────────────────────────────

  it("lists only active members of the phone's company who have a PIN", async () => {
    const { secret } = await sharedPhone();
    await givePin(U.driver);
    await givePin(U.outsider, "1111", coB);
    const list = await auth.listDriversForDevice(secret);
    expect(list.ok).toBe(true);
    expect(list.data.drivers).toEqual([{ id: U.driver, name: "John Banda" }]);
  });

  it("will not give a PIN to someone whose access is suspended", async () => {
    await expect(givePin(U.suspended)).rejects.toThrow(/active access/);
  });

  it("signs a driver in and issues tokens for the phone's company", async () => {
    const { device, secret } = await sharedPhone();
    await givePin(U.driver);
    const res = await auth.signInWithPin(secret, { userId: U.driver, pin: "4821", appVersion: "1.0.0+2" });
    expect(res.ok).toBe(true);
    expect(res.data.user).toEqual({ id: U.driver, name: "John Banda", role: "Employee" });
    expect(res.data.company.id).toBe(coA);
    expect(res.data.device.id).toBe(device.id);
    expect(res.data.deviceSecret).toBeNull();

    const v = await verifyAccessToken(res.data.accessToken);
    expect(v.ok).toBe(true);
    expect(v.claims).toMatchObject({ userId: U.driver, companyId: coA, deviceId: device.id });
  });

  it("locks a PIN after five wrong tries, and keeps it locked for the right one", async () => {
    const { secret } = await sharedPhone();
    await givePin(U.driver);
    for (let left = 4; left >= 1; left--) {
      const r = await auth.signInWithPin(secret, { userId: U.driver, pin: "0000", appVersion: "" });
      expect(r).toMatchObject({ ok: false, code: "INVALID_CREDENTIALS", extra: { attemptsLeft: left } });
    }
    const fifth = await auth.signInWithPin(secret, { userId: U.driver, pin: "0000", appVersion: "" });
    expect(fifth).toMatchObject({ ok: false, code: "PIN_LOCKED", status: 423 });

    const right = await auth.signInWithPin(secret, { userId: U.driver, pin: "4821", appVersion: "" });
    expect(right).toMatchObject({ ok: false, code: "PIN_LOCKED" });

    // The lock is in the database, so it holds on every phone and every server.
    const [pin] = await admin`SELECT locked_until FROM mobile_pins WHERE user_id = ${U.driver}`;
    expect(pin.locked_until).not.toBeNull();
  });

  it("does not let a phone in one company sign in someone from another", async () => {
    const { secret } = await sharedPhone();
    await givePin(U.outsider, "4821", coB);
    const r = await auth.signInWithPin(secret, { userId: U.outsider, pin: "4821", appVersion: "" });
    expect(r).toMatchObject({ ok: false, code: "INVALID_CREDENTIALS" });
  });

  it("refuses a PIN on a revoked phone", async () => {
    const { device, secret } = await sharedPhone();
    await givePin(U.driver);
    await withTenant(coA, (tx) => repo.revokeDevice(tx, { deviceId: device.id, reason: "lost", actor: ACTOR }));
    expect(await auth.signInWithPin(secret, { userId: U.driver, pin: "4821", appVersion: "" })).toMatchObject({
      ok: false,
      code: "INVALID_DEVICE",
    });
  });

  // ── password sign-in ───────────────────────────────────────────────────────

  it("registers a personal phone on the first password sign-in and reuses it after", async () => {
    const email = U.officer + "@example.test";
    const first = await auth.signInWithPassword({ email, password: "correct horse", ...PHONE });
    expect(first.ok).toBe(true);
    expect(first.data.user.role).toBe("Manager");
    expect(first.data.deviceSecret).toMatch(/^qfd_/);

    const second = await auth.signInWithPassword({
      email,
      password: "correct horse",
      deviceSecret: first.data.deviceSecret,
      ...PHONE,
    });
    expect(second.ok).toBe(true);
    expect(second.data.device.id).toBe(first.data.device.id);
    expect(second.data.deviceSecret).toBeNull();
  });

  it("gives the same answer for a wrong password and an unknown email", async () => {
    const wrong = await auth.signInWithPassword({ email: U.officer + "@example.test", password: "nope-nope", ...PHONE });
    const nobody = await auth.signInWithPassword({ email: "nobody@example.test", password: "nope-nope", ...PHONE });
    expect(wrong).toMatchObject({ ok: false, code: "INVALID_CREDENTIALS", status: 401 });
    expect(nobody).toEqual(wrong);
  });

  it("refuses a company the person has no access to", async () => {
    const r = await auth.signInWithPassword({
      email: U.officer + "@example.test",
      password: "correct horse",
      companyId: coB,
      ...PHONE,
    });
    expect(r).toMatchObject({ ok: false, code: "NO_COMPANY" });
  });

  // ── refresh ────────────────────────────────────────────────────────────────

  it("rotates refresh tokens, forgives a quick retry, and ends the family on real reuse", async () => {
    const { secret } = await sharedPhone();
    await givePin(U.driver);
    const signIn = await auth.signInWithPin(secret, { userId: U.driver, pin: "4821", appVersion: "" });
    const r1 = signIn.data.refreshToken;

    const second = await auth.refreshSession(r1);
    expect(second.ok).toBe(true);
    const r2 = second.data.refreshToken;
    expect(r2).not.toBe(r1);

    // The phone never got r2 and retries with r1 straight away.
    const retry = await auth.refreshSession(r1);
    expect(retry.ok).toBe(true);
    const r3 = retry.data.refreshToken;
    // The r2 it never received is dead.
    expect(await auth.refreshSession(r2)).toMatchObject({ ok: false, code: "SESSION_ENDED", extra: { reason: "revoked" } });

    // r1 again, long after: someone else has a copy. Everything ends.
    const later = new Date(Date.now() + 5 * 60 * 1000);
    expect(await auth.refreshSession(r1, later)).toMatchObject({ ok: false, extra: { reason: "reused" } });
    expect(await auth.refreshSession(r3)).toMatchObject({ ok: false, code: "SESSION_ENDED" });
  });

  it("keeps a driver's session to one shift however often it refreshes", async () => {
    const { secret } = await sharedPhone();
    await givePin(U.driver);
    const signIn = await auth.signInWithPin(secret, { userId: U.driver, pin: "4821", appVersion: "" });
    const again = await auth.refreshSession(signIn.data.refreshToken, new Date(Date.now() + 60 * 60 * 1000));
    expect(again.data.refreshTokenExpiresAt).toBe(signIn.data.refreshTokenExpiresAt);
  });

  // ── withMobileTenant ───────────────────────────────────────────────────────

  async function driverSession() {
    const phone = await sharedPhone();
    await givePin(U.driver);
    const s = await auth.signInWithPin(phone.secret, { userId: U.driver, pin: "4821", appVersion: "" });
    return { ...phone, tokens: s.data };
  }

  it("runs the route inside the token's company, as the driver", async () => {
    const { tokens } = await driverSession();
    let seen;
    const res = await withMobileTenant(bearer(tokens.accessToken), {}, async (tx, ctx) => {
      const [scope] = await tx.execute(
        sql`SELECT current_setting('app.company_id', true) AS co, current_setting('app.user_id', true) AS u`,
      );
      seen = { ...scope, ctx };
      return ok();
    });
    expect(res.status).toBe(200);
    expect(seen.co).toBe(coA);
    expect(seen.u).toBe(U.driver);
    expect(seen.ctx).toMatchObject({ companyId: coA, userId: U.driver, userName: "John Banda", role: "Employee" });
  });

  it("refuses a missing or forged token before touching the database", async () => {
    const none = await withMobileTenant(new Request("https://example.test/x"), {}, ok);
    expect(none.status).toBe(401);
    const forged = await withMobileTenant(bearer("abc.def.ghi"), {}, ok);
    expect((await forged.json()).error.code).toBe("UNAUTHENTICATED");
  });

  it("refuses a role the route does not allow", async () => {
    const { tokens } = await driverSession();
    const res = await withMobileTenant(bearer(tokens.accessToken), { roles: ["Admin"] }, ok);
    expect(res.status).toBe(403);
  });

  it("ends at once when the phone is revoked", async () => {
    const { device, tokens } = await driverSession();
    await withTenant(coA, (tx) => repo.revokeDevice(tx, { deviceId: device.id, reason: "lost", actor: ACTOR }));
    const res = await withMobileTenant(bearer(tokens.accessToken), {}, ok);
    expect(res.status).toBe(401);
    expect((await res.json()).error).toMatchObject({ code: "SESSION_ENDED", reason: "device_revoked" });
  });

  it("ends at once when the driver's access to the company is suspended", async () => {
    const { tokens } = await driverSession();
    await admin`UPDATE user_company_access SET status = 'suspended' WHERE user_id = ${U.driver}`;
    const res = await withMobileTenant(bearer(tokens.accessToken), {}, ok);
    expect((await res.json()).error).toMatchObject({ code: "SESSION_ENDED", reason: "no_access" });
  });

  it("ends at once when the user's token version is bumped", async () => {
    const { tokens } = await driverSession();
    await admin`UPDATE users SET token_version = token_version + 1 WHERE id = ${U.driver}`;
    const res = await withMobileTenant(bearer(tokens.accessToken), {}, ok);
    expect((await res.json()).error).toMatchObject({ code: "SESSION_ENDED", reason: "credentials_changed" });
  });

  it("ends a driver's PIN sessions when their PIN is changed", async () => {
    const { tokens } = await driverSession();
    await givePin(U.driver, "9999");
    const res = await withMobileTenant(bearer(tokens.accessToken), {}, ok);
    expect((await res.json()).error).toMatchObject({ code: "SESSION_ENDED", reason: "revoked" });
  });

  // ── the HTTP routes, end to end ────────────────────────────────────────────

  it("enrols, signs in, calls /me, refreshes and signs out through the routes", async () => {
    const enrolRoute = await import("@/app/api/mobile/v1/auth/enrol/route");
    const driversRoute = await import("@/app/api/mobile/v1/auth/drivers/route");
    const pinRoute = await import("@/app/api/mobile/v1/auth/pin/route");
    const meRoute = await import("@/app/api/mobile/v1/me/route");
    const refreshRoute = await import("@/app/api/mobile/v1/auth/refresh/route");
    const signOutRoute = await import("@/app/api/mobile/v1/auth/sign-out/route");
    const post = (path, body, headers = {}) =>
      new Request(`https://example.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      });

    const { enrolmentCode } = await withTenant(coA, (tx) =>
      repo.createSharedDevice(tx, { companyId: coA, label: "T-02 cab phone", actor: ACTOR }),
    );
    await givePin(U.driver);

    const enrolRes = await enrolRoute.POST(post("/api/mobile/v1/auth/enrol", { code: enrolmentCode, ...PHONE }));
    expect(enrolRes.status).toBe(201);
    expect(enrolRes.headers.get("cache-control")).toBe("no-store");
    const { data: enrolled } = await enrolRes.json();

    const driversRes = await driversRoute.GET(
      new Request("https://example.test/api/mobile/v1/auth/drivers", { headers: { "x-device-secret": enrolled.deviceSecret } }),
    );
    const { data: drivers } = await driversRes.json();
    expect(drivers.drivers.map((d) => d.name)).toEqual(["John Banda"]);

    const bad = await pinRoute.POST(post("/api/mobile/v1/auth/pin", { userId: U.driver, pin: "12" }, { "x-device-secret": enrolled.deviceSecret }));
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.code).toBe("VALIDATION_ERROR");

    const pinRes = await pinRoute.POST(
      post("/api/mobile/v1/auth/pin", { userId: U.driver, pin: "4821" }, { "x-device-secret": enrolled.deviceSecret }),
    );
    expect(pinRes.status).toBe(200);
    const { data: session } = await pinRes.json();

    const meRes = await meRoute.GET(bearer(session.accessToken));
    const { data: me } = await meRes.json();
    expect(me).toMatchObject({
      user: { id: U.driver, name: "John Banda" },
      company: { id: coA, name: "Qalibrated Haulage" },
      session: { method: "pin" },
    });

    const refreshRes = await refreshRoute.POST(post("/api/mobile/v1/auth/refresh", { refreshToken: session.refreshToken }));
    const { data: refreshed } = await refreshRes.json();
    expect(refreshed.refreshToken).not.toBe(session.refreshToken);

    const outRes = await signOutRoute.POST(
      new Request("https://example.test/api/mobile/v1/auth/sign-out", {
        method: "POST",
        headers: { authorization: `Bearer ${refreshed.accessToken}` },
      }),
    );
    expect((await outRes.json()).data).toEqual({ signedOut: true });
    const after = await meRoute.GET(bearer(refreshed.accessToken));
    expect(after.status).toBe(401);
  });
});
