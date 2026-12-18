import "server-only";
import bcrypt from "bcryptjs";
import { withMobileCredentialScope, withTenant } from "./client";
import * as repo from "./repositories/mobileAuth";
import { findUserForSignIn, resolveRoleForCompany } from "./userAdmin";
import { assertUserMayEnterCompany } from "@/lib/company-switch";
import { noteAudit } from "./audit";
import { failed } from "@/lib/mobile/result";
import { hashEnrolmentCode, hashSecret, signAccessToken } from "@/lib/mobile/tokens";
import type {
  EnrolInput,
  MobileErrorCode,
  PasswordSignInInput,
  PinSignInInput,
  TokenPayload,
} from "@/lib/mobile/contract";

/**
 * The mobile app's sign-in flows: enrol a shared phone, list who may sign in
 * on it, sign in with a password or a PIN, refresh, sign out.
 *
 * Each returns a result rather than throwing for the caller's mistakes, for a
 * reason that matters: a wrong PIN, a reused refresh token and an expired
 * session all WRITE something (a failure count, a revoked family) that must be
 * committed. Throwing out of the transaction would roll that back, and a PIN
 * that cannot be locked can be guessed.
 *
 * Wrong email, unknown email, inactive account and wrong password all return
 * the same INVALID_CREDENTIALS, as the web sign-in does, so the API does not
 * say which accounts exist.
 */

export type Failure = {
  ok: false;
  code: MobileErrorCode;
  message: string;
  status: number;
  extra?: Record<string, unknown>;
};
export type Result<T> = { ok: true; data: T } | Failure;

const fail = (code: MobileErrorCode, message: string, status: number, extra?: Record<string, unknown>): Failure => ({
  ok: false,
  code,
  message,
  status,
  extra,
});

const BAD_CREDENTIALS = () => fail("INVALID_CREDENTIALS", "Those details do not match.", 401);
const BAD_DEVICE = () => fail("INVALID_DEVICE", "This phone is not registered with QaliFleet, or it was removed.", 401);

/** The role and access token for a session that has just been issued. */
async function tokensFor(input: {
  userId: string;
  userName: string;
  company: { id: string; name: string };
  deviceId: string;
  issued: repo.IssuedSession;
  deviceSecret?: string | null;
}): Promise<TokenPayload> {
  const role = (await resolveRoleForCompany(input.userId, input.company.id)) ?? "Employee";
  const access = await signAccessToken({
    userId: input.userId,
    companyId: input.company.id,
    deviceId: input.deviceId,
    sessionId: input.issued.sessionId,
    role,
    name: input.userName,
  });
  return {
    accessToken: access.token,
    accessTokenExpiresAt: access.expiresAt.toISOString(),
    refreshToken: input.issued.refreshToken,
    refreshTokenExpiresAt: input.issued.refreshExpiresAt.toISOString(),
    user: { id: input.userId, name: input.userName, role },
    company: input.company,
    device: { id: input.deviceId },
    deviceSecret: input.deviceSecret ?? null,
  };
}

// ── enrol a shared phone ─────────────────────────────────────────────────────

export async function enrolDevice(input: EnrolInput, now: Date = new Date()) {
  const codeHash = hashEnrolmentCode(input.code);
  const wrongCode = fail("INVALID_CODE", "That code is wrong, already used, or expired. Ask the office for a new one.", 400);
  if (!codeHash) return wrongCode;

  return withMobileCredentialScope("enrolment", codeHash, async (tx, enter) => {
    const target = await repo.findDeviceByEnrolmentCode(tx, codeHash);
    if (!target || target.status !== "pending" || !target.expiresAt || target.expiresAt <= now) return wrongCode;

    await enter(target.companyId);
    const company = await repo.companyForMobile(tx, target.companyId);
    if (!company?.isActive) return fail("COMPANY_INACTIVE", "This company is not active.", 403);

    const secret = await repo.completeEnrolment(tx, {
      deviceId: target.id,
      platform: input.platform,
      model: input.model,
      appVersion: input.appVersion,
    });
    if (!secret) return wrongCode;

    await noteAudit(
      {
        action: "mobile_device_enrolled",
        entityTable: "mobile_devices",
        entityId: target.id,
        summary: `${target.label} enrolled (${input.platform} ${input.model})`.trim(),
      },
      tx,
    );
    return {
      ok: true as const,
      data: {
        device: { id: target.id, label: target.label, kind: "shared" as const },
        deviceSecret: secret,
        company: { id: company.id, name: company.name },
      },
    };
  });
}

// ── who may sign in on a shared phone ────────────────────────────────────────

export async function listDriversForDevice(deviceSecret: string | null) {
  if (!deviceSecret) return BAD_DEVICE();
  return withMobileCredentialScope("device", hashSecret(deviceSecret), async (tx, enter) => {
    const device = await repo.findDeviceBySecret(tx, hashSecret(deviceSecret));
    if (!device || device.status !== "active") return BAD_DEVICE();
    if (device.kind !== "shared") return fail("PIN_NOT_ALLOWED", "Drivers sign in with a PIN on a shared phone only.", 403);

    await enter(device.companyId);
    const company = await repo.companyForMobile(tx, device.companyId);
    if (!company?.isActive) return fail("COMPANY_INACTIVE", "This company is not active.", 403);
    await repo.touchDevice(tx, { deviceId: device.id });
    return {
      ok: true as const,
      data: {
        device: { id: device.id, label: device.label },
        company: { id: company.id, name: company.name },
        drivers: await repo.listPinUsers(tx),
      },
    };
  });
}

// ── driver: PIN on a shared phone ────────────────────────────────────────────

export async function signInWithPin(
  deviceSecret: string | null,
  input: PinSignInInput,
  now: Date = new Date(),
): Promise<Result<TokenPayload>> {
  if (!deviceSecret) return BAD_DEVICE();
  const deviceHash = hashSecret(deviceSecret);

  const outcome = await withMobileCredentialScope("device", deviceHash, async (tx, enter) => {
    const device = await repo.findDeviceBySecret(tx, deviceHash);
    if (!device || device.status !== "active") return BAD_DEVICE();
    if (device.kind !== "shared") return fail("PIN_NOT_ALLOWED", "Drivers sign in with a PIN on a shared phone only.", 403);

    // No user on the transaction yet: until the PIN matches, nobody is signed in,
    // and a failed attempt must not be recorded as that driver's own action.
    await enter(device.companyId);
    const company = await repo.companyForMobile(tx, device.companyId);
    if (!company?.isActive) return fail("COMPANY_INACTIVE", "This company is not active.", 403);

    const member = await repo.findCompanyMember(tx, input.userId);
    const check = await repo.checkPin(tx, { userId: input.userId, pin: input.pin, now });
    if (failed(check)) {
      if (check.reason === "locked") {
        return fail("PIN_LOCKED", "Too many wrong PINs. Try again later or ask the office to reset it.", 423, {
          lockedUntil: check.until.toISOString(),
        });
      }
      if (check.reason === "wrong" && "attemptsLeft" in check) {
        await noteAudit(
          {
            action: "mobile_pin_failed",
            entityTable: "users",
            entityId: input.userId,
            summary: `Wrong PIN on ${device.label}${check.lockedUntil ? " — PIN locked" : ""}`,
          },
          tx,
        );
        return check.lockedUntil
          ? fail("PIN_LOCKED", "Too many wrong PINs. Try again later or ask the office to reset it.", 423, {
              lockedUntil: check.lockedUntil.toISOString(),
            })
          : fail("INVALID_CREDENTIALS", "That PIN is not right.", 401, { attemptsLeft: check.attemptsLeft });
      }
      return BAD_CREDENTIALS();
    }
    if (!member || member.status !== "active") return BAD_CREDENTIALS();

    await repo.touchDevice(tx, { deviceId: device.id, appVersion: input.appVersion });
    const issued = await repo.createSession(tx, {
      companyId: device.companyId,
      userId: member.id,
      deviceId: device.id,
      method: "pin",
      tokenVersion: member.tokenVersion,
      now,
    });
    await noteAudit(
      {
        action: "mobile_sign_in",
        entityTable: "users",
        entityId: member.id,
        summary: `PIN sign-in on ${device.label}`,
        actorId: member.id,
      },
      tx,
    );
    return { ok: true as const, data: { member, company: { id: company.id, name: company.name }, deviceId: device.id, issued } };
  });

  if (failed(outcome)) return outcome;
  const { member, company, deviceId, issued } = outcome.data;
  return { ok: true, data: await tokensFor({ userId: member.id, userName: member.name, company, deviceId, issued }) };
}

// ── office user: password on their own phone ─────────────────────────────────

export async function signInWithPassword(input: PasswordSignInInput, now: Date = new Date()): Promise<Result<TokenPayload>> {
  const user = await findUserForSignIn(input.email);
  const refuse = async (why: string) => {
    await noteAudit({
      action: "mobile_sign_in_failed",
      entityTable: "users",
      entityId: user?.id ?? null,
      summary: `${input.email.toLowerCase()} — ${why}`,
      companyId: user?.homeCompanyId ?? null,
      actorId: user?.id ?? null,
    });
    return BAD_CREDENTIALS();
  };
  if (!user) return refuse("no such account");
  if (user.status !== "active") return refuse("account is not active");
  // A null hash is a Google user with no password; refuse it like a wrong one.
  const match = user.passwordHash ? await bcrypt.compare(input.password, user.passwordHash) : false;
  if (!match) return refuse("wrong password");

  const companyId = input.companyId ?? user.homeCompanyId;
  if (!companyId || !(await assertUserMayEnterCompany(user.id, companyId))) {
    return fail("NO_COMPANY", "You do not have active access to that company.", 403);
  }

  const outcome = await withTenant(
    companyId,
    async (tx) => {
      const company = await repo.companyForMobile(tx, companyId);
      if (!company?.isActive) return fail("COMPANY_INACTIVE", "This company is not active.", 403);
      const member = await repo.findCompanyMember(tx, user.id);
      if (!member || member.status !== "active") return fail("NO_COMPANY", "You do not have active access to that company.", 403);

      const device = await repo.ensurePersonalDevice(tx, {
        companyId,
        userId: user.id,
        userName: member.name,
        existingSecret: input.deviceSecret ?? null,
        platform: input.platform,
        model: input.model,
        appVersion: input.appVersion,
      });
      const issued = await repo.createSession(tx, {
        companyId,
        userId: user.id,
        deviceId: device.deviceId,
        method: "password",
        tokenVersion: member.tokenVersion,
        now,
      });
      await noteAudit(
        { action: "mobile_sign_in", entityTable: "users", entityId: user.id, summary: `Password sign-in (${input.platform})` },
        tx,
      );
      return { ok: true as const, data: { member, company: { id: company.id, name: company.name }, device, issued } };
    },
    user.id,
  );

  if (failed(outcome)) return outcome;
  const { member, company, device, issued } = outcome.data;
  return {
    ok: true,
    data: await tokensFor({
      userId: member.id,
      userName: member.name,
      company,
      deviceId: device.deviceId,
      issued,
      deviceSecret: device.deviceSecret,
    }),
  };
}

// ── refresh ──────────────────────────────────────────────────────────────────

export async function refreshSession(refreshToken: string, now: Date = new Date()): Promise<Result<TokenPayload>> {
  const hash = hashSecret(refreshToken);
  const outcome = await withMobileCredentialScope("refresh", hash, async (tx, enter) => {
    const found = await repo.findSessionByRefreshToken(tx, hash);
    if (!found) return fail("SESSION_ENDED", "Sign in again.", 401, { reason: "not_found" });

    await enter(found.companyId, found.userId);
    const rotated = await repo.rotateRefreshToken(tx, { sessionId: found.id, now });
    if (failed(rotated)) {
      if (rotated.reason === "reused") {
        await noteAudit(
          {
            action: "mobile_refresh_reused",
            entityTable: "mobile_sessions",
            entityId: found.id,
            summary: "A used refresh token came back; the whole session was ended",
          },
          tx,
        );
      }
      return fail("SESSION_ENDED", "Sign in again.", 401, { reason: rotated.reason });
    }
    const company = await repo.companyForMobile(tx, found.companyId);
    if (!company?.isActive) return fail("COMPANY_INACTIVE", "This company is not active.", 403);
    return { ok: true as const, data: { rotated, company: { id: company.id, name: company.name } } };
  });

  if (failed(outcome)) return outcome;
  const { rotated, company } = outcome.data;
  return {
    ok: true,
    data: await tokensFor({
      userId: rotated.session.userId,
      userName: rotated.session.userName,
      company,
      deviceId: rotated.session.deviceId,
      issued: rotated.issued,
    }),
  };
}
